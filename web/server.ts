import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import fs from "fs/promises";
import { v4 as uuidv4 } from "uuid";
import { chromium } from "playwright-core";
import * as cheerio from "cheerio";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import cookieParser from "cookie-parser";
import { Telegraf } from "telegraf";
import crypto from "crypto";
import * as dns from "dns/promises";
import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js";
import { getDb } from "../shared/db.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const JWT_SECRET = process.env.JWT_SECRET || "fresko-super-secret-key-parser";
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || "";
const TELEGRAM_BOT_USERNAME = process.env.TELEGRAM_BOT_USERNAME || "fresko_parser_bot";
const CRYPTO_BOT_TOKEN = process.env.CRYPTO_BOT_TOKEN || "";
const IS_DESKTOP_APP = process.env.DESKTOP_APP === "1";
const CLOUD_API_BASE = process.env.CLOUD_API_BASE || "https://fresko.top";
const CLOUD_PROXY_URL = String(process.env.CLOUD_PROXY_URL || "").trim();
const DESKTOP_CLIENT_VERSION = "2026.05.30.1";
const MIN_DESKTOP_CLIENT_VERSION = process.env.MIN_DESKTOP_CLIENT_VERSION || DESKTOP_CLIENT_VERSION;
const DESKTOP_ACCESS_DENIED_MESSAGE = "Доступ к приложению закрыт. Для покупки обратитесь к разработчику.";
const MONTH_SALE_DEADLINE_MS = Date.parse("2026-05-31T20:59:59Z");
const PLAN_DEFINITIONS: Record<string, { days: number | null; amountUsd: number; asset: string; label: string }> = {
  "first_1d": { days: 1, amountUsd: 2, asset: "USDT", label: "24 часа первый тест" },
  "1d": { days: 1, amountUsd: 3, asset: "USDT", label: "24 часа" },
  "3d": { days: 3, amountUsd: 6, asset: "USDT", label: "3 дня" },
  "7d": { days: 7, amountUsd: 10, asset: "USDT", label: "7 дней" },
  "sale_1m_20": { days: 30, amountUsd: 20, asset: "USDT", label: "30 дней акция до конца дня" },
  "1m": { days: 30, amountUsd: 30, asset: "USDT", label: "1 Month" },
  "3m": { days: 90, amountUsd: 60, asset: "USDT", label: "3 Months" },
  "1y": { days: 365, amountUsd: 200, asset: "USDT", label: "1 Year" },
  forever: { days: null, amountUsd: 150, asset: "USDT", label: "Lifetime" },
};
const TASK_CONTACT_LIMIT = 100;
const TASK_PRODUCTS: Record<string, { credits: number; amountUsd: number; asset: string; label: string }> = {
  task_1: { credits: 1, amountUsd: 0.5, asset: "USDT", label: "1 задача до 100 контактов" },
  task_5: { credits: 5, amountUsd: 2.5, asset: "USDT", label: "5 задач до 100 контактов" },
  task_10: { credits: 10, amountUsd: 4, asset: "USDT", label: "10 задач до 100 контактов" },
  task_30: { credits: 30, amountUsd: 9, asset: "USDT", label: "30 задач до 100 контактов" },
  task_100: { credits: 100, amountUsd: 25, asset: "USDT", label: "100 задач до 100 контактов" },
};
const RUNTIME_TASK_STATUSES = new Set(["pending", "queued", "starting", "running"]);
const MIN_CONTACT_SCORE = 75;
const BLOCKED_EMAIL_LOCAL_PARTS = new Set(["noreply", "no-reply", "donotreply", "do-not-reply", "example", "test", "abuse", "postmaster"]);
const BLOCKED_EMAIL_DOMAINS = new Set(["example.com", "example.ru", "test.com", "localhost", "domain.com", "email.com"]);
const DISPOSABLE_EMAIL_DOMAINS = new Set(["10minutemail.com", "tempmail.com", "mailinator.com", "guerrillamail.com", "yopmail.com"]);
const TECHNICAL_EMAIL_DOMAIN_PARTS = [
  "sentry.io",
  "wixpress.com",
  "wix.com",
  "schema.org",
  "w3.org",
  "cloudflare.com",
  "google.com",
  "googletagmanager.com",
  "googleapis.com",
  "facebook.com",
  "example.",
];
const FREE_EMAIL_DOMAINS = new Set(["gmail.com", "googlemail.com", "mail.ru", "yandex.ru", "ya.ru", "bk.ru", "inbox.ru", "list.ru", "outlook.com", "hotmail.com", "icloud.com", "yahoo.com"]);
const CONTACT_CONTEXT_RE = /(contact|contacts|email|e-mail|mail|phone|tel|telephone|mobile|whatsapp|telegram|связ|контакт|почт|телефон|моб|звон|напиш|адрес|отдел|sales|support|manager|office)/i;
const EMAIL_DOMAIN_CACHE = new Map<string, Promise<{ ok: boolean; reason: string }>>();

type ContactCandidate = {
  type: string;
  value: string;
  context?: string;
  sourceKind?: "href" | "mailto" | "tel" | "text" | "whatsapp" | "telegram" | "site";
};
type ContactValidationContext = {
  country: string;
  sourceUrl: string;
};
type ContactValidation = {
  type: string;
  value: string;
  normalizedValue: string;
  status: "valid" | "risky" | "invalid";
  score: number;
  details: Record<string, unknown>;
};

type UserRow = {
  id: string;
  username: string;
  email?: string | null;
  telegram_id?: string | null;
  plan?: string | null;
  plan_expires_at?: string | null;
  balance?: number | null;
  task_credits?: number | null;
};

type ParserTaskRow = {
  id: string;
  source: "cloud" | "desktop";
  user_id?: string | null;
  account_id?: string | null;
  category?: string | null;
  service?: string | null;
  keyword: string;
  engine: string;
  country: string;
  limit_count: number;
  filters_json?: string | null;
  proxy_id?: string | null;
  status: string;
  progress: number;
  results_count: number;
  logs_json?: string | null;
  error?: string | null;
  created_at: string;
  updated_at: string;
};

type ParserTask = {
  id: string;
  source: "cloud" | "desktop";
  userId?: string | null;
  accountId?: string | null;
  category?: string | null;
  service?: string | null;
  keyword: string;
  link: string;
  engine: string;
  country: string;
  limit: number;
  filters: string[];
  proxyId?: string | null;
  status: string;
  progress: number;
  resultsCount: number;
  logs: string[];
  error?: string | null;
  createdAt: string;
  updatedAt: string;
};

type DesktopSettings = {
  threads: number;
  timeoutSeconds: number;
  vlessAdapterUrl: string;
};

type ParserJob = {
  taskId: string;
  keyword: string;
  engine: string;
  proxyId?: string;
  limit: number;
  filters: string[];
  country: string;
};

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function plusDays(from: Date, days: number) {
  const next = new Date(from);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function stripContactNoise(value: string) {
  return String(value || "")
    .replace(/&amp;/gi, "&")
    .replace(/^mailto:/i, "")
    .replace(/^tel:/i, "")
    .trim()
    .replace(/^[<("'[\s]+|[>)"',.;:\]\s]+$/g, "");
}

function hasRepeatedDigits(value: string) {
  const digits = value.replace(/\D/g, "");
  return /(\d)\1{6,}/.test(digits) || /0123456789|1234567890|9876543210/.test(digits);
}

function countryToPhoneRegion(country: string): CountryCode | undefined {
  const map: Record<string, CountryCode> = {
    ru: "RU",
    kz: "KZ",
    ua: "UA",
    us: "US",
    de: "DE",
  };
  return map[String(country || "").toLowerCase()];
}

function hostnameFromUrl(value: string) {
  try {
    return new URL(value).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

function rootDomain(hostname: string) {
  const parts = hostname.toLowerCase().replace(/^www\./, "").split(".").filter(Boolean);
  if (parts.length <= 2) return parts.join(".");
  return parts.slice(-2).join(".");
}

function domainMatchesSource(emailDomain: string, sourceUrl: string) {
  const sourceRoot = rootDomain(hostnameFromUrl(sourceUrl));
  const emailRoot = rootDomain(emailDomain);
  return Boolean(sourceRoot && emailRoot && sourceRoot === emailRoot);
}

function extractTextContext(text: string, value: string, radius = 80) {
  const normalizedText = String(text || "").replace(/\s+/g, " ");
  const index = normalizedText.toLowerCase().indexOf(String(value || "").toLowerCase());
  if (index < 0) return normalizedText.slice(0, radius * 2).trim();
  return normalizedText.slice(Math.max(0, index - radius), index + value.length + radius).trim();
}

function hasContactContext(candidate: ContactCandidate) {
  return CONTACT_CONTEXT_RE.test(`${candidate.context || ""} ${candidate.sourceKind || ""}`);
}

async function checkEmailDomain(domain: string) {
  const key = domain.toLowerCase();
  if (!EMAIL_DOMAIN_CACHE.has(key)) {
    EMAIL_DOMAIN_CACHE.set(key, (async () => {
      try {
        const mx = await dns.resolveMx(key);
        if (mx.length > 0) return { ok: true, reason: "mx" };
      } catch {}

      try {
        const addresses = await dns.resolve4(key);
        if (addresses.length > 0) return { ok: true, reason: "a" };
      } catch {}

      try {
        const addresses = await dns.resolve6(key);
        if (addresses.length > 0) return { ok: true, reason: "aaaa" };
      } catch {}

      return { ok: false, reason: "no_dns_records" };
    })());
  }

  return EMAIL_DOMAIN_CACHE.get(key)!;
}

async function validateEmail(item: ContactCandidate, ctx: ContactValidationContext): Promise<ContactValidation> {
  const cleaned = stripContactNoise(item.value).toLowerCase();
  const details: Record<string, unknown> = { checks: [] as string[], sourceKind: item.sourceKind || "text" };
  const fail = (reason: string): ContactValidation => ({
    type: "Email",
    value: cleaned || item.value,
    normalizedValue: cleaned || item.value,
    status: "invalid",
    score: 0,
    details: { ...details, reason },
  });

  if (!cleaned || cleaned.length > 254) return fail("bad_length");
  if (/\.(png|jpe?g|gif|webp|svg|css|js|ico|woff2?)$/i.test(cleaned)) return fail("asset_email");
  if (!/^[^\s@<>()[\],;:"]+@[a-z0-9.-]+\.[a-z]{2,24}$/i.test(cleaned)) return fail("bad_syntax");

  const [local, domain] = cleaned.split("@");
  if (!local || !domain || local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..")) return fail("bad_local_part");
  if (domain.startsWith("-") || domain.includes("..") || BLOCKED_EMAIL_DOMAINS.has(domain)) return fail("bad_domain");
  if (TECHNICAL_EMAIL_DOMAIN_PARTS.some((part) => domain.includes(part))) return fail("technical_domain");
  if (BLOCKED_EMAIL_LOCAL_PARTS.has(local) || /^(test|demo|sample|example)[._-]?\d*$/i.test(local)) return fail("service_or_test_mailbox");
  if (/\.(sentry|wix|webpack|vite|react|vue|angular|css|js|bundle|chunk)$/i.test(local)) return fail("technical_local_part");

  const sameDomain = domainMatchesSource(domain, ctx.sourceUrl);
  const hasContext = hasContactContext(item);
  const isRoleMailbox = /^(info|sales|hello|contact|support|office|admin|manager|booking|service|mail|order|zakaz|market|hr)$/i.test(local);

  if (item.sourceKind !== "mailto" && !sameDomain && !hasContext && FREE_EMAIL_DOMAINS.has(domain)) {
    return fail("free_email_without_contact_context");
  }

  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) {
    return {
      type: "Email",
      value: cleaned,
      normalizedValue: cleaned,
      status: "risky",
      score: 55,
      details: { ...details, reason: "disposable_domain" },
    };
  }

  const dnsCheck = await checkEmailDomain(domain);
  let score = dnsCheck.ok ? 82 : 58;
  if (item.sourceKind === "mailto") score += 12;
  if (sameDomain) score += 10;
  if (hasContext) score += 6;
  if (isRoleMailbox) score += 4;
  if (FREE_EMAIL_DOMAINS.has(domain)) score -= 12;
  score = clamp(score, 0, 98);

  return {
    type: "Email",
    value: cleaned,
    normalizedValue: cleaned,
    status: score >= 80 ? "valid" : "risky",
    score,
    details: { ...details, domain, dns: dnsCheck.reason, sameDomain, hasContext, isRoleMailbox, freeDomain: FREE_EMAIL_DOMAINS.has(domain) },
  };
}

function normalizePhone(rawValue: string, country: string) {
  const cleaned = stripContactNoise(rawValue)
    .replace(/(?:доб\.?|ext\.?|extension)\s*\d+$/i, "")
    .replace(/^00/, "+");
  let digits = cleaned.replace(/\D/g, "");
  const countryCode = String(country || "").toLowerCase();

  if (cleaned.trim().startsWith("+")) {
    return `+${digits}`;
  }
  if ((countryCode === "ru" || countryCode === "kz") && digits.length === 11 && digits.startsWith("8")) {
    return `+7${digits.slice(1)}`;
  }
  if ((countryCode === "ru" || countryCode === "kz") && digits.length === 10) {
    return `+7${digits}`;
  }
  if ((countryCode === "us" || countryCode === "all") && digits.length === 10) {
    return `+1${digits}`;
  }
  if (countryCode === "ua" && digits.length === 10 && digits.startsWith("0")) {
    return `+38${digits}`;
  }
  if (countryCode === "de" && digits.length >= 10 && digits.startsWith("0")) {
    return `+49${digits.slice(1)}`;
  }
  if (digits.length >= 11 && digits.length <= 15) {
    return `+${digits}`;
  }
  return digits;
}

function validatePhone(item: ContactCandidate, ctx: ContactValidationContext, type = "Phone"): ContactValidation {
  const rawValue = stripContactNoise(item.value);
  const region = countryToPhoneRegion(ctx.country);
  const candidate = parsePhoneNumberFromString(rawValue, region) || parsePhoneNumberFromString(normalizePhone(rawValue, ctx.country));
  const normalized = candidate?.number || normalizePhone(rawValue, ctx.country);
  const digits = normalized.replace(/\D/g, "");
  const hasContext = hasContactContext(item);
  const isLinkContact = item.sourceKind === "tel" || item.sourceKind === "whatsapp";
  const details: Record<string, unknown> = { country: ctx.country, region, sourceKind: item.sourceKind || "text", hasContext };
  const invalid = (reason: string): ContactValidation => ({
    type,
    value: rawValue,
    normalizedValue: normalized,
    status: "invalid",
    score: 0,
    details: { ...details, reason },
  });

  if (!/^\+\d{10,15}$/.test(normalized)) return invalid("not_e164");
  if (!candidate?.isValid()) return invalid("libphonenumber_invalid");
  if (candidate.getType && candidate.getType() === "PREMIUM_RATE") return invalid("premium_rate_number");
  if (hasRepeatedDigits(normalized)) return invalid("repeated_or_sequential_digits");
  if (/^(\+?0+)$/.test(normalized) || /1234567/.test(digits)) return invalid("dummy_number");
  if (!isLinkContact && !hasContext) return invalid("no_contact_context");

  let score = 82;
  if (isLinkContact) score += 12;
  if (hasContext) score += 6;
  if (candidate.country && region && candidate.country === region) score += 4;
  if (candidate.getType && candidate.getType() === "FIXED_LINE") score -= 3;
  score = clamp(score, 0, 98);

  return {
    type,
    value: normalized,
    normalizedValue: normalized,
    status: score >= 82 ? "valid" : "risky",
    score,
    details: { ...details, phoneCountry: candidate.country, phoneType: candidate.getType?.() || "unknown" },
  };
}

function validateTelegram(item: ContactCandidate): ContactValidation {
  const original = stripContactNoise(item.value);
  try {
    const url = original.startsWith("http") ? new URL(original) : null;
    const parts = url?.pathname.split("/").filter(Boolean) || [];
    if (parts[0]?.startsWith("+") || parts.length > 1 || /^(joinchat|addstickers|share|proxy|socks|iv|c|s)$/i.test(parts[0] || "")) {
      return {
        type: "Telegram",
        value: original,
        normalizedValue: original,
        status: "invalid",
        score: 0,
        details: { reason: "telegram_non_contact_link", sourceKind: item.sourceKind || "text" },
      };
    }
  } catch {}

  const cleaned = original
    .replace(/^https?:\/\/(?:www\.)?(?:t\.me|telegram\.me)\//i, "")
    .replace(/^tg:\/\/resolve\?domain=/i, "")
    .replace(/^@/, "")
    .split(/[/?#&]/)[0];
  const normalized = cleaned ? `@${cleaned}` : "";
  const invalid = (reason: string): ContactValidation => ({
    type: "Telegram",
    value: normalized || item.value,
    normalizedValue: normalized || item.value,
    status: "invalid",
    score: 0,
    details: { reason, sourceKind: item.sourceKind || "text" },
  });

  if (!/^[a-zA-Z][a-zA-Z0-9_]{4,31}$/.test(cleaned)) return invalid("bad_username");
  if (/^(joinchat|addstickers|share|proxy|socks|iv|c)$/i.test(cleaned)) return invalid("telegram_system_path");
  if (/^\d+$/.test(cleaned)) return invalid("digits_only");
  const score = item.sourceKind === "telegram" || hasContactContext(item) ? 90 : 65;
  return { type: "Telegram", value: normalized, normalizedValue: normalized.toLowerCase(), status: score >= 82 ? "valid" : "risky", score, details: { username: cleaned, sourceKind: item.sourceKind || "text", hasContext: hasContactContext(item) } };
}

function validateSite(item: ContactCandidate): ContactValidation {
  const original = stripContactNoise(item.value);
  try {
    const url = new URL(original);
    if (!/^https?:$/.test(url.protocol)) {
      throw new Error("bad_protocol");
    }
    const normalized = `${url.origin}${url.pathname}`.replace(/\/$/, "");
    const hostname = url.hostname.toLowerCase().replace(/^www\./, "");
    const isSystem = [
      "google.",
      "gstatic.",
      "duckduckgo.",
      "bing.",
      "yandex.",
      "doubleclick.",
      "w3.org",
      "schema.org",
      "youtube.com",
      "facebook.com",
      "instagram.com",
      "twitter.com",
      "linkedin.com",
      "apple.com",
      "microsoft.com",
      "cloudflare.com",
    ].some((domain) => hostname.includes(domain));
    return {
      type: "Site",
      value: normalized,
      normalizedValue: normalized,
      status: isSystem ? "invalid" : "valid",
      score: isSystem ? 0 : 90,
      details: { hostname, sourceKind: item.sourceKind || "site", reason: isSystem ? "system_domain" : "search_result" },
    };
  } catch {
    return {
      type: "Site",
      value: original,
      normalizedValue: original,
      status: "invalid",
      score: 0,
      details: { reason: "bad_url", sourceKind: item.sourceKind || "site" },
    };
  }
}

async function validateContact(item: ContactCandidate, ctx: ContactValidationContext): Promise<ContactValidation> {
  const type = item.type.toLowerCase();
  if (type === "email") return validateEmail(item, ctx);
  if (type === "telegram") return validateTelegram(item);
  if (type === "whatsapp") return validatePhone(item, ctx, "WhatsApp");
  if (type === "site") return validateSite(item);
  return validatePhone(item, ctx, "Phone");
}

function addCandidateUnique(candidates: ContactCandidate[], seen: Set<string>, candidate: ContactCandidate) {
  const key = `${candidate.type}:${stripContactNoise(candidate.value).toLowerCase()}`;
  if (seen.has(key)) return;
  seen.add(key);
  candidates.push(candidate);
}

function extractContactCandidates(pageHtml: string, filters: string[]): ContactCandidate[] {
  const $ = cheerio.load(pageHtml);
  $("script, style, noscript, svg").remove();
  const visibleText = $("body").text().replace(/\s+/g, " ");
  const candidates: ContactCandidate[] = [];
  const seen = new Set<string>();
  const wants = new Set(filters.map((item) => String(item).toLowerCase()));

  $("a[href]").each((_, element) => {
    const rawHref = String($(element).attr("href") || "").trim();
    if (!rawHref) return;
    const href = rawHref.replace(/&amp;/gi, "&");
    const linkText = $(element).text().replace(/\s+/g, " ").trim();
    const parentText = $(element).parent().text().replace(/\s+/g, " ").trim();
    const context = [linkText, parentText].filter(Boolean).join(" ").slice(0, 260);

    if (wants.has("email") && href.toLowerCase().startsWith("mailto:")) {
      const value = href.replace(/^mailto:/i, "").split(/[?;,]/)[0];
      addCandidateUnique(candidates, seen, { type: "Email", value, sourceKind: "mailto", context });
      return;
    }

    if (wants.has("phone") && href.toLowerCase().startsWith("tel:")) {
      const value = href.replace(/^tel:/i, "").split(/[?;]/)[0];
      addCandidateUnique(candidates, seen, { type: "Phone", value, sourceKind: "tel", context });
      return;
    }

    if (wants.has("whatsapp") && /(?:wa\.me|api\.whatsapp\.com\/send|whatsapp:)/i.test(href)) {
      let phone = "";
      try {
        const url = href.startsWith("http") ? new URL(href) : null;
        phone = url?.searchParams.get("phone") || "";
        if (!phone && url?.hostname.includes("wa.me")) phone = url.pathname.replace(/\D/g, "");
      } catch {}
      phone ||= href.match(/\d{10,15}/)?.[0] || "";
      if (phone) addCandidateUnique(candidates, seen, { type: "WhatsApp", value: `+${phone.replace(/\D/g, "")}`, sourceKind: "whatsapp", context });
      return;
    }

    if (wants.has("telegram") && /(?:t\.me|telegram\.me|tg:\/\/resolve)/i.test(href)) {
      addCandidateUnique(candidates, seen, { type: "Telegram", value: href, sourceKind: "telegram", context });
    }
  });

  if (wants.has("email")) {
    const emails = visibleText.match(/[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+/g) || [];
    emails.forEach((value) => {
      addCandidateUnique(candidates, seen, { type: "Email", value, sourceKind: "text", context: extractTextContext(visibleText, value) });
    });
  }

  if (wants.has("telegram")) {
    const telegramLinks = visibleText.match(/(?:https?:\/\/)?(?:t\.me|telegram\.me)\/[a-zA-Z0-9_]{5,32}(?:\/\d+)?|tg:\/\/resolve\?domain=[a-zA-Z0-9_]{5,32}|@[a-zA-Z][a-zA-Z0-9_]{4,31}/gi) || [];
    telegramLinks.forEach((value) => {
      addCandidateUnique(candidates, seen, { type: "Telegram", value, sourceKind: value.startsWith("@") ? "text" : "telegram", context: extractTextContext(visibleText, value) });
    });
  }

  if (wants.has("phone")) {
    const phoneMatches = visibleText.match(/(?:\+|00)?\d{1,3}[\s().-]{0,4}\(?\d{2,5}\)?[\s().-]{0,4}\d{2,4}[\s().-]{0,4}\d{2,4}[\s().-]{0,4}\d{2,4}/g) || [];
    phoneMatches.forEach((value) => {
      addCandidateUnique(candidates, seen, { type: "Phone", value, sourceKind: "text", context: extractTextContext(visibleText, value) });
    });
  }

  return candidates;
}

function isAccessActive(user: UserRow | null | undefined) {
  if (!user) return false;
  const plan = String(user.plan || "FREE");
  if (plan === "ADMIN" || plan === "forever") return true;
  if (plan === "FREE" || plan === "NONE") return false;
  if (!user.plan_expires_at) return false;
  return new Date(user.plan_expires_at).getTime() > Date.now();
}

function publicUser(user: UserRow) {
  return {
    id: user.id,
    username: user.username,
    email: user.email || null,
    telegram_id: user.telegram_id || null,
    plan: user.plan || "FREE",
    plan_expires_at: user.plan_expires_at || null,
    access_active: isAccessActive(user),
    balance: user.balance ?? 0,
    task_credits: user.task_credits ?? 0,
  };
}

function createUserToken(user: Pick<UserRow, "id" | "username">) {
  return jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: "30d" });
}

function isDesktopClientVersionAllowed(version: unknown) {
  const value = Array.isArray(version) ? version[0] : version;
  return typeof value === "string" && value >= MIN_DESKTOP_CLIENT_VERSION;
}

function desktopUpdateUser(user: UserRow) {
  return {
    ...publicUser(user),
    username: "УСТАНОВИТЕ НОВУЮ ВЕРСИЮ",
    email: "Скачайте обновление на fresko.top",
    plan: "UPDATE",
    plan_expires_at: null,
    access_active: false,
  };
}

function normalizeTask(row: ParserTaskRow): ParserTask {
  return {
    id: row.id,
    source: row.source,
    userId: row.user_id || null,
    accountId: row.account_id || null,
    category: row.category || null,
    service: row.service || null,
    keyword: row.keyword,
    link: row.keyword,
    engine: row.engine,
    country: row.country,
    limit: Number(row.limit_count) || 10,
    filters: parseJson<string[]>(row.filters_json, ["email", "phone"]),
    proxyId: row.proxy_id || null,
    status: row.status,
    progress: Number(row.progress) || 0,
    resultsCount: Number(row.results_count) || 0,
    logs: parseJson<string[]>(row.logs_json, []),
    error: row.error || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT || 3000);

  app.use(express.json());
  app.use(cookieParser());

  // Initialize DB
  const db = await getDb();
  await db.exec(`
    CREATE TABLE IF NOT EXISTS crypto_invoice_reminders (
      invoice_id TEXT PRIMARY KEY,
      user_id TEXT,
      product_id TEXT,
      status TEXT DEFAULT 'reminded',
      bonus_credits INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      reminded_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      paid_at DATETIME
    );
  `);
  await db.exec(`
    CREATE TABLE IF NOT EXISTS promo_redemptions (
      id TEXT PRIMARY KEY,
      promo_id TEXT NOT NULL,
      code TEXT NOT NULL,
      user_id TEXT NOT NULL,
      product_id TEXT,
      invoice_id TEXT,
      discount_amount REAL DEFAULT 0,
      final_amount REAL DEFAULT 0,
      status TEXT DEFAULT 'pending',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      paid_at DATETIME
    );
  `);
  await db.exec(`
    CREATE TABLE IF NOT EXISTS cloud_vless_profiles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      is_active INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);
  async function ensurePromoColumn(column: string, definition: string) {
    const columns = await db.all(`PRAGMA table_info(promo_codes)`);
    if (!columns.some((item: any) => item.name === column)) {
      await db.exec(`ALTER TABLE promo_codes ADD COLUMN ${column} ${definition}`);
    }
  }
  await ensurePromoColumn("scope", "TEXT DEFAULT 'all'");
  await ensurePromoColumn("discount_type", "TEXT DEFAULT 'percent'");
  await ensurePromoColumn("discount_value", "REAL DEFAULT 0");
  await ensurePromoColumn("max_discount_amount", "REAL");
  await ensurePromoColumn("min_order_amount", "REAL DEFAULT 0");
  await ensurePromoColumn("min_user_spend", "REAL DEFAULT 0");
  await ensurePromoColumn("min_user_purchases", "INTEGER DEFAULT 0");
  await ensurePromoColumn("allowed_product_ids", "TEXT DEFAULT '[]'");
  await ensurePromoColumn("one_per_user", "INTEGER DEFAULT 0");
  await ensurePromoColumn("is_active", "INTEGER DEFAULT 1");
  await db.run(`UPDATE promo_codes SET discount_type = COALESCE(discount_type, 'percent'), discount_value = CASE WHEN COALESCE(discount_value, 0) = 0 THEN COALESCE(discount_percent, 0) ELSE discount_value END`);

  // Initialize Telegraf Bot
  let bot: Telegraf | null = null;
  if (TELEGRAM_BOT_TOKEN && !IS_DESKTOP_APP) {
    bot = new Telegraf(TELEGRAM_BOT_TOKEN);
    bot.catch((error, ctx) => {
      console.error("Telegram bot handler error:", error);
      ctx.reply("Произошла ошибка в боте. Попробуйте еще раз или напишите в поддержку.").catch(() => {});
    });

    const mainMenu = {
      inline_keyboard: [
        [{ text: "Запустить парсинг", callback_data: "parse:start" }],
        [{ text: "Купить задачи", callback_data: "menu:tasks" }, { text: "Аренда доступа", callback_data: "menu:rent" }],
        [{ text: "Профиль", callback_data: "menu:profile" }, { text: "Скачать парсер", callback_data: "menu:download" }],
        [{ text: "Админка", callback_data: "admin:panel" }],
        [{ text: "Сайт FRESKO", url: "https://fresko.top" }, { text: "Поддержка", url: "https://t.me/Fresko_CT" }],
      ],
    };

    type TelegramParseSession = {
      step: "keyword" | "limit" | "confirm";
      keyword?: string;
      engine: "google" | "duckduckgo";
      country: string;
      limit: number;
      filters: string[];
    };
    type TelegramAdminGrantSession = {
      action: "credits" | "plan";
      step: "target" | "amount" | "plan";
      target?: any;
    };
    type TelegramAdminVlessSession = {
      step: "add";
    };
    const telegramParseSessions = new Map<string, TelegramParseSession>();
    const telegramAdminGrantSessions = new Map<string, TelegramAdminGrantSession>();
    const telegramAdminVlessSessions = new Map<string, TelegramAdminVlessSession>();

    function telegramBaseUsername(ctx: any) {
      return String(ctx.from?.username || ctx.from?.first_name || `user_${ctx.from?.id || Date.now()}`)
        .trim()
        .replace(/\s+/g, "_")
        .slice(0, 48) || `user_${ctx.from?.id || Date.now()}`;
    }

    async function uniqueUsername(base: string, telegramId: string, currentUserId = "") {
      const cleanBase = (base || `user_${telegramId}`).trim().replace(/\s+/g, "_").slice(0, 48) || `user_${telegramId}`;
      const variants = [cleanBase, `${cleanBase}_${telegramId.slice(-6)}`, `tg_${telegramId}`];
      for (const candidate of variants) {
        const existing = await db.get(`SELECT id FROM users WHERE username = ? AND id != ?`, [candidate, currentUserId || "__new__"]);
        if (!existing) return candidate;
      }
      return `tg_${telegramId}_${Date.now().toString(36)}`;
    }

    async function ensureTelegramUser(ctx: any) {
      const telegramId = String(ctx.from.id);
      const preferredUsername = telegramBaseUsername(ctx);
      let user = await db.get(`SELECT * FROM users WHERE telegram_id = ?`, [telegramId]);
      if (user) {
        if (!user.username || String(user.username).startsWith("user_")) {
          const nextUsername = await uniqueUsername(preferredUsername, telegramId, user.id);
          await db.run(`UPDATE users SET username = ? WHERE id = ?`, [nextUsername, user.id]).catch(() => {});
          user = await db.get(`SELECT * FROM users WHERE id = ?`, [user.id]);
        }
        return user;
      }

      const sameUsername = await db.get(`SELECT * FROM users WHERE username = ?`, [preferredUsername]);
      if (sameUsername && (!sameUsername.telegram_id || String(sameUsername.telegram_id) === telegramId)) {
        await db.run(`UPDATE users SET telegram_id = ? WHERE id = ?`, [telegramId, sameUsername.id]);
        return db.get(`SELECT * FROM users WHERE id = ?`, [sameUsername.id]);
      }

      const id = uuidv4();
      const username = await uniqueUsername(preferredUsername, telegramId);
      try {
        await db.run(
          `INSERT INTO users (id, username, telegram_id, plan) VALUES (?, ?, ?, ?)`,
          [id, username, telegramId, "NONE"]
        );
        user = await db.get(`SELECT * FROM users WHERE id = ?`, [id]);
      } catch (error: any) {
        if (error?.code !== "SQLITE_CONSTRAINT") throw error;
        user = await db.get(`SELECT * FROM users WHERE telegram_id = ?`, [telegramId]);
        if (!user) throw error;
      }
      return user;
    }

    async function hasPriorRentPurchase(userId: string) {
      const row = await db.get(
        `SELECT id FROM transactions WHERE user_id = ? AND type = 'rent' AND amount > 0 LIMIT 1`,
        [userId]
      );
      return Boolean(row);
    }

    function profileText(user: any) {
      const expires = user.plan_expires_at
        ? new Date(user.plan_expires_at).toLocaleString("ru-RU")
        : "нет активной аренды";
      return [
        "<b>FRESKO Parser</b>",
        "",
        `<b>Аккаунт:</b> ${user.username || "без username"}`,
        `<b>План:</b> ${user.plan || "NONE"}`,
        `<b>Аренда до:</b> ${expires}`,
        `<b>Задачи:</b> ${Number(user.task_credits || 0)}`,
        `<b>Баланс:</b> $${Number(user.balance || 0).toFixed(2)}`,
      ].join("\n");
    }

    function isTelegramAdmin(ctx: any, user?: any) {
      const telegramId = String(ctx.from?.id || "");
      return Boolean((ADMIN_TELEGRAM_ID && telegramId === String(ADMIN_TELEGRAM_ID)) || user?.plan === "ADMIN");
    }

    function canDownloadDesktop(user: any) {
      return isAccessActive(user as UserRow) || Number(user?.task_credits || 0) > 0;
    }

    async function sendMainMenu(ctx: any, text?: string) {
      const user = await ensureTelegramUser(ctx);
      const body = text || `${profileText(user)}\n\nВыберите, что нужно купить или открыть.`;
      if (ctx.callbackQuery) {
        await ctx.editMessageText(body, { parse_mode: "HTML", reply_markup: mainMenu }).catch(() =>
          ctx.reply(body, { parse_mode: "HTML", reply_markup: mainMenu })
        );
      } else {
        await ctx.reply(body, { parse_mode: "HTML", reply_markup: mainMenu });
      }
    }

    async function sendBuyMenu(ctx: any) {
      const text = [
        "<b>Покупка задач</b>",
        "",
        "Разовые задачи дают сбор до <b>100 контактов</b> каждая.",
        "Чем больше пакет, тем ниже цена задачи.",
      ].join("\n");
      await ctx.editMessageText(text, {
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [{ text: "1 задача - $0.5", callback_data: "buy:task_1" }],
            [{ text: "10 задач - $4", callback_data: "buy:task_10" }, { text: "30 задач - $9", callback_data: "buy:task_30" }],
            [{ text: "100 задач - $25", callback_data: "buy:task_100" }],
            [{ text: "Пример CSV", callback_data: "demo:csv" }],
            [{ text: "Назад", callback_data: "menu:home" }],
          ],
        },
      }).catch(() => ctx.reply(text, { parse_mode: "HTML" }));
    }

    async function sendRentMenu(ctx: any) {
      const user = await ensureTelegramUser(ctx);
      const showFirstOffer = !(await hasPriorRentPurchase(user.id));
      const showMonthSale = Date.now() <= MONTH_SALE_DEADLINE_MS;
      const text = [
        "<b>Аренда доступа</b>",
        "",
        "Аренда открывает парсер на выбранный срок без списания задач.",
        "Пакеты можно продлевать: срок добавится к текущему активному доступу.",
        showFirstOffer ? "" : "",
        showFirstOffer ? "Первый тест-день доступен за <b>$2</b>." : "",
        showMonthSale ? "" : "",
        showMonthSale ? "<b>Акция до конца дня:</b> 30 дней за <b>$20</b> вместо $30." : "",
      ].join("\n");
      const keyboard = [
        ...(showMonthSale ? [[{ text: "30 дней - $20 до конца дня", callback_data: "buy:sale_1m_20" }]] : []),
        ...(showFirstOffer ? [[{ text: "Первый тест-день - $2", callback_data: "buy:first_1d" }]] : []),
        [{ text: "24 часа - $3", callback_data: "buy:1d" }, { text: "3 дня - $6", callback_data: "buy:3d" }],
        [{ text: "7 дней - $10", callback_data: "buy:7d" }, { text: "30 дней - $30", callback_data: "buy:1m" }],
        [{ text: "Назад", callback_data: "menu:home" }],
      ];
      await ctx.editMessageText(text, {
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: keyboard },
      }).catch(() => ctx.reply(text, { parse_mode: "HTML" }));
    }

    async function sendInvoice(ctx: any, productId: string) {
      const user = await ensureTelegramUser(ctx);
      const product = TASK_PRODUCTS[productId] || PLAN_DEFINITIONS[productId];
      if (!product) {
        await ctx.answerCbQuery("Тариф не найден").catch(() => {});
        return;
      }
      if (!CRYPTO_BOT_TOKEN) {
        await ctx.editMessageText(
          [
            "<b>Оплата пока не включена</b>",
            "",
            `Пакет: <b>${product.label}</b>`,
            `Цена: <b>$${product.amountUsd}</b>`,
            "",
            "Нужно добавить CRYPTO_BOT_TOKEN на сервер. Пока можно принять оплату вручную через поддержку.",
          ].join("\n"),
          {
            parse_mode: "HTML",
            reply_markup: { inline_keyboard: [[{ text: "Поддержка", url: "https://t.me/Fresko_CT" }], [{ text: "Назад", callback_data: "menu:home" }]] },
          }
        );
        return;
      }

      const invoice = await createCryptoInvoice(user.id, productId);
      await ctx.editMessageText(
        [
          "<b>Счет создан</b>",
          "",
          `Пакет: <b>${product.label}</b>`,
          `Цена: <b>$${product.amountUsd} ${product.asset}</b>`,
          "",
          "После оплаты доступ или задачи начислятся автоматически.",
        ].join("\n"),
        {
          parse_mode: "HTML",
          reply_markup: {
            inline_keyboard: [
              [{ text: "Оплатить через CryptoBot", url: invoice.url }],
              [{ text: "Профиль", callback_data: "menu:profile" }, { text: "Назад", callback_data: "menu:home" }],
            ],
          },
        }
      );
    }

    async function sendDownload(ctx: any) {
      const user = await ensureTelegramUser(ctx);
      if (!canDownloadDesktop(user)) {
        const text = [
          "<b>Скачать парсер можно после покупки</b>",
          "",
          "Нужна активная аренда или хотя бы одна купленная задача.",
          "Можно купить задачу от $0.5 или арендовать доступ.",
        ].join("\n");
        const extra = {
          parse_mode: "HTML",
          reply_markup: {
            inline_keyboard: [
              [{ text: "Купить задачи", callback_data: "menu:tasks" }, { text: "Аренда", callback_data: "menu:rent" }],
              [{ text: "Назад", callback_data: "menu:home" }],
            ],
          },
        };
        if (ctx.callbackQuery) await ctx.editMessageText(text, extra).catch(() => ctx.reply(text, extra));
        else await ctx.reply(text, extra);
        return;
      }

      const text = "<b>Свежая версия FRESKO Parser</b>\n\nСкачать установщик для Windows:";
      const extra = {
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [{ text: "Скачать .EXE", url: "https://fresko.top/api/download/desktop" }],
            [{ text: "Логин/пароль для приложения", callback_data: "desktop:credentials" }],
            [{ text: "Назад", callback_data: "menu:home" }],
          ],
        },
      };
      if (ctx.callbackQuery) await ctx.editMessageText(text, extra).catch(() => ctx.reply(text, extra));
      else await ctx.reply(text, extra);
    }

    async function sendDesktopCredentials(ctx: any) {
      const user = await ensureTelegramUser(ctx);
      if (!canDownloadDesktop(user)) {
        await ctx.reply("Сначала купите аренду или задачу, потом я выдам доступ к приложению.", {
          reply_markup: { inline_keyboard: [[{ text: "Купить", callback_data: "menu:tasks" }, { text: "Аренда", callback_data: "menu:rent" }]] },
        });
        return;
      }
      const password = crypto.randomBytes(5).toString("base64url");
      const hashed = await bcrypt.hash(password, 10);
      await db.run(`UPDATE users SET password = ? WHERE id = ?`, [hashed, user.id]);
      await ctx.reply(
        [
          "<b>Данные для входа в FRESKO Parser</b>",
          "",
          `<b>Логин:</b> <code>${user.username}</code>`,
          `<b>Пароль:</b> <code>${password}</code>`,
          "",
          "Откройте приложение, выберите вход и вставьте эти данные.",
          "Если пароль потеряется, нажмите эту кнопку еще раз.",
        ].join("\n"),
        {
          parse_mode: "HTML",
          reply_markup: { inline_keyboard: [[{ text: "Скачать приложение", url: "https://fresko.top/api/download/desktop" }]] },
        }
      );
    }

    async function sendDemoCsv(ctx: any) {
      const csv = [
        "Type,Value,Normalized Value,Validation Status,Validation Score,Query,Source,Found At",
        "\"email\",\"sales@example-company.com\",\"sales@example-company.com\",\"valid\",\"92\",\"тату мастера санкт-петербург\",\"https://example-company.com/contacts\",\"31.05.2026, 12:00\"",
        "\"phone\",\"+7 999 123-45-67\",\"+79991234567\",\"valid\",\"88\",\"тату мастера санкт-петербург\",\"https://example-company.com/contacts\",\"31.05.2026, 12:00\"",
        "\"site\",\"https://example-company.com\",\"https://example-company.com\",\"valid\",\"80\",\"тату мастера санкт-петербург\",\"https://example-company.com\",\"31.05.2026, 12:00\"",
      ].join("\n");
      await ctx.replyWithDocument(
        { source: Buffer.from("\uFEFF" + csv, "utf8"), filename: "fresko_demo_results.csv" },
        {
          caption: "Пример файла, который бот отправляет после парсинга: контакты, источник и score качества.",
          reply_markup: {
            inline_keyboard: [
              [{ text: "Купить задачи", callback_data: "menu:tasks" }, { text: "Запустить парсинг", callback_data: "parse:start" }],
            ],
          },
        }
      );
    }

    async function findTelegramAdminTarget(targetId: string) {
      const value = String(targetId || "").trim().replace(/^@/, "");
      if (!value) return null;
      return db.get(
        `SELECT id, username, email, telegram_id, plan, plan_expires_at, task_credits, balance
         FROM users
         WHERE id = ? OR username = ? OR username = ? OR email = ? OR telegram_id = ?
         LIMIT 1`,
        [value, value, `@${value}`, value, value]
      );
    }

    function formatTelegramTargetUser(user: any) {
      const expires = user?.plan_expires_at ? new Date(user.plan_expires_at).toLocaleString("ru-RU") : "нет";
      return [
        `<b>${user?.username || user?.email || user?.id}</b>`,
        `ID: <code>${user?.id}</code>`,
        `TG: <code>${user?.telegram_id || "нет"}</code>`,
        `План: <b>${user?.plan || "NONE"}</b> до ${expires}`,
        `Задачи: <b>${Number(user?.task_credits || 0)}</b>`,
      ].join("\n");
    }

    async function sendTelegramAdminTargetPrompt(ctx: any, action: "credits" | "plan") {
      const user = await ensureTelegramUser(ctx);
      if (!isTelegramAdmin(ctx, user)) return ctx.reply("Доступ к админке закрыт.");
      telegramAdminGrantSessions.set(parseSessionKey(ctx), { action, step: "target" });
      const text = [
        action === "credits" ? "<b>Выдать задачи</b>" : "<b>Выдать подписку</b>",
        "",
        "Отправь пользователя одним сообщением:",
        "<code>id</code>, <code>username</code>, <code>email</code> или <code>telegram_id</code>.",
      ].join("\n");
      const extra = {
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: [[{ text: "Отмена", callback_data: "admin:grant:cancel" }]] },
      };
      if (ctx.callbackQuery) await ctx.editMessageText(text, extra).catch(() => ctx.reply(text, extra));
      else await ctx.reply(text, extra);
    }

    async function sendTelegramAdminPlanPicker(ctx: any, target: any) {
      await ctx.reply(
        ["<b>Выдать подписку</b>", "", formatTelegramTargetUser(target), "", "Выбери срок:"].join("\n"),
        {
          parse_mode: "HTML",
          reply_markup: {
            inline_keyboard: [
              [{ text: "24 часа", callback_data: "admin:grantplan:1d" }, { text: "3 дня", callback_data: "admin:grantplan:3d" }],
              [{ text: "7 дней", callback_data: "admin:grantplan:7d" }, { text: "1 месяц", callback_data: "admin:grantplan:1m" }],
              [{ text: "3 месяца", callback_data: "admin:grantplan:3m" }, { text: "1 год", callback_data: "admin:grantplan:1y" }],
              [{ text: "Lifetime", callback_data: "admin:grantplan:forever" }, { text: "ADMIN", callback_data: "admin:grantplan:ADMIN" }],
              [{ text: "Отмена", callback_data: "admin:grant:cancel" }],
            ],
          },
        }
      );
    }

    async function finishTelegramCreditsGrant(ctx: any, target: any, amount: number) {
      const safeAmount = Math.max(0, Math.trunc(Number(amount) || 0));
      if (safeAmount <= 0) return ctx.reply("Количество задач должно быть больше 0.");
      await db.run(`UPDATE users SET task_credits = COALESCE(task_credits, 0) + ? WHERE id = ?`, [safeAmount, target.id]);
      await db.run(
        `INSERT INTO transactions (id, user_id, amount, type, description) VALUES (?, ?, ?, ?, ?)`,
        [uuidv4(), target.id, 0, "admin_credits", `TG админ выдал задачи: +${safeAmount}`]
      );
      const fresh = await db.get(`SELECT id, username, email, telegram_id, plan, plan_expires_at, task_credits, balance FROM users WHERE id = ?`, [target.id]);
      if (fresh?.telegram_id) {
        await bot?.telegram.sendMessage(fresh.telegram_id, `Администратор выдал вам ${safeAmount} задач. Сейчас доступно: ${Number(fresh.task_credits || 0)}.`).catch(() => {});
      }
      await ctx.reply(
        ["<b>Готово</b>", "", `Выдано задач: <b>${safeAmount}</b>`, "", formatTelegramTargetUser(fresh)].join("\n"),
        { parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ text: "Админка", callback_data: "admin:panel" }]] } }
      );
    }

    async function finishTelegramPlanGrant(ctx: any, target: any, planId: string) {
      if (planId === "ADMIN") {
        await db.run(`UPDATE users SET plan = 'ADMIN', plan_expires_at = NULL WHERE id = ?`, [target.id]);
        await db.run(
          `INSERT INTO transactions (id, user_id, amount, type, description) VALUES (?, ?, ?, ?, ?)`,
          [uuidv4(), target.id, 0, "admin_plan", "TG админ выдал план ADMIN"]
        );
      } else {
        await applyProductPurchase(target.id, planId, "admin_tg", "", 0);
      }
      const fresh = await db.get(`SELECT id, username, email, telegram_id, plan, plan_expires_at, task_credits, balance FROM users WHERE id = ?`, [target.id]);
      if (fresh?.telegram_id) {
        await bot?.telegram.sendMessage(fresh.telegram_id, `Администратор выдал доступ: ${planId}.`).catch(() => {});
      }
      await ctx.reply(
        ["<b>Готово</b>", "", `Выдан план: <b>${planId}</b>`, "", formatTelegramTargetUser(fresh)].join("\n"),
        { parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ text: "Админка", callback_data: "admin:panel" }]] } }
      );
    }

    async function sendTelegramAdminPanel(ctx: any) {
      const user = await ensureTelegramUser(ctx);
      if (!isTelegramAdmin(ctx, user)) {
        await ctx.reply("Доступ к админке закрыт.");
        return;
      }
      const [users, tasks, payments, tickets, recentUsers, recentTasks] = await Promise.all([
        db.get(`SELECT COUNT(*) as total, SUM(CASE WHEN plan = 'ADMIN' THEN 1 ELSE 0 END) as admins, SUM(CASE WHEN telegram_id IS NOT NULL THEN 1 ELSE 0 END) as telegram FROM users`),
        db.get(`SELECT COUNT(*) as total, SUM(CASE WHEN status IN ('pending','queued','starting','running') THEN 1 ELSE 0 END) as active, SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed, SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed, COALESCE(SUM(results_count), 0) as results FROM parser_tasks`),
        db.get(`SELECT COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0) as revenue, COUNT(*) as total FROM transactions`),
        db.get(`SELECT COUNT(*) as total, SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) as open FROM tickets`),
        db.all(`SELECT username, plan, task_credits, created_at FROM users ORDER BY datetime(created_at) DESC LIMIT 5`),
        db.all(`SELECT keyword, status, progress, results_count, created_at FROM parser_tasks ORDER BY datetime(created_at) DESC LIMIT 5`),
      ]);
      const recentUsersText = recentUsers.map((item: any) => `• ${item.username || "user"} | ${item.plan || "NONE"} | задач: ${item.task_credits || 0}`).join("\n") || "нет";
      const recentTasksText = recentTasks.map((item: any) => `• ${String(item.keyword || "").slice(0, 38)} | ${item.status} | ${item.results_count || 0}`).join("\n") || "нет";
      const text = [
        "<b>FRESKO TG Admin</b>",
        "",
        `<b>Пользователи:</b> ${Number(users?.total || 0)} | TG: ${Number(users?.telegram || 0)} | admins: ${Number(users?.admins || 0)}`,
        `<b>Задачи:</b> ${Number(tasks?.total || 0)} | active: ${Number(tasks?.active || 0)} | done: ${Number(tasks?.completed || 0)} | failed: ${Number(tasks?.failed || 0)}`,
        `<b>Контакты:</b> ${Number(tasks?.results || 0)}`,
        `<b>Очередь:</b> active ${activeParserTasks.size}/${maxActiveParserTasks}, pending ${parserQueue.length}`,
        `<b>Выручка:</b> $${Number(payments?.revenue || 0).toFixed(2)} | транзакций: ${Number(payments?.total || 0)}`,
        `<b>Тикеты:</b> ${Number(tickets?.open || 0)} open / ${Number(tickets?.total || 0)} total`,
        "",
        "<b>Новые пользователи</b>",
        recentUsersText,
        "",
        "<b>Последние задачи</b>",
        recentTasksText,
      ].join("\n");
      const extra = {
        parse_mode: "HTML",
        reply_markup: {
           inline_keyboard: [
             [{ text: "Выдать подписку", callback_data: "admin:grant:plan" }, { text: "Выдать задачи", callback_data: "admin:grant:credits" }],
             [{ text: "VLESS профили", callback_data: "admin:vless" }],
             [{ text: "Обновить", callback_data: "admin:panel" }, { text: "Сайт-админка", url: "https://fresko.top" }],
             [{ text: "Назад", callback_data: "menu:home" }],
          ],
        },
      };
      if (ctx.callbackQuery) await ctx.editMessageText(text, extra).catch(() => ctx.reply(text, extra));
      else await ctx.reply(text, extra);
    }

    function escapeTelegramHtml(value: unknown) {
      return String(value ?? "").replace(/[&<>]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[char] || char));
    }

    async function sendTelegramVlessPanel(ctx: any) {
      const user = await ensureTelegramUser(ctx);
      if (!isTelegramAdmin(ctx, user)) return ctx.reply("Доступ к админке закрыт.");
      const profiles = await db.all(`SELECT * FROM cloud_vless_profiles ORDER BY is_active DESC, datetime(created_at) DESC LIMIT 10`);
      const lines = profiles.map((profile: any) => {
        const item = publicVlessProfile(profile);
        return `${item.is_active ? "🟢" : "⚪"} <b>${escapeTelegramHtml(item.name)}</b>\n<code>${escapeTelegramHtml(item.host)}:${escapeTelegramHtml(item.port)}</code> · <code>${escapeTelegramHtml(item.uuid_masked)}</code>`;
      });
      const keyboard = profiles.flatMap((profile: any) => {
        const item = publicVlessProfile(profile);
        return [[
          ...(!item.is_active ? [{ text: `Активировать ${String(item.name).slice(0, 18)}`, callback_data: `admin:vless:activate:${item.id}` }] : []),
          { text: `Удалить ${String(item.name).slice(0, 18)}`, callback_data: `admin:vless:delete:${item.id}` },
        ]];
      });
      keyboard.push([{ text: "Добавить VLESS", callback_data: "admin:vless:add" }]);
      keyboard.push([{ text: "Обновить", callback_data: "admin:vless" }, { text: "Админка", callback_data: "admin:panel" }]);
      const text = [
        "<b>VLESS профили</b>",
        "",
        profiles.length ? lines.join("\n\n") : "Профили пока не добавлены.",
        "",
        "Активным может быть один профиль.",
      ].join("\n");
      const extra = { parse_mode: "HTML", reply_markup: { inline_keyboard: keyboard } };
      if (ctx.callbackQuery) await ctx.editMessageText(text, extra).catch(() => ctx.reply(text, extra));
      else await ctx.reply(text, extra);
    }

    async function sendTelegramVlessAddPrompt(ctx: any) {
      const user = await ensureTelegramUser(ctx);
      if (!isTelegramAdmin(ctx, user)) return ctx.reply("Доступ к админке закрыт.");
      telegramAdminVlessSessions.set(parseSessionKey(ctx), { step: "add" });
      const text = [
        "<b>Добавить VLESS</b>",
        "",
        "Отправь одним сообщением название и ключ:",
        "<code>Название профиля",
        "vless://uuid@host:port?...</code>",
        "",
        "Новый профиль сразу станет активным. Сообщение с ключом будет удалено после сохранения.",
      ].join("\n");
      const extra = { parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ text: "Отмена", callback_data: "admin:vless:cancel" }]] } };
      if (ctx.callbackQuery) await ctx.editMessageText(text, extra).catch(() => ctx.reply(text, extra));
      else await ctx.reply(text, extra);
    }

    function parseSessionKey(ctx: any) {
      return String(ctx.from?.id || ctx.chat?.id || "");
    }

    async function sendParseIntro(ctx: any) {
      await ensureTelegramUser(ctx);
      telegramParseSessions.set(parseSessionKey(ctx), {
        step: "keyword",
        engine: "google",
        country: "ru",
        limit: 100,
        filters: ["email", "phone"],
      });
      const text = [
        "<b>Новая задача парсинга</b>",
        "",
        "Напишите поисковый запрос одним сообщением.",
        "Например: <code>строительные компании москва контакты</code>",
      ].join("\n");
      const extra = {
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: [[{ text: "Отмена", callback_data: "parse:cancel" }]] },
      };
      if (ctx.callbackQuery) {
        await ctx.editMessageText(text, extra).catch(() => ctx.reply(text, extra));
      } else {
        await ctx.reply(text, extra);
      }
    }

    async function sendParseSettings(ctx: any, session: TelegramParseSession) {
      session.step = "confirm";
      const text = [
        "<b>Проверьте задачу</b>",
        "",
        `<b>Запрос:</b> ${session.keyword}`,
        `<b>Поисковик:</b> ${session.engine === "google" ? "Google" : "DuckDuckGo"}`,
        `<b>Страна:</b> ${session.country.toUpperCase()}`,
        `<b>Лимит:</b> ${session.limit} контактов`,
        `<b>Фильтры:</b> email + phone`,
      ].join("\n");
      const extra = {
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [
            [{ text: session.engine === "google" ? "Google выбран" : "Google", callback_data: "parse:engine:google" }, { text: session.engine === "duckduckgo" ? "DuckDuckGo выбран" : "DuckDuckGo", callback_data: "parse:engine:duckduckgo" }],
            [{ text: "RU", callback_data: "parse:country:ru" }, { text: "US", callback_data: "parse:country:us" }, { text: "DE", callback_data: "parse:country:de" }],
            [{ text: "KZ", callback_data: "parse:country:kz" }, { text: "UA", callback_data: "parse:country:ua" }],
            [{ text: "25", callback_data: "parse:limit:25" }, { text: "50", callback_data: "parse:limit:50" }, { text: "100", callback_data: "parse:limit:100" }],
            [{ text: "Запустить", callback_data: "parse:confirm" }, { text: "Отмена", callback_data: "parse:cancel" }],
          ],
        },
      };
      if (ctx.callbackQuery) {
        await ctx.editMessageText(text, extra).catch(() => ctx.reply(text, extra));
      } else {
        await ctx.reply(text, extra);
      }
    }

    async function createTelegramParserTask(user: any, session: TelegramParseSession) {
      const freshUser = await db.get(
        `SELECT id, username, email, telegram_id, plan, plan_expires_at, balance, task_credits FROM users WHERE id = ?`,
        [user.id]
      );
      const hasRentalAccess = isAccessActive(freshUser as UserRow);
      const availableTaskCredits = Number(freshUser?.task_credits || 0);
      if (!hasRentalAccess && availableTaskCredits <= 0) {
        throw new Error("Нужна аренда доступа или купленная задача");
      }

      const taskId = uuidv4();
      const now = new Date().toISOString();
      const maxLimit = hasRentalAccess ? 500 : TASK_CONTACT_LIMIT;
      const safeLimit = Math.max(1, Math.min(Number(session.limit) || TASK_CONTACT_LIMIT, maxLimit));
      const newTask: ParserTask = {
        id: taskId,
        source: "cloud",
        userId: freshUser.id,
        accountId: null,
        category: "Telegram Parser",
        service: "Telegram Bot",
        keyword: String(session.keyword || "").trim(),
        link: String(session.keyword || "").trim(),
        engine: session.engine,
        country: session.country || "ru",
        status: "pending",
        progress: 0,
        resultsCount: 0,
        limit: safeLimit,
        filters: session.filters,
        proxyId: null,
        logs: ["Задача создана из Telegram"],
        error: null,
        createdAt: now,
        updatedAt: now,
      };
      await db.run(
        `INSERT INTO parser_tasks (
          id, source, user_id, account_id, category, service, keyword, engine, country,
          limit_count, filters_json, proxy_id, status, progress, results_count, logs_json, error,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          newTask.id,
          newTask.source,
          newTask.userId,
          null,
          newTask.category,
          newTask.service,
          newTask.keyword,
          newTask.engine,
          newTask.country,
          newTask.limit,
          JSON.stringify(newTask.filters),
          null,
          newTask.status,
          newTask.progress,
          newTask.resultsCount,
          JSON.stringify(newTask.logs),
          null,
          now,
          now,
        ]
      );

      if (!hasRentalAccess) {
        await db.run(`UPDATE users SET task_credits = task_credits - 1 WHERE id = ? AND task_credits > 0`, [freshUser.id]);
        await db.run(
          `INSERT INTO transactions (id, user_id, amount, type, description) VALUES (?, ?, ?, ?, ?)`,
          [uuidv4(), freshUser.id, -1, "task_spend", `Telegram задача ${taskId} до ${TASK_CONTACT_LIMIT} контактов`]
        );
      }

      enqueueParserTask({
        taskId,
        keyword: newTask.keyword,
        engine: newTask.engine,
        proxyId: undefined,
        limit: newTask.limit,
        filters: newTask.filters,
        country: newTask.country,
      });
      return taskId;
    }

    async function sendTelegramTaskFile(chatId: number, taskId: string) {
      const maxAttempts = 225;
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const task = await getParserTask(taskId);
        if (!task) {
          await bot?.telegram.sendMessage(chatId, "Задача не найдена. Напишите в поддержку.").catch(() => {});
          return;
        }
        if (task.status === "failed") {
          await bot?.telegram.sendMessage(chatId, `Задача упала: ${task.error || "неизвестная ошибка"}`).catch(() => {});
          return;
        }
        if (task.status === "completed") {
          const rows = await listParserResults([taskId]);
          if (!rows.length) {
            await bot?.telegram.sendMessage(chatId, "Задача завершена, но контакты не найдены. Попробуйте другой запрос или страну.").catch(() => {});
            return;
          }
          const exportPayload = await exportParserResults(rows, new Map([[task.id, task]]), taskId, "fresko_telegram_results");
          await bot?.telegram.sendDocument(
            chatId,
            { source: Buffer.from(exportPayload.body, "utf8"), filename: `fresko_results_${taskId}.csv` },
            { caption: `Готово. Найдено контактов: ${rows.length}` }
          ).catch(() => {});
          return;
        }
        if (attempt > 0 && attempt % 30 === 0) {
          await bot?.telegram.sendMessage(chatId, `Задача еще идет: ${task.progress || 0}%, найдено ${task.resultsCount || 0}.`).catch(() => {});
        }
        await new Promise((resolve) => setTimeout(resolve, 8000));
      }
      await bot?.telegram.sendMessage(chatId, "Задача еще выполняется. Результаты можно будет скачать на сайте в разделе результатов.").catch(() => {});
    }

    bot.start(async (ctx) => {
      const payload = ctx.payload;
      
      if (payload.startsWith("login_")) {
        const code = payload.replace("login_", "");
        const user = await ensureTelegramUser(ctx);
        
        await db.run(`UPDATE telegram_auth_requests SET status = 'completed', user_id = ? WHERE code = ?`, [user.id, code]);
        ctx.reply("вњ… РЈСЃРїРµС€РЅР°СЏ Р°РІС‚РѕСЂРёР·Р°С†РёСЏ! Р’РµСЂРЅРёС‚РµСЃСЊ РЅР° СЃР°Р№С‚.");
      } else if (payload.startsWith("link_")) {
        const code = payload.replace("link_", "");
        const telegramId = ctx.from.id.toString();
        
        const req = await db.get(`SELECT * FROM telegram_auth_requests WHERE code = ?`, [code]);
        if (req && req.user_id) {
          const existingTelegramUser = await db.get(`SELECT id FROM users WHERE telegram_id = ?`, [telegramId]);
          if (existingTelegramUser && existingTelegramUser.id !== req.user_id) {
            await db.run(`UPDATE users SET telegram_id = NULL WHERE id = ?`, [existingTelegramUser.id]);
          }
          await db.run(`UPDATE users SET telegram_id = ? WHERE id = ?`, [telegramId, req.user_id]);
          await db.run(`UPDATE telegram_auth_requests SET status = 'completed' WHERE code = ?`, [code]);
          ctx.reply("рџ”— Telegram СѓСЃРїРµС€РЅРѕ РїСЂРёРІСЏР·Р°РЅ! Р’РµСЂРЅРёС‚РµСЃСЊ РЅР° СЃР°Р№С‚.");
        } else {
          ctx.reply("вќЊ РќРµРґРµР№СЃС‚РІРёС‚РµР»СЊРЅС‹Р№ РёР»Рё СѓСЃС‚Р°СЂРµРІС€РёР№ РєРѕРґ РїСЂРёРІСЏР·РєРё.");
        }
      } else {
        await sendMainMenu(ctx, "<b>FRESKO Parser</b>\n\nПокупайте разовые задачи или арендуйте доступ к парсеру прямо в Telegram.");
      }
    });

    bot.command('status', requireAuthBot, async (ctx: any) => {
      const user = ctx.user;
      ctx.reply(profileText(user), { parse_mode: "HTML", reply_markup: mainMenu });
    });

    bot.command("buy", (ctx) => sendMainMenu(ctx, "<b>Покупка FRESKO Parser</b>\n\nВыберите задачи или аренду."));
    bot.command("rent", (ctx) => sendRentMenu(ctx));
    bot.command("parse", (ctx) => sendParseIntro(ctx));
    bot.command("download", (ctx) => sendDownload(ctx));
    bot.command("desktop", (ctx) => sendDesktopCredentials(ctx));
    bot.command("admin", (ctx) => sendTelegramAdminPanel(ctx));
    bot.command("help", (ctx) => sendMainMenu(ctx, "<b>Помощь</b>\n\n/start - меню\n/parse - запустить парсинг\n/status - профиль\n/buy - покупка\n/rent - аренда\n/download - скачать парсер\n/admin - админка"));

    bot.action("menu:home", async (ctx) => {
      await ctx.answerCbQuery().catch(() => {});
      await sendMainMenu(ctx);
    });
    bot.action("menu:profile", async (ctx) => {
      await ctx.answerCbQuery().catch(() => {});
      const user = await ensureTelegramUser(ctx);
      await ctx.editMessageText(profileText(user), { parse_mode: "HTML", reply_markup: mainMenu }).catch((error: any) => {
        if (String(error?.description || error?.message || "").includes("message is not modified")) return;
        return ctx.reply(profileText(user), { parse_mode: "HTML", reply_markup: mainMenu });
      });
    });
    bot.action("menu:tasks", async (ctx) => {
      await ctx.answerCbQuery().catch(() => {});
      await sendBuyMenu(ctx);
    });
    bot.action("menu:rent", async (ctx) => {
      await ctx.answerCbQuery().catch(() => {});
      await sendRentMenu(ctx);
    });
    bot.action("menu:download", async (ctx) => {
      await ctx.answerCbQuery().catch(() => {});
      await sendDownload(ctx);
    });
    bot.action("desktop:credentials", async (ctx) => {
      await ctx.answerCbQuery().catch(() => {});
      await sendDesktopCredentials(ctx);
    });
    bot.action("demo:csv", async (ctx) => {
      await ctx.answerCbQuery().catch(() => {});
      await sendDemoCsv(ctx);
    });
    bot.action("admin:panel", async (ctx) => {
      await ctx.answerCbQuery().catch(() => {});
      await sendTelegramAdminPanel(ctx);
    });
    bot.action("admin:vless", async (ctx) => {
      await ctx.answerCbQuery().catch(() => {});
      await sendTelegramVlessPanel(ctx);
    });
    bot.action("admin:vless:add", async (ctx) => {
      await ctx.answerCbQuery().catch(() => {});
      await sendTelegramVlessAddPrompt(ctx);
    });
    bot.action("admin:vless:cancel", async (ctx) => {
      await ctx.answerCbQuery().catch(() => {});
      telegramAdminVlessSessions.delete(parseSessionKey(ctx));
      await sendTelegramVlessPanel(ctx);
    });
    bot.action(/^admin:vless:activate:(.+)$/, async (ctx: any) => {
      await ctx.answerCbQuery().catch(() => {});
      const user = await ensureTelegramUser(ctx);
      if (!isTelegramAdmin(ctx, user)) return ctx.reply("Доступ к админке закрыт.");
      const profile = await db.get(`SELECT id FROM cloud_vless_profiles WHERE id = ?`, [ctx.match[1]]);
      if (!profile) return ctx.reply("VLESS профиль не найден.");
      await db.run(`UPDATE cloud_vless_profiles SET is_active = 0`);
      await db.run(`UPDATE cloud_vless_profiles SET is_active = 1 WHERE id = ?`, [profile.id]);
      await sendTelegramVlessPanel(ctx);
    });
    bot.action(/^admin:vless:delete:(.+)$/, async (ctx: any) => {
      await ctx.answerCbQuery().catch(() => {});
      const user = await ensureTelegramUser(ctx);
      if (!isTelegramAdmin(ctx, user)) return ctx.reply("Доступ к админке закрыт.");
      await db.run(`DELETE FROM cloud_vless_profiles WHERE id = ?`, [ctx.match[1]]);
      await sendTelegramVlessPanel(ctx);
    });
    bot.action("admin:grant:credits", async (ctx) => {
      await ctx.answerCbQuery().catch(() => {});
      await sendTelegramAdminTargetPrompt(ctx, "credits");
    });
    bot.action("admin:grant:plan", async (ctx) => {
      await ctx.answerCbQuery().catch(() => {});
      await sendTelegramAdminTargetPrompt(ctx, "plan");
    });
    bot.action("admin:grant:cancel", async (ctx) => {
      await ctx.answerCbQuery().catch(() => {});
      telegramAdminGrantSessions.delete(parseSessionKey(ctx));
      await sendTelegramAdminPanel(ctx);
    });
    bot.action(/^admin:grantplan:(.+)$/, async (ctx: any) => {
      await ctx.answerCbQuery().catch(() => {});
      const session = telegramAdminGrantSessions.get(parseSessionKey(ctx));
      if (!session?.target || session.action !== "plan") {
        await ctx.reply("Сессия выдачи подписки устарела. Открой /admin заново.");
        return;
      }
      const planId = ctx.match[1];
      if (planId !== "ADMIN" && !PLAN_DEFINITIONS[planId]) {
        await ctx.reply("Неизвестный план.");
        return;
      }
      telegramAdminGrantSessions.delete(parseSessionKey(ctx));
      await finishTelegramPlanGrant(ctx, session.target, planId);
    });
    bot.action("parse:start", async (ctx) => {
      await ctx.answerCbQuery().catch(() => {});
      await sendParseIntro(ctx);
    });
    bot.action("parse:cancel", async (ctx) => {
      await ctx.answerCbQuery().catch(() => {});
      telegramParseSessions.delete(parseSessionKey(ctx));
      await sendMainMenu(ctx, "<b>Парсинг отменен</b>\n\nМожно запустить новую задачу позже.");
    });
    bot.action(/^parse:engine:(google|duckduckgo)$/, async (ctx: any) => {
      await ctx.answerCbQuery().catch(() => {});
      const session = telegramParseSessions.get(parseSessionKey(ctx));
      if (!session) return sendParseIntro(ctx);
      session.engine = ctx.match[1];
      await sendParseSettings(ctx, session);
    });
    bot.action(/^parse:country:(ru|us|de|kz|ua)$/, async (ctx: any) => {
      await ctx.answerCbQuery().catch(() => {});
      const session = telegramParseSessions.get(parseSessionKey(ctx));
      if (!session) return sendParseIntro(ctx);
      session.country = ctx.match[1];
      await sendParseSettings(ctx, session);
    });
    bot.action(/^parse:limit:(25|50|100)$/, async (ctx: any) => {
      await ctx.answerCbQuery().catch(() => {});
      const session = telegramParseSessions.get(parseSessionKey(ctx));
      if (!session) return sendParseIntro(ctx);
      session.limit = Number(ctx.match[1]);
      await sendParseSettings(ctx, session);
    });
    bot.action("parse:confirm", async (ctx: any) => {
      await ctx.answerCbQuery().catch(() => {});
      const key = parseSessionKey(ctx);
      const session = telegramParseSessions.get(key);
      if (!session?.keyword) return sendParseIntro(ctx);
      try {
        const user = await ensureTelegramUser(ctx);
        const taskId = await createTelegramParserTask(user, session);
        telegramParseSessions.delete(key);
        await ctx.reply(
          [
            "<b>Задача запущена</b>",
            "",
            `Запрос: <b>${session.keyword}</b>`,
            `Лимит: <b>${session.limit}</b>`,
            "",
            "Когда парсинг закончится, я пришлю CSV-файл с контактами.",
          ].join("\n"),
          { parse_mode: "HTML" }
        );
        void sendTelegramTaskFile(ctx.chat.id, taskId);
      } catch (e: any) {
        await ctx.reply(`Не удалось запустить задачу: ${e.message || e}`);
      }
    });
    bot.action(/^buy:(.+)$/, async (ctx: any) => {
      await ctx.answerCbQuery().catch(() => {});
      await sendInvoice(ctx, ctx.match[1]);
    });

    bot.on("text", async (ctx: any, next: any) => {
      const text = String(ctx.message?.text || "").trim();
      if (!text || text.startsWith("/")) return next();
      const key = parseSessionKey(ctx);
      const vlessSession = telegramAdminVlessSessions.get(key);
      if (vlessSession) {
        const adminUser = await ensureTelegramUser(ctx);
        if (!isTelegramAdmin(ctx, adminUser)) {
          telegramAdminVlessSessions.delete(key);
          await ctx.reply("Доступ к админке закрыт.");
          return;
        }
        const lines = text.split(/\r?\n/).map((line: string) => line.trim()).filter(Boolean);
        const urlIndex = lines.findIndex((line: string) => line.startsWith("vless://"));
        const url = urlIndex >= 0 ? lines[urlIndex] : "";
        const name = (urlIndex > 0 ? lines.slice(0, urlIndex).join(" ") : "VLESS профиль").slice(0, 80);
        const parsed = parseVless(url);
        if (!parsed?.uuid || !parsed?.host || !parsed?.port) {
          await ctx.reply("Не удалось прочитать ключ. Отправь название на первой строке и полный vless:// ключ на второй.");
          return;
        }
        await db.run(`UPDATE cloud_vless_profiles SET is_active = 0`);
        await db.run(
          `INSERT INTO cloud_vless_profiles (id, name, url, is_active) VALUES (?, ?, ?, 1)`,
          [uuidv4(), name || "VLESS профиль", url]
        );
        telegramAdminVlessSessions.delete(key);
        await ctx.deleteMessage().catch(() => {});
        await sendTelegramVlessPanel(ctx);
        return;
      }
      const adminSession = telegramAdminGrantSessions.get(key);
      if (adminSession) {
        const adminUser = await ensureTelegramUser(ctx);
        if (!isTelegramAdmin(ctx, adminUser)) {
          telegramAdminGrantSessions.delete(key);
          await ctx.reply("Доступ к админке закрыт.");
          return;
        }
        if (adminSession.step === "target") {
          const target = await findTelegramAdminTarget(text);
          if (!target) {
            await ctx.reply("Пользователь не найден. Отправь id / username / email / telegram_id еще раз или нажми Отмена.", {
              reply_markup: { inline_keyboard: [[{ text: "Отмена", callback_data: "admin:grant:cancel" }]] },
            });
            return;
          }
          adminSession.target = target;
          if (adminSession.action === "credits") {
            adminSession.step = "amount";
            await ctx.reply(
              ["<b>Выдать задачи</b>", "", formatTelegramTargetUser(target), "", "Отправь количество задач числом:"].join("\n"),
              { parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ text: "Отмена", callback_data: "admin:grant:cancel" }]] } }
            );
            return;
          }
          adminSession.step = "plan";
          await sendTelegramAdminPlanPicker(ctx, target);
          return;
        }
        if (adminSession.step === "amount") {
          const amount = Number(text.replace(",", "."));
          if (!Number.isFinite(amount) || amount <= 0) {
            await ctx.reply("Напиши количество задач числом больше 0.");
            return;
          }
          telegramAdminGrantSessions.delete(key);
          await finishTelegramCreditsGrant(ctx, adminSession.target, amount);
          return;
        }
      }
      const session = telegramParseSessions.get(key);
      if (!session) return next();
      if (session.step === "keyword") {
        if (text.length < 3) {
          await ctx.reply("Запрос слишком короткий. Напишите нормальный поисковый запрос.");
          return;
        }
        session.keyword = text.slice(0, 240);
        await sendParseSettings(ctx, session);
        return;
      }
      return next();
    });

    const webhookSecret = crypto
      .createHash("sha256")
      .update(TELEGRAM_BOT_TOKEN)
      .digest("hex")
      .slice(0, 32);
    const webhookPath = `/api/telegram/${webhookSecret}`;
    app.post(webhookPath, bot.webhookCallback(webhookPath));
    bot.telegram.setWebhook(`${CLOUD_API_BASE}${webhookPath}`).then(async () => {
      console.log("Telegram bot webhook enabled!");
      await bot?.telegram.setMyCommands([
        { command: 'start', description: 'Открыть меню' },
        { command: 'parse', description: 'Запустить парсинг' },
        { command: 'status', description: 'Профиль и доступ' },
        { command: 'buy', description: 'Купить задачи' },
        { command: 'rent', description: 'Арендовать доступ' },
        { command: 'download', description: 'Скачать парсер' },
        { command: 'desktop', description: 'Логин для приложения' },
        { command: 'admin', description: 'Админка' },
        { command: 'help', description: 'Помощь' }
      ]);
    }).catch((e) => {
      console.log("Failed to enable Telegram webhook:", e);
    });
  }

  const ADMIN_TELEGRAM_ID = process.env.ADMIN_TELEGRAM_ID;

  async function notifyAdmin(message: string) {
    if (ADMIN_TELEGRAM_ID && bot) {
      try {
        await bot.telegram.sendMessage(ADMIN_TELEGRAM_ID, `рџ”” [ADMIN NOTIFY]\n${message}`);
      } catch (e) {
        console.error("Failed to notify admin via TG:", e);
      }
    }
  }

  async function logAuth(userId: string, req: any) {
    try {
      const id = uuidv4();
      const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
      const ua = req.headers['user-agent'];
      await db.run(`INSERT INTO auth_logs (id, user_id, ip, user_agent) VALUES (?, ?, ?, ?)`, [id, userId, ip, ua]);
    } catch (e) {
      console.error("Failed to log auth:", e);
    }
  }

  // Middleware for Auth
  const requireAuth = (req: any, res: any, next: any) => {
    const cookieToken = req.cookies.token;
    const header = req.headers.authorization || "";
    const bearerToken = header.startsWith("Bearer ") ? header.slice(7) : "";
    const token = cookieToken || bearerToken;
    if (!token) return res.status(401).json({ error: "Unauthorized" });
    try {
      const decoded = jwt.verify(token, JWT_SECRET);
      req.user = decoded;
      next();
    } catch(e) {
      res.status(401).json({ error: "Invalid token" });
    }
  };

  const proxies: any[] = [];
  const desktopStateDir = path.join(process.cwd(), "shared");
  const desktopSessionPath = path.join(desktopStateDir, "desktop-session.json");
  const desktopProxiesPath = path.join(desktopStateDir, "desktop-proxies.json");
  const desktopSettingsPath = path.join(desktopStateDir, "desktop-settings.json");
  let desktopSession: any = null;
  let desktopProxies: any[] = [];
  let desktopSettings: DesktopSettings = {
    threads: 5,
    timeoutSeconds: 15,
    vlessAdapterUrl: "",
  };

  async function loadJsonFile<T>(filePath: string, fallback: T): Promise<T> {
    try {
      return JSON.parse(await fs.readFile(filePath, "utf8")) as T;
    } catch {
      return fallback;
    }
  }

  async function saveJsonFile(filePath: string, payload: unknown) {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify(payload, null, 2), "utf8");
  }

  if (IS_DESKTOP_APP) {
    desktopSession = await loadJsonFile(desktopSessionPath, null);
    desktopProxies = await loadJsonFile(desktopProxiesPath, []);
    desktopSettings = await loadJsonFile(desktopSettingsPath, desktopSettings);
    proxies.push(...desktopProxies);
  }

  desktopSettings = {
    threads: clamp(Number(desktopSettings.threads) || 5, 1, 12),
    timeoutSeconds: clamp(Number(desktopSettings.timeoutSeconds) || 15, 5, 120),
    vlessAdapterUrl: String(desktopSettings.vlessAdapterUrl || "").trim(),
  };

  await db.exec(`
    INSERT INTO parser_tasks (
      id,
      source,
      user_id,
      category,
      service,
      keyword,
      engine,
      country,
      limit_count,
      filters_json,
      status,
      progress,
      results_count,
      logs_json,
      created_at,
      updated_at
    )
    SELECT
      orders.id,
      'cloud',
      orders.user_id,
      orders.category,
      orders.service,
      orders.link,
      'google',
      'ru',
      10,
      '["email","phone"]',
      orders.status,
      CASE WHEN LOWER(orders.status) = 'completed' THEN 100 ELSE 0 END,
      0,
      '[]',
      orders.created_at,
      orders.created_at
    FROM orders
    WHERE NOT EXISTS (
      SELECT 1 FROM parser_tasks WHERE parser_tasks.id = orders.id
    );
  `);

  await db.run(
    `UPDATE parser_tasks
      SET status = 'failed',
          error = COALESCE(error, 'Task interrupted after restart'),
          updated_at = CURRENT_TIMESTAMP
      WHERE LOWER(status) IN ('pending', 'queued', 'starting', 'running')`
  );

  function ensureDesktop(req: any, res: any, next: any) {
    if (!IS_DESKTOP_APP) return res.status(404).json({ error: "Desktop mode is disabled" });
    next();
  }

  async function refreshDesktopSessionUser() {
    if (!desktopSession?.token) return desktopSession?.user || null;
    try {
      const data = await cloudRequest("/api/auth/token-me", {
        headers: { Authorization: `Bearer ${desktopSession.token}` },
      });
      if (data?.user) {
        desktopSession.user = data.user;
        await saveJsonFile(desktopSessionPath, desktopSession);
      }
    } catch (e) {
      console.error("Failed to refresh desktop subscription:", e);
    }
    return desktopSession?.user || null;
  }

  async function ensureDesktopSubscribed(req: any, res: any, next: any) {
    if (!desktopSession?.user?.id) {
      return res.status(401).json({ error: "Login to your FRESKO account first" });
    }
    await refreshDesktopSessionUser();
    if (!desktopSession.user.access_active) {
      return res.status(403).json({
        error: DESKTOP_ACCESS_DENIED_MESSAGE,
        blocked: true,
        user: desktopSession.user,
      });
    }
    next();
  }

  async function cloudRequest(route: string, init: RequestInit = {}) {
    try {
      const response = await fetch(`${CLOUD_API_BASE}${route}`, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          "X-Fresko-Desktop-Version": DESKTOP_CLIENT_VERSION,
          ...(init.headers || {}),
        },
      });
      const text = await response.text();
      const data = text ? JSON.parse(text) : {};
      if (!response.ok) {
        const error: Error & { status?: number } = new Error(data.error || `Cloud request failed: ${response.status}`);
        error.status = response.status;
        throw error;
      }
      return data;
    } catch (e: any) {
      if (typeof e?.status !== "number") e.status = 0;
      throw e;
    }
  }

  function createScopeClause(source: "cloud" | "desktop", ownerId: string) {
    return source === "desktop"
      ? { sql: `source = 'desktop' AND account_id = ?`, values: [ownerId] }
      : { sql: `source = 'cloud' AND user_id = ?`, values: [ownerId] };
  }

  async function listParserTasks(source: "cloud" | "desktop", ownerId: string) {
    const scope = createScopeClause(source, ownerId);
    const rows = await db.all(
      `SELECT * FROM parser_tasks WHERE ${scope.sql} ORDER BY datetime(created_at) DESC`,
      scope.values
    );
    return rows.map((row: ParserTaskRow) => normalizeTask(row));
  }

  async function getParserTask(taskId: string) {
    const row = await db.get(`SELECT * FROM parser_tasks WHERE id = ?`, [taskId]);
    return row ? normalizeTask(row as ParserTaskRow) : null;
  }

  async function saveParserTask(task: ParserTask) {
    await db.run(
      `UPDATE parser_tasks
        SET category = ?,
            service = ?,
            keyword = ?,
            engine = ?,
            country = ?,
            limit_count = ?,
            filters_json = ?,
            proxy_id = ?,
            status = ?,
            progress = ?,
            results_count = ?,
            logs_json = ?,
            error = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`,
      [
        task.category || null,
        task.service || null,
        task.keyword,
        task.engine,
        task.country,
        task.limit,
        JSON.stringify(task.filters),
        task.proxyId || null,
        task.status,
        task.progress,
        task.resultsCount,
        JSON.stringify(task.logs),
        task.error || null,
        task.id,
      ]
    );
  }

  async function listParserResults(taskIds?: string[]) {
    if (!taskIds?.length) {
      const rows = await db.all(`SELECT * FROM parser_results ORDER BY datetime(created_at) DESC`);
      return rows;
    }

    const placeholders = taskIds.map(() => "?").join(", ");
    return db.all(
      `SELECT * FROM parser_results WHERE task_id IN (${placeholders}) ORDER BY datetime(created_at) DESC`,
      taskIds
    );
  }

  async function addParserResult(task: ParserTask, item: ContactCandidate, sourceUrl: string) {
    const validation = await validateContact(item, { country: task.country, sourceUrl });
    if (validation.status === "invalid" || validation.score < MIN_CONTACT_SCORE) return false;

    const existing = await db.get(
      `SELECT id FROM parser_results
        WHERE task_id = ?
          AND (value = ? OR normalized_value = ? OR value = ?)`,
      [task.id, item.value, validation.normalizedValue, validation.normalizedValue]
    );
    if (existing) return false;

    await db.run(
      `INSERT INTO parser_results (
        id, task_id, type, value, normalized_value, validation_status, validation_score,
        validation_details_json, source, found_at
      )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        uuidv4(),
        task.id,
        validation.type,
        validation.value,
        validation.normalizedValue,
        validation.status,
        validation.score,
        JSON.stringify(validation.details),
        sourceUrl,
        new Date().toLocaleString("ru-RU"),
      ]
    );
    return true;
  }

  async function exportParserResults(resultsRows: any[], tasksById: Map<string, ParserTask>, taskId: string | undefined, filenamePrefix: string) {
    let csv = "ID,Type,Value,Normalized Value,Validation Status,Validation Score,Query,Source,Found At\n";
    for (const result of resultsRows) {
      const task = tasksById.get(result.task_id);
      const query = task ? String(task.keyword).replace(/"/g, '""') : "Unknown";
      csv += `"${result.id}","${result.type}","${result.value}","${result.normalized_value || result.value}","${result.validation_status || "unchecked"}","${result.validation_score || 0}","${query}","${result.source}","${result.found_at}"\n`;
    }

    return {
      contentType: "text/csv; charset=utf-8",
      disposition: `attachment; filename=${filenamePrefix}_${taskId || "all"}.csv`,
      body: "\uFEFF" + csv,
    };
  }

  async function applyPlan(userId: string, planId: string) {
    if (planId === "ADMIN" || planId === "forever") {
      await db.run(
        `UPDATE users SET plan = ?, plan_expires_at = NULL WHERE id = ?`,
        [planId, userId]
      );
      return;
    }

    if (planId === "FREE" || planId === "NONE") {
      await db.run(
        `UPDATE users SET plan = ?, plan_expires_at = NULL WHERE id = ?`,
        [planId, userId]
      );
      return;
    }

    const plan = PLAN_DEFINITIONS[planId];
    if (!plan || plan.days === null) {
      throw new Error("Invalid plan");
    }

    const current = await db.get(`SELECT plan_expires_at FROM users WHERE id = ?`, [userId]);
    const currentExpiry = current?.plan_expires_at ? new Date(current.plan_expires_at) : null;
    const baseDate =
      currentExpiry && currentExpiry.getTime() > Date.now()
        ? currentExpiry
        : new Date();
    const nextExpiry = plusDays(baseDate, plan.days);

    await db.run(
      `UPDATE users SET plan = ?, plan_expires_at = ? WHERE id = ?`,
      [planId, nextExpiry.toISOString(), userId]
    );
  }

  const parserQueue: ParserJob[] = [];
  const activeParserTasks = new Set<string>();
  const maxActiveParserTasks = clamp(Number(process.env.PARSER_MAX_ACTIVE_TASKS) || 2, 1, 8);

  function cryptoInvoiceIdFromUpdate(update: any): string {
    const candidates = [
      update?.payload?.invoice_id,
      update?.payload?.invoice?.invoice_id,
      update?.payload?.result?.invoice_id,
      update?.invoice?.invoice_id,
      update?.invoice_id,
    ];
    const value = candidates.find((item) => item !== undefined && item !== null);
    return value ? String(value) : "";
  }

  function getProductKind(productId: string) {
    if (TASK_PRODUCTS[productId]) return "tasks";
    if (PLAN_DEFINITIONS[productId]) return "rent";
    return "unknown";
  }

  function parseAllowedProducts(value: string | null | undefined) {
    if (!value) return [];
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean);
    } catch {}
    return String(value).split(",").map((item) => item.trim()).filter(Boolean);
  }

  async function getUserPurchaseStats(userId: string) {
    const row = await db.get(
      `SELECT COUNT(*) as purchases, COALESCE(SUM(amount), 0) as spend FROM transactions WHERE user_id = ? AND amount > 0`,
      [userId]
    );
    return {
      purchases: Number(row?.purchases || 0),
      spend: Number(row?.spend || 0),
    };
  }

  async function calculatePromoDiscount(userId: string, productId: string, code: string | undefined) {
    if (!code) return null;
    const normalizedCode = String(code).trim().toUpperCase();
    const product = TASK_PRODUCTS[productId] || PLAN_DEFINITIONS[productId];
    if (!product) throw new Error("Unknown product");

    const promo = await db.get(
      `SELECT * FROM promo_codes WHERE UPPER(code) = ? AND COALESCE(is_active, 1) = 1 AND (expires_at IS NULL OR expires_at > ?)`,
      [normalizedCode, new Date().toISOString()]
    );
    if (!promo) throw new Error("Промокод не найден или истек");
    if (Number(promo.max_usages || 0) > 0 && Number(promo.current_usages || 0) >= Number(promo.max_usages || 0)) {
      throw new Error("Промокод уже использован максимальное количество раз");
    }

    const kind = getProductKind(productId);
    const scope = String(promo.scope || "all");
    if (scope !== "all" && scope !== kind) {
      throw new Error(kind === "tasks" ? "Промокод действует только на подписки" : "Промокод действует только на задачи");
    }

    const allowed = parseAllowedProducts(promo.allowed_product_ids);
    if (allowed.length && !allowed.includes(productId)) {
      throw new Error("Промокод не действует на этот тариф");
    }

    const baseAmount = Number(product.amountUsd || 0);
    if (baseAmount < Number(promo.min_order_amount || 0)) {
      throw new Error(`Минимальная сумма заказа для промокода: $${Number(promo.min_order_amount).toFixed(2)}`);
    }

    const stats = await getUserPurchaseStats(userId);
    if (stats.spend < Number(promo.min_user_spend || 0)) {
      throw new Error(`Промокод доступен после покупок от $${Number(promo.min_user_spend).toFixed(2)}`);
    }
    if (stats.purchases < Number(promo.min_user_purchases || 0)) {
      throw new Error(`Промокод доступен после ${Number(promo.min_user_purchases)} оплаченных покупок`);
    }

    if (Number(promo.one_per_user || 0) === 1) {
      const used = await db.get(
        `SELECT id FROM promo_redemptions WHERE promo_id = ? AND user_id = ? AND status IN ('paid','free') LIMIT 1`,
        [promo.id, userId]
      );
      if (used) throw new Error("Вы уже использовали этот промокод");
    }

    const discountType = String(promo.discount_type || "percent");
    const discountValue = Number(promo.discount_value || promo.discount_percent || 0);
    let discountAmount = discountType === "fixed"
      ? discountValue
      : baseAmount * (discountValue / 100);
    if (promo.max_discount_amount !== null && promo.max_discount_amount !== undefined) {
      discountAmount = Math.min(discountAmount, Number(promo.max_discount_amount || 0));
    }
    discountAmount = Math.max(0, Math.min(baseAmount, Math.round(discountAmount * 100) / 100));
    const finalAmount = Math.max(0, Math.round((baseAmount - discountAmount) * 100) / 100);

    return {
      promo,
      code: normalizedCode,
      baseAmount,
      discountAmount,
      finalAmount,
      label: discountType === "fixed" ? `-$${discountValue}` : `-${discountValue}%`,
    };
  }

  async function recordPromoRedemption(promoContext: any, userId: string, productId: string, invoiceId: string, status: "pending" | "paid" | "free") {
    if (!promoContext?.promo) return;
    await db.run(
      `INSERT INTO promo_redemptions (id, promo_id, code, user_id, product_id, invoice_id, discount_amount, final_amount, status, paid_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? IN ('paid','free') THEN CURRENT_TIMESTAMP ELSE NULL END)`,
      [
        uuidv4(),
        promoContext.promo.id,
        promoContext.code,
        userId,
        productId,
        invoiceId || null,
        promoContext.discountAmount,
        promoContext.finalAmount,
        status,
        status,
      ]
    );
    if (status === "paid" || status === "free") {
      await db.run(`UPDATE promo_codes SET current_usages = current_usages + 1 WHERE id = ?`, [promoContext.promo.id]);
    }
  }

  async function finalizePromoRedemption(promoId: string, userId: string, productId: string, invoiceId: string) {
    if (!promoId) return;
    const redemption = await db.get(
      `SELECT id, status FROM promo_redemptions WHERE promo_id = ? AND user_id = ? AND product_id = ? AND invoice_id = ? LIMIT 1`,
      [promoId, userId, productId, invoiceId]
    );
    if (redemption?.status === "paid" || redemption?.status === "free") return;
    if (redemption) {
      await db.run(`UPDATE promo_redemptions SET status = 'paid', paid_at = CURRENT_TIMESTAMP WHERE id = ?`, [redemption.id]);
      await db.run(`UPDATE promo_codes SET current_usages = current_usages + 1 WHERE id = ?`, [promoId]);
    }
  }

  async function applyProductPurchase(userId: string, productId: string, source = "manual", invoiceId = "", paidAmount?: number) {
    if (invoiceId) {
      const existing = await db.get(`SELECT id FROM transactions WHERE description LIKE ?`, [`%invoice:${invoiceId}%`]);
      if (existing) return { type: "duplicate", label: "уже начислено" };
    }

    const taskProduct = TASK_PRODUCTS[productId];
    if (taskProduct) {
      let bonusCredits = 0;
      if (invoiceId) {
        const reminder = await db.get(`SELECT bonus_credits FROM crypto_invoice_reminders WHERE invoice_id = ?`, [invoiceId]);
        bonusCredits = Number(reminder?.bonus_credits || 0);
      }
      await db.run(
        `UPDATE users SET task_credits = COALESCE(task_credits, 0) + ? WHERE id = ?`,
        [taskProduct.credits + bonusCredits, userId]
      );
      await db.run(
        `INSERT INTO transactions (id, user_id, amount, type, description) VALUES (?, ?, ?, ?, ?)`,
        [uuidv4(), userId, paidAmount ?? taskProduct.amountUsd, "task_credits", `Покупка: ${taskProduct.label}${bonusCredits ? ` + бонус ${bonusCredits} задача` : ""} [${source}${invoiceId ? ` invoice:${invoiceId}` : ""}]`]
      );
      if (invoiceId) {
        await db.run(`UPDATE crypto_invoice_reminders SET status = 'paid', paid_at = CURRENT_TIMESTAMP WHERE invoice_id = ?`, [invoiceId]);
      }
      return { type: "task", label: `${taskProduct.label}${bonusCredits ? ` + бонус ${bonusCredits} задача` : ""}` };
    }

    if (PLAN_DEFINITIONS[productId]) {
      await applyPlan(userId, productId);
      const plan = PLAN_DEFINITIONS[productId];
      await db.run(
        `INSERT INTO transactions (id, user_id, amount, type, description) VALUES (?, ?, ?, ?, ?)`,
        [uuidv4(), userId, paidAmount ?? plan.amountUsd, "rent", `Аренда доступа: ${plan.label} [${source}${invoiceId ? ` invoice:${invoiceId}` : ""}]`]
      );
      if (invoiceId) {
        await db.run(`UPDATE crypto_invoice_reminders SET status = 'paid', paid_at = CURRENT_TIMESTAMP WHERE invoice_id = ?`, [invoiceId]);
      }
      return { type: "rent", label: plan.label };
    }

    throw new Error("Unknown product");
  }

  async function createCryptoInvoice(userId: string, productId: string, promoContext?: any) {
    const product = TASK_PRODUCTS[productId] || PLAN_DEFINITIONS[productId];
    if (!product) throw new Error("Unknown product");
    if (!CRYPTO_BOT_TOKEN) throw new Error("CryptoBot token is not configured");
    const amount = promoContext ? promoContext.finalAmount : Number(product.amountUsd);
    if (amount <= 0) throw new Error("Zero amount invoices are not supported");
    const payloadParts = [userId, productId];
    if (promoContext?.promo?.id) payloadParts.push(promoContext.promo.id, String(amount));

    const response = await fetch("https://pay.crypt.bot/api/createInvoice", {
      method: "POST",
      headers: {
        "Crypto-Pay-API-Token": CRYPTO_BOT_TOKEN,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        asset: product.asset,
        amount: String(amount),
        description: `FRESKO Parser: ${product.label}${promoContext ? ` (${promoContext.code} ${promoContext.label})` : ""}`,
        payload: payloadParts.join(":"),
      }),
    });
    const data = await response.json();
    if (!data.ok) throw new Error(data.description || "CryptoBot invoice error");
    if (promoContext?.promo?.id) {
      await recordPromoRedemption(promoContext, userId, productId, String(data.result.invoice_id), "pending");
    }
    return {
      url: data.result.bot_invoice_url || data.result.web_app_invoice_url || data.result.pay_url,
      invoiceId: data.result.invoice_id,
      amount,
      discountAmount: promoContext?.discountAmount || 0,
    };
  }

  function extractCryptoPayload(update: any): string {
    const candidates = [
      update?.payload?.payload,
      update?.payload?.invoice?.payload,
      update?.payload?.result?.payload,
      update?.payload,
      update?.invoice?.payload,
    ];
    return candidates.find((item) => typeof item === "string" && item.includes(":")) || "";
  }

  async function syncCryptoBotInvoices(reason = "timer") {
    if (!CRYPTO_BOT_TOKEN) return { processed: 0, paid: 0 };
    const response = await fetch("https://pay.crypt.bot/api/getInvoices?count=100", {
      headers: { "Crypto-Pay-API-Token": CRYPTO_BOT_TOKEN },
    });
    const data = await response.json();
    if (!data.ok) throw new Error(data.description || "CryptoBot getInvoices error");

    let processed = 0;
    let paid = 0;
    for (const invoice of data.result?.items || []) {
      if (invoice.status !== "paid") continue;
      paid += 1;
      const invoiceId = String(invoice.invoice_id || "");
      const payload = String(invoice.payload || "");
      if (!invoiceId || !payload.includes(":")) continue;
      const existing = await db.get(`SELECT id FROM transactions WHERE description LIKE ?`, [`%invoice:${invoiceId}%`]);
      if (existing) continue;
      const [userId, productId, promoId, paidAmountRaw] = payload.split(":");
      if (!userId || !productId) continue;
      const paidAmount = paidAmountRaw ? Number(paidAmountRaw) : undefined;
      const result = await applyProductPurchase(userId, productId, `cryptobot:${reason}`, invoiceId, paidAmount);
      if (promoId) await finalizePromoRedemption(promoId, userId, productId, invoiceId);
      processed += result.type === "duplicate" ? 0 : 1;
      const paidUser = await db.get(`SELECT telegram_id FROM users WHERE id = ?`, [userId]);
      if (paidUser?.telegram_id && bot && result.type !== "duplicate") {
        await bot.telegram.sendMessage(Number(paidUser.telegram_id), `Оплата получена. Начислено: ${result.label}`).catch(() => {});
      }
    }
    if (processed > 0) console.log(`CryptoBot sync processed ${processed} paid invoices (${reason})`);
    return { processed, paid };
  }

  async function remindActiveCryptoBotInvoices(reason = "timer") {
    if (!CRYPTO_BOT_TOKEN || !bot) return { reminded: 0, active: 0 };
    const response = await fetch("https://pay.crypt.bot/api/getInvoices?count=100", {
      headers: { "Crypto-Pay-API-Token": CRYPTO_BOT_TOKEN },
    });
    const data = await response.json();
    if (!data.ok) throw new Error(data.description || "CryptoBot getInvoices error");

    let reminded = 0;
    let active = 0;
    const now = Date.now();
    for (const invoice of data.result?.items || []) {
      if (invoice.status !== "active") continue;
      active += 1;
      const createdAt = Date.parse(invoice.created_at || "");
      if (!createdAt || now - createdAt < 15 * 60 * 1000) continue;
      const invoiceId = String(invoice.invoice_id || "");
      const payload = String(invoice.payload || "");
      const payUrl = invoice.bot_invoice_url || invoice.web_app_invoice_url || invoice.pay_url;
      if (!invoiceId || !payload.includes(":") || !payUrl) continue;
      const existing = await db.get(`SELECT invoice_id FROM crypto_invoice_reminders WHERE invoice_id = ?`, [invoiceId]);
      if (existing) continue;
      const [userId, productId] = payload.split(":");
      const user = await db.get(`SELECT telegram_id FROM users WHERE id = ?`, [userId]);
      if (!user?.telegram_id) continue;
      await db.run(
        `INSERT INTO crypto_invoice_reminders (invoice_id, user_id, product_id, bonus_credits) VALUES (?, ?, ?, ?)`,
        [invoiceId, userId, productId, 1]
      );
      await bot.telegram.sendMessage(
        Number(user.telegram_id),
        [
          "<b>Счет еще активен</b>",
          "",
          "Если оплатите его сейчас, начислю <b>+1 бонусную задачу</b> сверху.",
          "Бонус действует для этого счета.",
        ].join("\n"),
        {
          parse_mode: "HTML",
          reply_markup: { inline_keyboard: [[{ text: "Оплатить счет", url: payUrl }]] },
        }
      ).catch(() => {});
      reminded += 1;
    }
    if (reminded > 0) console.log(`CryptoBot reminders sent ${reminded} (${reason})`);
    return { reminded, active };
  }

  if (CRYPTO_BOT_TOKEN && !IS_DESKTOP_APP) {
    setTimeout(() => syncCryptoBotInvoices("startup").catch((e) => console.error("CryptoBot startup sync failed:", e)), 5000);
    setTimeout(() => remindActiveCryptoBotInvoices("startup").catch((e) => console.error("CryptoBot startup reminders failed:", e)), 20000);
    setInterval(() => syncCryptoBotInvoices("timer").catch((e) => console.error("CryptoBot timer sync failed:", e)), 120000);
    setInterval(() => remindActiveCryptoBotInvoices("timer").catch((e) => console.error("CryptoBot timer reminders failed:", e)), 300000);
  }

  function enqueueParserTask(job: ParserJob) {
    if (activeParserTasks.has(job.taskId) || parserQueue.some((item) => item.taskId === job.taskId)) {
      return;
    }
    parserQueue.push(job);
    processParserQueue();
  }

  function processParserQueue() {
    while (activeParserTasks.size < maxActiveParserTasks && parserQueue.length > 0) {
      const job = parserQueue.shift();
      if (!job) return;

      activeParserTasks.add(job.taskId);
      runParser(job.taskId, job.keyword, job.engine, job.proxyId, job.limit, job.filters, job.country)
        .catch((error) => console.error("Parser task failed:", error))
        .finally(() => {
          activeParserTasks.delete(job.taskId);
          processParserQueue();
        });
    }
  }

  // API Routes
  app.get("/api/health", (req, res) => res.json({ status: "ok" }));

  app.get("/api/desktop/status", ensureDesktop, ensureDesktopSubscribed, async (req, res) => {
    const accountId = desktopSession?.user?.id;
    const desktopTasks: ParserTask[] = accountId ? await listParserTasks("desktop", accountId) : [];
    res.json({
      mode: "desktop",
      tasks: desktopTasks.length,
      results: desktopTasks.reduce((sum: number, task: ParserTask) => sum + (task.resultsCount || 0), 0),
      account: desktopSession?.user || null,
      proxies: desktopProxies.length,
      running: desktopTasks.filter((task: ParserTask) => RUNTIME_TASK_STATUSES.has(String(task.status).toLowerCase())).length,
    });
  });

  app.get("/api/desktop/tasks", ensureDesktop, ensureDesktopSubscribed, async (req, res) => {
    res.json(await listParserTasks("desktop", desktopSession.user.id));
  });

  app.post("/api/desktop/tasks", ensureDesktop, ensureDesktopSubscribed, async (req, res) => {
    const {
      keyword,
      engine = "google",
      country = "ru",
      limit = 40,
      filters = ["email", "phone"],
      proxyId,
    } = req.body || {};

    if (!keyword || typeof keyword !== "string") {
      return res.status(400).json({ error: "Query is required" });
    }

    const taskId = uuidv4();
    const safeLimit = Math.max(1, Math.min(Number(limit) || 40, 500));
    const safeFilters = Array.isArray(filters) && filters.length ? filters : ["email", "phone"];
    const hasProxyId = Object.prototype.hasOwnProperty.call(req.body || {}, "proxyId");
    const taskProxyId = hasProxyId ? (proxyId ? String(proxyId) : null) : desktopProxies.find((item) => item.active)?.id || null;
    const newTask: ParserTask = {
      id: taskId,
      source: "desktop",
      userId: null,
      accountId: desktopSession.user.id,
      category: null,
      service: null,
      keyword,
      link: keyword,
      engine,
      country,
      status: "queued",
      progress: 0,
      resultsCount: 0,
      limit: safeLimit,
      filters: safeFilters,
      logs: ["Задача поставлена в локальную очередь"],
      proxyId: taskProxyId,
      error: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await db.run(
      `INSERT INTO parser_tasks (
        id, source, user_id, account_id, category, service, keyword, engine, country,
        limit_count, filters_json, proxy_id, status, progress, results_count, logs_json, error,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        newTask.id,
        newTask.source,
        null,
        newTask.accountId,
        null,
        null,
        newTask.keyword,
        newTask.engine,
        newTask.country,
        newTask.limit,
        JSON.stringify(newTask.filters),
        newTask.proxyId,
        newTask.status,
        newTask.progress,
        newTask.resultsCount,
        JSON.stringify(newTask.logs),
        null,
        newTask.createdAt,
        newTask.updatedAt,
      ]
    );
    enqueueParserTask({
      taskId,
      keyword,
      engine,
      proxyId: newTask.proxyId || undefined,
      limit: safeLimit,
      filters: safeFilters,
      country,
    });

    res.json({ success: true, taskId });
  });

  app.get("/api/desktop/results", ensureDesktop, ensureDesktopSubscribed, async (req, res) => {
    const { taskId } = req.query;
    const desktopTasks = await listParserTasks("desktop", desktopSession.user.id);
    const allowedTaskIds = desktopTasks.map((task: ParserTask) => task.id);
    const scopedTaskIds = typeof taskId === "string" ? allowedTaskIds.filter((item: string) => item === taskId) : allowedTaskIds;
    if (!scopedTaskIds.length) return res.json([]);
    const rows = await listParserResults(scopedTaskIds);
    res.json(
      rows.map((row: any) => ({
        id: row.id,
        taskId: row.task_id,
        type: row.type,
        value: row.value,
        normalizedValue: row.normalized_value || row.value,
        validationStatus: row.validation_status || "unchecked",
        validationScore: Number(row.validation_score) || 0,
        validationDetails: parseJson(row.validation_details_json, {}),
        source: row.source,
        foundAt: row.found_at,
      }))
    );
  });

  app.get("/api/desktop/results/export", ensureDesktop, ensureDesktopSubscribed, async (req, res) => {
    const { taskId } = req.query;
    const desktopTasks = await listParserTasks("desktop", desktopSession.user.id);
    const allowedTaskIds = desktopTasks.map((task: ParserTask) => task.id);
    const scopedTaskIds = typeof taskId === "string" ? allowedTaskIds.filter((item: string) => item === taskId) : allowedTaskIds;
    const rows = scopedTaskIds.length ? await listParserResults(scopedTaskIds) : [];
    const exportPayload = await exportParserResults(
      rows,
      new Map(desktopTasks.map((task: ParserTask) => [task.id, task])),
      typeof taskId === "string" ? taskId : undefined,
      "fresko_results"
    );
    res.setHeader("Content-Type", exportPayload.contentType);
    res.setHeader("Content-Disposition", exportPayload.disposition);
    res.send(exportPayload.body);
  });

  app.delete("/api/desktop/results", ensureDesktop, ensureDesktopSubscribed, async (req, res) => {
    const { taskId } = req.query;
    const desktopTasks = await listParserTasks("desktop", desktopSession.user.id);
    const allowedTaskIds = desktopTasks.map((task: ParserTask) => task.id);
    const scopedTaskIds = typeof taskId === "string" ? allowedTaskIds.filter((item: string) => item === taskId) : allowedTaskIds;
    if (!scopedTaskIds.length) return res.json({ success: true, deleted: 0 });
    const placeholders = scopedTaskIds.map(() => "?").join(",");
    const result = await db.run(`DELETE FROM parser_results WHERE task_id IN (${placeholders})`, scopedTaskIds);
    await db.run(`UPDATE parser_tasks SET results_count = 0, updated_at = CURRENT_TIMESTAMP WHERE id IN (${placeholders})`, scopedTaskIds);
    res.json({ success: true, deleted: result?.changes || 0 });
  });

  app.delete("/api/desktop/results/:id", ensureDesktop, ensureDesktopSubscribed, async (req, res) => {
    const row = await db.get(
      `SELECT parser_results.id, parser_results.task_id
       FROM parser_results
       JOIN parser_tasks ON parser_tasks.id = parser_results.task_id
       WHERE parser_results.id = ? AND parser_tasks.source = 'desktop' AND parser_tasks.account_id = ?`,
      [req.params.id, desktopSession.user.id]
    );
    if (!row) return res.status(404).json({ error: "Result not found" });
    await db.run(`DELETE FROM parser_results WHERE id = ?`, [req.params.id]);
    await db.run(
      `UPDATE parser_tasks
       SET results_count = CASE WHEN results_count > 0 THEN results_count - 1 ELSE 0 END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [row.task_id]
    );
    res.json({ success: true });
  });

  app.delete("/api/desktop/tasks/:id", ensureDesktop, ensureDesktopSubscribed, async (req, res) => {
    const task = await getParserTask(req.params.id);
    if (!task || task.source !== "desktop" || task.accountId !== desktopSession.user.id) {
      return res.status(404).json({ error: "Task not found" });
    }
    if (RUNTIME_TASK_STATUSES.has(String(task.status).toLowerCase())) {
      return res.status(409).json({ error: "Task is running" });
    }
    await db.run(`DELETE FROM parser_results WHERE task_id = ?`, [task.id]);
    await db.run(`DELETE FROM parser_tasks WHERE id = ?`, [task.id]);
    res.json({ success: true });
  });

  app.get("/api/desktop/account", ensureDesktop, async (req, res) => {
    if (!desktopSession?.token) {
      return res.json({ user: null, cloudBase: CLOUD_API_BASE });
    }

    try {
      const data = await cloudRequest("/api/auth/token-me", {
        headers: { Authorization: `Bearer ${desktopSession.token}` },
      });
      desktopSession.user = data.user;
      await saveJsonFile(desktopSessionPath, desktopSession);
      if (!data.user?.access_active) {
        return res.json({
          user: data.user,
          cloudBase: CLOUD_API_BASE,
          blocked: true,
          error: DESKTOP_ACCESS_DENIED_MESSAGE,
        });
      }
      res.json({ user: data.user, cloudBase: CLOUD_API_BASE });
    } catch (e: any) {
      const invalidSession = e?.status === 401 || e?.status === 404;
      if (invalidSession) {
        desktopSession = null;
        await saveJsonFile(desktopSessionPath, null);
        return res.json({ user: null, cloudBase: CLOUD_API_BASE });
      }

      return res.json({
        user: desktopSession.user || null,
        cloudBase: CLOUD_API_BASE,
        stale: true,
        warning: "Cloud account check failed; keeping local session",
      });
    }
  });

  app.post("/api/desktop/account/login", ensureDesktop, async (req, res) => {
    try {
      const data = await cloudRequest("/api/auth/token-login", {
        method: "POST",
        body: JSON.stringify(req.body || {}),
      });
      if (!data.user?.access_active) {
        return res.status(403).json({
          error: DESKTOP_ACCESS_DENIED_MESSAGE,
          blocked: true,
          user: data.user,
          cloudBase: CLOUD_API_BASE,
        });
      }
      desktopSession = {
        token: data.token,
        user: data.user,
        cloudBase: CLOUD_API_BASE,
        savedAt: new Date().toISOString(),
      };
      await saveJsonFile(desktopSessionPath, desktopSession);
      res.json({ success: true, user: data.user });
    } catch (e: any) {
      res.status(400).json({ error: e.message || "Cloud login failed" });
    }
  });

  app.post("/api/desktop/account/register", ensureDesktop, async (req, res) => {
    try {
      const data = await cloudRequest("/api/auth/token-register", {
        method: "POST",
        body: JSON.stringify(req.body || {}),
      });
      if (!data.user?.access_active) {
        return res.status(403).json({
          error: DESKTOP_ACCESS_DENIED_MESSAGE,
          blocked: true,
          user: data.user,
          cloudBase: CLOUD_API_BASE,
        });
      }
      desktopSession = {
        token: data.token,
        user: data.user,
        cloudBase: CLOUD_API_BASE,
        savedAt: new Date().toISOString(),
      };
      await saveJsonFile(desktopSessionPath, desktopSession);
      res.json({ success: true, user: data.user });
    } catch (e: any) {
      res.status(400).json({ error: e.message || "Cloud registration failed" });
    }
  });

  app.post("/api/desktop/account/logout", ensureDesktop, async (req, res) => {
    desktopSession = null;
    await saveJsonFile(desktopSessionPath, null);
    res.json({ success: true });
  });

  app.get("/api/desktop/settings", ensureDesktop, ensureDesktopSubscribed, (req, res) => {
    res.json(desktopSettings);
  });

  app.post("/api/desktop/settings", ensureDesktop, ensureDesktopSubscribed, async (req, res) => {
    const nextSettings: DesktopSettings = {
      threads: clamp(Number(req.body?.threads) || desktopSettings.threads, 1, 12),
      timeoutSeconds: clamp(Number(req.body?.timeoutSeconds) || desktopSettings.timeoutSeconds, 5, 120),
      vlessAdapterUrl: String(req.body?.vlessAdapterUrl || "").trim(),
    };
    desktopSettings = nextSettings;
    await saveJsonFile(desktopSettingsPath, desktopSettings);
    res.json({ success: true, settings: desktopSettings });
  });

  app.get("/api/desktop/proxies", ensureDesktop, ensureDesktopSubscribed, (req, res) => {
    res.json(desktopProxies);
  });

  app.post("/api/desktop/proxies", ensureDesktop, ensureDesktopSubscribed, async (req, res) => {
    const { name, url } = req.body || {};
    if (!url || typeof url !== "string") {
      return res.status(400).json({ error: "Proxy URL is required" });
    }

    const parsed = parseVless(url);
    const isVless = url.startsWith("vless://");
    const proxy = {
      id: uuidv4(),
      userId: "desktop",
      name: name || (isVless ? "VLESS профиль" : "Proxy профиль"),
      url,
      type: isVless ? "VLESS" : url.startsWith("socks") ? "SOCKS" : "HTTP",
      status: parsed || !isVless ? "saved" : "invalid",
      active: desktopProxies.length === 0,
      details: parsed,
      createdAt: new Date().toISOString(),
    };

    if (proxy.active) desktopProxies.forEach((item) => { item.active = false; });
    desktopProxies.push(proxy);
    proxies.push(proxy);
    await saveJsonFile(desktopProxiesPath, desktopProxies);
    res.json(proxy);
  });

  app.post("/api/desktop/proxies/clear", ensureDesktop, ensureDesktopSubscribed, async (req, res) => {
    desktopProxies.forEach((item) => { item.active = false; });
    proxies.forEach((item) => {
      if (item.userId === "desktop") item.active = false;
    });
    await saveJsonFile(desktopProxiesPath, desktopProxies);
    res.json({ success: true });
  });

  app.post("/api/desktop/proxies/:id/select", ensureDesktop, ensureDesktopSubscribed, async (req, res) => {
    const proxy = desktopProxies.find((item) => item.id === req.params.id);
    if (!proxy) return res.status(404).json({ error: "Proxy not found" });

    desktopProxies.forEach((item) => { item.active = item.id === proxy.id; });
    await saveJsonFile(desktopProxiesPath, desktopProxies);
    res.json({ success: true, proxy });
  });

  app.post("/api/desktop/proxies/:id/test", ensureDesktop, ensureDesktopSubscribed, async (req, res) => {
    const proxy = desktopProxies.find((item) => item.id === req.params.id);
    if (!proxy) return res.status(404).json({ error: "Proxy not found" });

    if (proxy.type === "VLESS") {
      proxy.status = desktopSettings.vlessAdapterUrl ? "ready" : "needs-adapter";
    } else {
      proxy.status = "ready";
    }
    proxy.lastCheck = new Date().toISOString();
    await saveJsonFile(desktopProxiesPath, desktopProxies);
    res.json({ success: true, proxy });
  });

  app.delete("/api/desktop/proxies/:id", ensureDesktop, ensureDesktopSubscribed, async (req, res) => {
    desktopProxies = desktopProxies.filter((item) => item.id !== req.params.id);
    for (let index = proxies.length - 1; index >= 0; index -= 1) {
      if (proxies[index].id === req.params.id) proxies.splice(index, 1);
    }
    if (desktopProxies.length && !desktopProxies.some((item) => item.active)) {
      desktopProxies[0].active = true;
    }
    await saveJsonFile(desktopProxiesPath, desktopProxies);
    res.json({ success: true });
  });
  
  // -- AUTH ROUTES --
  app.post("/api/auth/register", async (req, res) => {
    try {
      const { email, username, password } = req.body;
      if (!username || !password) return res.status(400).json({ error: "Missing fields" });

      const existingParams = email ? [username, email] : [username];
      const existingQuery = email ? `username = ? OR email = ?` : `username = ?`;
      const existing = await db.get(`SELECT id FROM users WHERE ${existingQuery}`, existingParams);
      if (existing) return res.status(400).json({ error: "User already exists" });

      const id = uuidv4();
      const hash = await bcrypt.hash(password, 10);
      
      await db.run(
        `INSERT INTO users (id, email, username, password) VALUES (?, ?, ?, ?)`,
        [id, email || null, username, hash]
      );

      await logAuth(id, req);

      const token = jwt.sign({ id, username }, JWT_SECRET, { expiresIn: '7d' });
      res.cookie("token", token, { httpOnly: true, maxAge: 7 * 24 * 60 * 60 * 1000 });
      const user = await db.get(`SELECT id, username, email, telegram_id, plan, plan_expires_at, balance, task_credits FROM users WHERE id = ?`, [id]);
      res.json({ success: true, user: publicUser(user as UserRow) });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/auth/login", async (req, res) => {
    try {
      const { login, password } = req.body;
      if (!login || !password) return res.status(400).json({ error: "Missing fields" });

      const user = await db.get(`SELECT * FROM users WHERE username = ? OR email = ?`, [login, login]);
      if (!user) return res.status(400).json({ error: "Invalid credentials" });

      const match = await bcrypt.compare(password, user.password);
      if (!match) return res.status(400).json({ error: "Invalid credentials" });

      await logAuth(user.id, req);
      const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: '7d' });
      res.cookie("token", token, { httpOnly: true, maxAge: 7 * 24 * 60 * 60 * 1000 });
      res.json({ success: true, user: publicUser(user as UserRow) });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/auth/token-register", async (req, res) => {
    try {
      const { email, username, password } = req.body;
      if (!username || !password) return res.status(400).json({ error: "Missing fields" });

      const existingParams = email ? [username, email] : [username];
      const existingQuery = email ? `username = ? OR email = ?` : `username = ?`;
      const existing = await db.get(`SELECT id FROM users WHERE ${existingQuery}`, existingParams);
      if (existing) return res.status(400).json({ error: "User already exists" });

      const id = uuidv4();
      const hash = await bcrypt.hash(password, 10);
      await db.run(
        `INSERT INTO users (id, email, username, password) VALUES (?, ?, ?, ?)`,
        [id, email || null, username, hash]
      );

      const user = await db.get(`SELECT id, username, email, telegram_id, plan, plan_expires_at, balance, task_credits FROM users WHERE id = ?`, [id]);
      const token = createUserToken(user);
      res.json({ success: true, token, user: publicUser(user) });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/auth/token-login", async (req, res) => {
    try {
      const { login, password } = req.body;
      if (!login || !password) return res.status(400).json({ error: "Missing fields" });

      const user = await db.get(`SELECT * FROM users WHERE username = ? OR email = ?`, [login, login]);
      if (!user || !user.password) return res.status(400).json({ error: "Invalid credentials" });

      const match = await bcrypt.compare(password, user.password);
      if (!match) return res.status(400).json({ error: "Invalid credentials" });

      const token = createUserToken(user);
      res.json({ success: true, token, user: publicUser(user) });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get("/api/auth/token-me", async (req, res) => {
    try {
      const header = req.headers.authorization || "";
      const token = header.startsWith("Bearer ") ? header.slice(7) : "";
      if (!token) return res.status(401).json({ error: "Unauthorized" });

      const decoded: any = jwt.verify(token, JWT_SECRET);
      const user = await db.get(`SELECT id, username, email, telegram_id, plan, plan_expires_at, balance, task_credits FROM users WHERE id = ?`, [decoded.id]);
      if (!user) return res.status(404).json({ error: "User not found" });
      if (!IS_DESKTOP_APP && !isDesktopClientVersionAllowed(req.headers["x-fresko-desktop-version"])) {
        return res.json({
          user: desktopUpdateUser(user as UserRow),
          updateRequired: true,
          downloadUrl: "https://fresko.top/api/download/desktop",
          message: "Установите новую версию FRESKO Parser на сайте fresko.top",
        });
      }

      res.json({ user: publicUser(user) });
    } catch {
      res.status(401).json({ error: "Invalid token" });
    }
  });

  app.post("/api/auth/logout", (req, res) => {
    res.clearCookie("token");
    res.json({ success: true });
  });

  app.get("/api/auth/me", requireAuth, async (req: any, res) => {
    const user = await db.get(`SELECT id, username, email, telegram_id, plan, plan_expires_at, balance, task_credits FROM users WHERE id = ?`, [req.user.id]);
    if (!user) return res.status(404).json({ error: "User not found" });
    res.json({ user: publicUser(user as UserRow) });
  });

  app.post("/api/auth/telegram/callback", async (req, res) => {
    try {
      const { id, first_name, last_name, username, photo_url, auth_date, hash } = req.body;
      
      if (!TELEGRAM_BOT_TOKEN) return res.status(500).json({ error: "Bot token not configured" });

      // Verify Telegram hash
      const dataCheckArr = [];
      for (const key in req.body) {
        if (key !== 'hash') dataCheckArr.push(`${key}=${req.body[key]}`);
      }
      dataCheckArr.sort();
      const dataCheckString = dataCheckArr.join('\n');
      const secretKey = crypto.createHash('sha256').update(TELEGRAM_BOT_TOKEN).digest();
      const hmac = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

      if (hmac !== hash) {
        return res.status(401).json({ error: "Invalid hash" });
      }

      // Check auth_date (max 24h old)
      if (Date.now() / 1000 - Number(auth_date) > 86400) {
        return res.status(401).json({ error: "Data is outdated" });
      }

      const telegramId = id.toString();
      let user = await db.get(`SELECT * FROM users WHERE telegram_id = ?`, [telegramId]);
      
      if (!user) {
        const newId = uuidv4();
        const finalUsername = username || first_name || `user_${telegramId}`;
        await db.run(
          `INSERT INTO users (id, username, telegram_id, plan) VALUES (?, ?, ?, ?)`,
          [newId, finalUsername, telegramId, 'NONE']
        );
        user = { id: newId, username: finalUsername, plan: 'NONE' };
      }

      const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: '7d' });
      res.cookie("token", token, { httpOnly: true, maxAge: 7 * 24 * 60 * 60 * 1000 });
      const freshUser = await db.get(`SELECT id, username, email, telegram_id, plan, plan_expires_at, balance, task_credits FROM users WHERE id = ?`, [user.id]);
      res.json({ success: true, user: publicUser(freshUser as UserRow) });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Proxy for requireAuth in Bot context
  async function requireAuthBot(ctx: any, next: any) {
    const telegramId = ctx.from.id.toString();
    const user = await db.get(`SELECT * FROM users WHERE telegram_id = ?`, [telegramId]);
    if (!user) return ctx.reply("вќЊ Р’С‹ РЅРµ Р°РІС‚РѕСЂРёР·РѕРІР°РЅС‹. РЎРЅР°С‡Р°Р»Р° РІРѕР№РґРёС‚Рµ РЅР° СЃР°Р№С‚Рµ.");
    ctx.user = user;
    return next();
  }

  // BILLING ROUTES
  app.post("/api/billing/invoice", requireAuth, async (req: any, res) => {
    try {
      const productId = String(req.body?.productId || req.body?.planId || "");
      const promoCode = req.body?.promoCode ? String(req.body.promoCode) : "";
      const product = TASK_PRODUCTS[productId] || PLAN_DEFINITIONS[productId];
      if (!product) return res.status(400).json({ error: "Invalid product" });
      const promoContext = promoCode ? await calculatePromoDiscount(req.user.id, productId, promoCode) : null;

      if (promoContext && promoContext.finalAmount <= 0) {
        const result = await applyProductPurchase(req.user.id, productId, `promo:${promoContext.code}`, "", 0);
        await recordPromoRedemption(promoContext, req.user.id, productId, "", "free");
        return res.json({
          mode: "promo_free",
          success: true,
          applied: result.label,
          original_amount: promoContext.baseAmount,
          discount_amount: promoContext.discountAmount,
          final_amount: 0,
        });
      }

      if (!CRYPTO_BOT_TOKEN) {
        return res.json({
          mode: "manual",
          invoice_url: `https://t.me/Fresko_CT?text=Хочу+оплатить+${encodeURIComponent(product.label)}`,
          error: "CryptoBot is not configured on the server yet",
        });
      }

      const invoice = await createCryptoInvoice(req.user.id, productId, promoContext);
      res.json({
        mode: "cryptobot",
        invoice_url: invoice.url,
        invoice_id: invoice.invoiceId,
        original_amount: Number(product.amountUsd),
        discount_amount: invoice.discountAmount,
        final_amount: invoice.amount,
        promo: promoContext ? { code: promoContext.code, label: promoContext.label } : null,
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/billing/webhook", async (req, res) => {
    try {
      const signature = req.headers["crypto-pay-api-signature"];
      if (!signature || !CRYPTO_BOT_TOKEN) {
        return res.status(400).send("No signature or token");
      }

      // Verify signature
      const secret = crypto.createHash('sha256').update(CRYPTO_BOT_TOKEN).digest();
      const checkString = JSON.stringify(req.body);
      const hmac = crypto.createHmac('sha256', secret).update(checkString).digest('hex');

      if (hmac !== signature) {
        return res.status(401).send("Invalid signature");
      }

      const update = req.body;
      if (update.update_type === "invoice_paid") {
        const payload = extractCryptoPayload(update);
        const invoiceId = cryptoInvoiceIdFromUpdate(update);
        if (payload) {
          const [userId, productId, promoId, paidAmountRaw] = payload.split(":");
          if (userId && productId) {
            const paidAmount = paidAmountRaw ? Number(paidAmountRaw) : undefined;
            const result = await applyProductPurchase(userId, productId, "cryptobot:webhook", invoiceId, paidAmount);
            if (promoId) await finalizePromoRedemption(promoId, userId, productId, invoiceId);
            const paidUser = await db.get(`SELECT telegram_id FROM users WHERE id = ?`, [userId]);
            if (paidUser?.telegram_id && bot && result.type !== "duplicate") {
              await bot.telegram.sendMessage(
                Number(paidUser.telegram_id),
                `Оплата получена. Начислено: ${result.label}`
              ).catch(() => {});
            }
            console.log(`Processed payment for user ${userId}: ${productId}`);
          }
        }
      }
      
      res.sendStatus(200);
    } catch(e) {
      console.error("Webhook error:", e);
      res.sendStatus(500);
    }
  });

  // ADMIN ROUTES
  // TASK ROUTES
  app.get("/api/tasks", requireAuth, async (req: any, res) => {
    res.json(await listParserTasks("cloud", req.user.id));
  });

  app.post("/api/tasks", requireAuth, async (req: any, res) => {
    const { category, service, link, limit, filters, country, engine = "google" } = req.body;
    
    const user = await db.get(`SELECT id, username, email, telegram_id, plan, plan_expires_at, balance, task_credits FROM users WHERE id = ?`, [req.user.id]);
    const hasRentalAccess = isAccessActive(user as UserRow);
    const availableTaskCredits = Number(user?.task_credits || 0);
    if (!hasRentalAccess && availableTaskCredits <= 0) {
      return res.status(403).json({ error: "Нужна аренда доступа или купленная задача" });
    }

    const taskId = uuidv4();
    const now = new Date().toISOString();
    const maxLimit = hasRentalAccess ? 500 : TASK_CONTACT_LIMIT;
    const safeLimit = Math.max(1, Math.min(Number(limit) || 10, maxLimit));
    const safeFilters = Array.isArray(filters) && filters.length ? filters : ["email", "phone"];
    const newTask: ParserTask = {
      id: taskId,
      source: "cloud",
      userId: req.user.id,
      accountId: null,
      category: category || "Website Parser",
      service: service || "Cloud Search",
      keyword: link,
      link,
      engine,
      country: country || "ru",
      status: "pending",
      progress: 0,
      resultsCount: 0,
      limit: safeLimit,
      filters: safeFilters,
      proxyId: null,
      logs: ["Р—Р°РґР°С‡Р° РїРѕСЃС‚Р°РІР»РµРЅР° РІ РѕС‡РµСЂРµРґСЊ"],
      error: null,
      createdAt: now,
      updatedAt: now,
    };
    await db.run(
      `INSERT INTO parser_tasks (
        id, source, user_id, account_id, category, service, keyword, engine, country,
        limit_count, filters_json, proxy_id, status, progress, results_count, logs_json, error,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        newTask.id,
        newTask.source,
        newTask.userId,
        null,
        newTask.category,
        newTask.service,
        newTask.keyword,
        newTask.engine,
        newTask.country,
        newTask.limit,
        JSON.stringify(newTask.filters),
        null,
        newTask.status,
        newTask.progress,
        newTask.resultsCount,
        JSON.stringify(newTask.logs),
        null,
        now,
        now,
      ]
    );

    if (!hasRentalAccess) {
      await db.run(`UPDATE users SET task_credits = task_credits - 1 WHERE id = ? AND task_credits > 0`, [req.user.id]);
      await db.run(
        `INSERT INTO transactions (id, user_id, amount, type, description) VALUES (?, ?, ?, ?, ?)`,
        [uuidv4(), req.user.id, -1, "task_spend", `Запуск задачи ${taskId} до ${TASK_CONTACT_LIMIT} контактов`]
      );
    }

    enqueueParserTask({
      taskId,
      keyword: newTask.keyword,
      engine: newTask.engine,
      proxyId: undefined,
      limit: newTask.limit,
      filters: newTask.filters,
      country: newTask.country,
    });

    res.json({ success: true, taskId });
  });

  // TICKET ROUTES
  app.post("/api/tickets", requireAuth, async (req: any, res) => {
    const { subject, message } = req.body;
    const id = uuidv4();
    await db.run(`INSERT INTO tickets (id, user_id, subject) VALUES (?, ?, ?)`, [id, req.user.id, subject]);
    await notifyAdmin(`рџЋ« РќРѕРІС‹Р№ С‚РёРєРµС‚!\nUser: ${req.user.username}\nSubject: ${subject}\nMessage: ${message}`);
    res.json({ success: true, ticketId: id });
  });

  app.get("/api/tickets", requireAuth, async (req: any, res) => {
    const tickets = await db.all(`SELECT * FROM tickets WHERE user_id = ? ORDER BY created_at DESC`, [req.user.id]);
    res.json(tickets);
  });

  // PROMO ROUTES
  app.post("/api/billing/promo/validate", requireAuth, async (req: any, res) => {
    try {
      const { code, productId, planId } = req.body;
      const targetProductId = String(productId || planId || "");
      const promoContext = await calculatePromoDiscount(req.user.id, targetProductId, code);
      res.json({
        code: promoContext?.code,
        label: promoContext?.label,
        original_amount: promoContext?.baseAmount,
        discount_amount: promoContext?.discountAmount,
        final_amount: promoContext?.finalAmount,
        scope: promoContext?.promo?.scope,
      });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  });

  async function requireAdmin(req: any, res: any) {
    const admin = await db.get(`SELECT plan FROM users WHERE id = ?`, [req.user.id]);
    if (admin?.plan !== "ADMIN") {
      res.status(403).json({ error: "Access denied" });
      return false;
    }
    return true;
  }

  function publicVlessProfile(profile: any) {
    const parsed = parseVless(String(profile.url || ""));
    const host = parsed?.host || "";
    const port = parsed?.port || "";
    const uuid = String(parsed?.uuid || "");
    return {
      id: profile.id,
      name: profile.name,
      is_active: Boolean(profile.is_active),
      host,
      port,
      uuid_masked: uuid ? `${uuid.slice(0, 6)}...${uuid.slice(-4)}` : "",
      created_at: profile.created_at,
    };
  }

  // ADMIN ROUTES
  app.get("/api/admin/overview", requireAuth, async (req: any, res) => {
    if (!(await requireAdmin(req, res))) return;

    const users = await db.get(`SELECT COUNT(*) as total, SUM(CASE WHEN plan = 'ADMIN' THEN 1 ELSE 0 END) as admins, SUM(CASE WHEN telegram_id IS NOT NULL THEN 1 ELSE 0 END) as telegram FROM users`);
    const tasks = await db.get(`SELECT COUNT(*) as total, SUM(CASE WHEN status IN ('pending','queued','starting','running') THEN 1 ELSE 0 END) as active, SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed, SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed, COALESCE(SUM(results_count), 0) as results FROM parser_tasks`);
    const payments = await db.get(`SELECT COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0) as revenue, COUNT(*) as total FROM transactions`);
    const tickets = await db.get(`SELECT COUNT(*) as total, SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) as open FROM tickets`);
    const recentTransactions = await db.all(`SELECT transactions.*, users.username FROM transactions LEFT JOIN users ON users.id = transactions.user_id ORDER BY datetime(transactions.created_at) DESC LIMIT 12`);
    const recentTasks = await db.all(`SELECT parser_tasks.*, users.username FROM parser_tasks LEFT JOIN users ON users.id = parser_tasks.user_id ORDER BY datetime(parser_tasks.created_at) DESC LIMIT 12`);

    res.json({
      users: {
        total: Number(users?.total || 0),
        admins: Number(users?.admins || 0),
        telegram: Number(users?.telegram || 0),
      },
      tasks: {
        total: Number(tasks?.total || 0),
        active: Number(tasks?.active || 0),
        completed: Number(tasks?.completed || 0),
        failed: Number(tasks?.failed || 0),
        results: Number(tasks?.results || 0),
      },
      billing: {
        revenue: Number(payments?.revenue || 0),
        transactions: Number(payments?.total || 0),
      },
      tickets: {
        total: Number(tickets?.total || 0),
        open: Number(tickets?.open || 0),
      },
      recentTransactions,
      recentTasks,
      queue: {
        active: activeParserTasks.size,
        pending: parserQueue.length,
        maxActive: maxActiveParserTasks,
      },
    });
  });

  app.get("/api/admin/users", requireAuth, async (req: any, res) => {
    if (!(await requireAdmin(req, res))) return;

    const users = await db.all(`
      SELECT users.id, users.username, users.email, users.telegram_id, users.plan, users.plan_expires_at,
             users.balance, users.task_credits, users.created_at,
             COUNT(parser_tasks.id) as tasks_count,
             COALESCE(SUM(parser_tasks.results_count), 0) as results_count
      FROM users
      LEFT JOIN parser_tasks ON parser_tasks.user_id = users.id
      GROUP BY users.id
      ORDER BY datetime(users.created_at) DESC
    `);
    res.json(users);
  });

  app.get("/api/admin/tasks", requireAuth, async (req: any, res) => {
    if (!(await requireAdmin(req, res))) return;

    const rows = await db.all(`
      SELECT parser_tasks.*, users.username, users.email, users.telegram_id
      FROM parser_tasks
      LEFT JOIN users ON users.id = parser_tasks.user_id
      ORDER BY datetime(parser_tasks.created_at) DESC
      LIMIT 250
    `);
    res.json(rows.map((row: any) => ({
      ...normalizeTask(row),
      username: row.username,
      email: row.email,
      telegram_id: row.telegram_id,
    })));
  });

  app.get("/api/admin/transactions", requireAuth, async (req: any, res) => {
    if (!(await requireAdmin(req, res))) return;

    const rows = await db.all(`
      SELECT transactions.*, users.username, users.email
      FROM transactions
      LEFT JOIN users ON users.id = transactions.user_id
      ORDER BY datetime(transactions.created_at) DESC
      LIMIT 250
    `);
    res.json(rows);
  });

  app.get("/api/admin/tickets", requireAuth, async (req: any, res) => {
    if (!(await requireAdmin(req, res))) return;

    const rows = await db.all(`
      SELECT tickets.*, users.username, users.email, users.telegram_id
      FROM tickets
      LEFT JOIN users ON users.id = tickets.user_id
      ORDER BY datetime(tickets.created_at) DESC
      LIMIT 250
    `);
    res.json(rows);
  });

  app.get("/api/admin/results", requireAuth, async (req: any, res) => {
    if (!(await requireAdmin(req, res))) return;

    const rows = await db.all(`
      SELECT parser_results.*, parser_tasks.keyword, users.username
      FROM parser_results
      LEFT JOIN parser_tasks ON parser_tasks.id = parser_results.task_id
      LEFT JOIN users ON users.id = parser_tasks.user_id
      ORDER BY datetime(parser_results.created_at) DESC
      LIMIT 500
    `);
    res.json(rows);
  });

  app.get("/api/admin/vless", requireAuth, async (req: any, res) => {
    if (!(await requireAdmin(req, res))) return;
    const rows = await db.all(`SELECT * FROM cloud_vless_profiles ORDER BY is_active DESC, datetime(created_at) DESC`);
    res.json(rows.map(publicVlessProfile));
  });

  app.post("/api/admin/vless", requireAuth, async (req: any, res) => {
    if (!(await requireAdmin(req, res))) return;
    const name = String(req.body?.name || "VLESS профиль").trim().slice(0, 80);
    const url = String(req.body?.url || "").trim();
    if (!url.startsWith("vless://")) return res.status(400).json({ error: "Нужен корректный vless:// ключ" });
    const parsed = parseVless(url);
    if (!parsed?.uuid || !parsed?.host || !parsed?.port) {
      return res.status(400).json({ error: "VLESS ключ не содержит UUID, хост или порт" });
    }

    const id = uuidv4();
    const activate = req.body?.is_active !== false;
    if (activate) await db.run(`UPDATE cloud_vless_profiles SET is_active = 0`);
    await db.run(
      `INSERT INTO cloud_vless_profiles (id, name, url, is_active) VALUES (?, ?, ?, ?)`,
      [id, name || "VLESS профиль", url, activate ? 1 : 0]
    );
    const profile = await db.get(`SELECT * FROM cloud_vless_profiles WHERE id = ?`, [id]);
    res.json({ success: true, profile: publicVlessProfile(profile) });
  });

  app.post("/api/admin/vless/:id/activate", requireAuth, async (req: any, res) => {
    if (!(await requireAdmin(req, res))) return;
    const profile = await db.get(`SELECT id FROM cloud_vless_profiles WHERE id = ?`, [req.params.id]);
    if (!profile) return res.status(404).json({ error: "VLESS профиль не найден" });
    await db.run(`UPDATE cloud_vless_profiles SET is_active = 0`);
    await db.run(`UPDATE cloud_vless_profiles SET is_active = 1 WHERE id = ?`, [req.params.id]);
    res.json({ success: true });
  });

  app.delete("/api/admin/vless/:id", requireAuth, async (req: any, res) => {
    if (!(await requireAdmin(req, res))) return;
    const result = await db.run(`DELETE FROM cloud_vless_profiles WHERE id = ?`, [req.params.id]);
    if (!result.changes) return res.status(404).json({ error: "VLESS профиль не найден" });
    res.json({ success: true });
  });

  app.post("/api/admin/users/balance", requireAuth, async (req: any, res) => {
    if (!(await requireAdmin(req, res))) return;

    const { targetId, amount, type } = req.body; // type: 'set' or 'add'
    if (type === 'set') {
      await db.run(`UPDATE users SET balance = ? WHERE id = ? OR username = ? OR email = ? OR telegram_id = ?`, [amount, targetId, targetId, targetId, targetId]);
    } else {
      await db.run(`UPDATE users SET balance = balance + ? WHERE id = ? OR username = ? OR email = ? OR telegram_id = ?`, [amount, targetId, targetId, targetId, targetId]);
    }
    res.json({ success: true });
  });

  app.post("/api/admin/users/credits", requireAuth, async (req: any, res) => {
    if (!(await requireAdmin(req, res))) return;

    const { targetId, amount, type } = req.body;
    const safeAmount = Math.trunc(Number(amount) || 0);
    if (!targetId) return res.status(400).json({ error: "Missing targetId" });
    if (type === "set") {
      await db.run(`UPDATE users SET task_credits = MAX(0, ?) WHERE id = ? OR username = ? OR email = ? OR telegram_id = ?`, [safeAmount, targetId, targetId, targetId, targetId]);
    } else {
      await db.run(`UPDATE users SET task_credits = MAX(0, task_credits + ?) WHERE id = ? OR username = ? OR email = ? OR telegram_id = ?`, [safeAmount, targetId, targetId, targetId, targetId]);
    }
    await db.run(
      `INSERT INTO transactions (id, user_id, amount, type, description)
       SELECT ?, id, ?, ?, ? FROM users WHERE id = ? OR username = ? OR email = ? OR telegram_id = ? LIMIT 1`,
      [uuidv4(), safeAmount, "admin_credits", `Админ изменил задачи: ${type || "add"} ${safeAmount}`, targetId, targetId, targetId, targetId]
    );
    res.json({ success: true });
  });

  app.post("/api/admin/users/update", requireAuth, async (req: any, res) => {
    if (!(await requireAdmin(req, res))) return;

    const { targetId, username, email, telegram_id, plan, plan_expires_at, balance, task_credits } = req.body;
    if (!targetId) return res.status(400).json({ error: "Missing targetId" });
    await db.run(
      `UPDATE users
       SET username = COALESCE(?, username),
           email = ?,
           telegram_id = ?,
           plan = COALESCE(?, plan),
           plan_expires_at = ?,
           balance = COALESCE(?, balance),
           task_credits = COALESCE(?, task_credits)
       WHERE id = ?`,
      [
        username || null,
        email || null,
        telegram_id || null,
        plan || null,
        plan_expires_at || null,
        typeof balance === "number" ? balance : null,
        typeof task_credits === "number" ? Math.max(0, Math.trunc(task_credits)) : null,
        targetId,
      ]
    );
    res.json({ success: true });
  });

  app.post("/api/admin/tasks/:id/status", requireAuth, async (req: any, res) => {
    if (!(await requireAdmin(req, res))) return;

    const status = String(req.body?.status || "");
    if (!["pending", "queued", "running", "completed", "failed", "cancelled"].includes(status)) {
      return res.status(400).json({ error: "Invalid status" });
    }
    const task = await getParserTask(req.params.id);
    if (!task) return res.status(404).json({ error: "Task not found" });
    task.status = status;
    task.error = req.body?.error || task.error || null;
    task.logs = [...(task.logs || []), `Admin status: ${status}`];
    await saveParserTask(task);
    res.json({ success: true });
  });

  app.get("/api/admin/promo", requireAuth, async (req: any, res) => {
    if (!(await requireAdmin(req, res))) return;

    const promos = await db.all(`
      SELECT promo_codes.*,
             COUNT(promo_redemptions.id) as redemptions_count,
             COALESCE(SUM(CASE WHEN promo_redemptions.status IN ('paid','free') THEN promo_redemptions.discount_amount ELSE 0 END), 0) as total_discount
      FROM promo_codes
      LEFT JOIN promo_redemptions ON promo_redemptions.promo_id = promo_codes.id
      GROUP BY promo_codes.id
      ORDER BY datetime(promo_codes.created_at) DESC
    `);
    res.json(promos);
  });

  app.post("/api/admin/promo", requireAuth, async (req: any, res) => {
    if (!(await requireAdmin(req, res))) return;

    const {
      code,
      scope = "all",
      discount_type = "percent",
      discount_value,
      discount_percent,
      max_discount_amount = null,
      max_usages = 1,
      expires_at = null,
      min_order_amount = 0,
      min_user_spend = 0,
      min_user_purchases = 0,
      allowed_product_ids = [],
      one_per_user = false,
      is_active = true,
    } = req.body;
    const normalizedCode = String(code || "").trim().toUpperCase();
    if (!normalizedCode) return res.status(400).json({ error: "Promo code is required" });
    if (!["all", "tasks", "rent"].includes(String(scope))) return res.status(400).json({ error: "Invalid scope" });
    if (!["percent", "fixed"].includes(String(discount_type))) return res.status(400).json({ error: "Invalid discount_type" });
    const value = Number(discount_value ?? discount_percent ?? 0);
    if (value <= 0) return res.status(400).json({ error: "Discount value must be positive" });
    const promoId = uuidv4();
    await db.run(
      `INSERT INTO promo_codes (
        id, code, discount_percent, max_usages, current_usages, expires_at,
        scope, discount_type, discount_value, max_discount_amount, min_order_amount,
        min_user_spend, min_user_purchases, allowed_product_ids, one_per_user, is_active
      ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        promoId,
        normalizedCode,
        String(discount_type) === "percent" ? value : 0,
        Math.max(0, Math.trunc(Number(max_usages) || 0)),
        expires_at || null,
        scope,
        discount_type,
        value,
        max_discount_amount === null || max_discount_amount === "" ? null : Number(max_discount_amount),
        Number(min_order_amount) || 0,
        Number(min_user_spend) || 0,
        Math.max(0, Math.trunc(Number(min_user_purchases) || 0)),
        JSON.stringify(Array.isArray(allowed_product_ids) ? allowed_product_ids : parseAllowedProducts(String(allowed_product_ids || ""))),
        one_per_user ? 1 : 0,
        is_active ? 1 : 0,
      ]
    );
    res.json({ success: true, id: promoId, code: normalizedCode });
  });

  app.post("/api/admin/promo/:id/toggle", requireAuth, async (req: any, res) => {
    if (!(await requireAdmin(req, res))) return;
    const result = await db.run(`UPDATE promo_codes SET is_active = CASE WHEN COALESCE(is_active, 1) = 1 THEN 0 ELSE 1 END WHERE id = ?`, [req.params.id]);
    if (!result.changes) return res.status(404).json({ error: "Promo not found" });
    res.json({ success: true });
  });

  app.post("/api/admin/grant-plan", requireAuth, async (req: any, res) => {
    try {
      const user = await db.get(`SELECT plan FROM users WHERE id = ?`, [req.user.id]);
      if (user?.plan !== "ADMIN") return res.status(403).json({ error: "Access denied" });

      const { targetId, planId } = req.body;
      if (!targetId || !planId) return res.status(400).json({ error: "Missing parameters" });

      // Find user by ID or username or telegram_id
      const targetUser = await db.get(`SELECT id FROM users WHERE id = ? OR username = ? OR email = ? OR telegram_id = ?`, [targetId, targetId, targetId, targetId]);
      if (!targetUser) return res.status(404).json({ error: "User not found" });

      await applyPlan(targetUser.id, planId);
      res.json({ success: true, message: `РџР»Р°РЅ ${planId} РІС‹РґР°РЅ РїРѕР»СЊР·РѕРІР°С‚РµР»СЋ` });
    } catch(e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // TELEGRAM ROUTES
  app.post("/api/auth/telegram/request", async (req, res) => {
    const code = uuidv4();
    await db.run(
      `INSERT INTO telegram_auth_requests (id, code, status) VALUES (?, ?, 'pending')`,
      [uuidv4(), code]
    );
    res.json({ code, botUsername: TELEGRAM_BOT_USERNAME });
  });

  app.get("/api/auth/telegram/status/:code", async (req, res) => {
    const request = await db.get(`SELECT * FROM telegram_auth_requests WHERE code = ?`, [req.params.code]);
    if (!request) return res.status(404).json({ error: "Not found" });
    
    if (request.status === "completed" && request.user_id) {
      const user = await db.get(`SELECT id, username, email, telegram_id, plan, plan_expires_at, balance, task_credits FROM users WHERE id = ?`, [request.user_id]);
      const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: '7d' });
      res.cookie("token", token, { httpOnly: true, maxAge: 7 * 24 * 60 * 60 * 1000 });
      res.json({ status: "completed", user: publicUser(user as UserRow) });
    } else {
      res.json({ status: "pending" });
    }
  });

  app.post("/api/auth/telegram/link", requireAuth, async (req: any, res) => {
    const code = uuidv4();
    await db.run(
      `INSERT INTO telegram_auth_requests (id, user_id, code, status) VALUES (?, ?, ?, 'pending')`,
      [uuidv4(), req.user.id, code]
    );
    res.json({ code, botUsername: TELEGRAM_BOT_USERNAME });
  });

  app.get("/api/auth/telegram/link-status/:code", requireAuth, async (req, res) => {
    const request = await db.get(`SELECT * FROM telegram_auth_requests WHERE code = ?`, [req.params.code]);
    if (!request) return res.status(404).json({ error: "Not found" });
    
    if (request.status === "completed") {
      res.json({ status: "completed" });
    } else {
      res.json({ status: "pending" });
    }
  });

  // -- APP ROUTES --
  app.get("/api/download/desktop", async (req, res) => {
    const releaseDir = path.join(process.cwd(), "releases");
    const candidates = [
      path.join(releaseDir, "PARSER-Setup.exe"),
      path.join(releaseDir, "PARSER Setup.exe")
    ];

    for (const filePath of candidates) {
      try {
        await fs.access(filePath);
        return res.download(filePath, path.basename(filePath));
      } catch {
        // Try the next known installer filename.
      }
    }

    res.status(404).json({ error: "Desktop installer is not uploaded yet" });
  });

  app.get("/api/proxies", requireAuth, (req, res) => {
    res.json(proxies.filter(p => p.userId === (req as any).user.id));
  });

  // VLESS Link Parser Helper
  function parseVless(link: string) {
    try {
      const url = new URL(link);
      const uuid = url.username;
      const host = url.hostname;
      const port = url.port;
      const params = Object.fromEntries(url.searchParams);
      return { uuid, host, port, ...params };
    } catch (e) {
      return null;
    }
  }

  app.post("/api/proxies", requireAuth, (req, res) => {
    const { name, url } = req.body;
    const parsed = parseVless(url);
    const newProxy = { 
      id: uuidv4(), 
      userId: (req as any).user.id,
      name, 
      url, 
      status: "active",
      type: url.startsWith("vless://") ? "VLESS" : "SOCKS/HTTP",
      details: parsed
    };
    proxies.push(newProxy);
    res.json(newProxy);
  });

  app.get("/api/results", requireAuth, async (req, res) => {
    const cloudTasks = await listParserTasks("cloud", (req as any).user.id);
    const taskIds = cloudTasks.map((task: ParserTask) => task.id);
    if (!taskIds.length) return res.json([]);

    const rows = await listParserResults(taskIds);
    res.json(
      rows.map((row: any) => ({
        id: row.id,
        taskId: row.task_id,
        type: row.type,
        value: row.value,
        normalizedValue: row.normalized_value || row.value,
        validationStatus: row.validation_status || "unchecked",
        validationScore: Number(row.validation_score) || 0,
        validationDetails: parseJson(row.validation_details_json, {}),
        source: row.source,
        foundAt: row.found_at,
      }))
    );
  });

  app.get("/api/results/export", requireAuth, async (req, res) => {
    const { taskId } = req.query;
    const cloudTasks = await listParserTasks("cloud", (req as any).user.id);
    const allowedTaskIds = cloudTasks.map((task: ParserTask) => task.id);
    const scopedTaskIds =
      taskId && taskId !== "all"
        ? allowedTaskIds.filter((item: string) => item === taskId)
        : allowedTaskIds;
    const rows = scopedTaskIds.length ? await listParserResults(scopedTaskIds) : [];
    const exportPayload = await exportParserResults(
      rows,
      new Map(cloudTasks.map((task: ParserTask) => [task.id, task])),
      typeof taskId === "string" && taskId !== "all" ? taskId : undefined,
      "results"
    );
    res.setHeader("Content-Type", exportPayload.contentType);
    res.setHeader("Content-Disposition", exportPayload.disposition);
    res.send(exportPayload.body);
  });

  const DIRECT_CONTACT_PATHS = [
    "/",
    "/contact",
    "/contacts",
    "/contact-us",
    "/about",
    "/about-us",
    "/support",
    "/impressum",
    "/kontakt",
    "/контакты",
  ];
  const CONTACT_PATH_HINTS = ["contact", "contacts", "about", "support", "impressum", "kontakt", "контакты"];
  const TRACKING_QUERY_PARAMS = [
    "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
    "gclid", "fbclid", "yclid", "msclkid", "_openstat", "mc_eid", "mc_cid",
    "ref", "ref_src", "igshid", "spm",
  ];
  const SKIPPED_HOST_PATTERNS = [
    "google.", "bing.com", "duckduckgo.com", "yandex.", "yahoo.com",
    "facebook.com", "fb.com", "instagram.com", "twitter.com", "x.com",
    "t.me", "telegram.me", "youtube.com", "youtu.be", "tiktok.com",
    "linkedin.com", "pinterest.", "vk.com", "ok.ru", "reddit.com",
    "wikipedia.org", "amazon.", "ebay.", "aliexpress.", "tripadvisor.",
    "yelp.com", "wildberries.", "ozon.ru", "avito.ru", "2gis.",
    "apple.com", "play.google.com", "translate.google.com", "webcache.googleusercontent.com",
  ];
  const SKIPPED_FILE_EXTENSIONS = [
    ".jpg", ".jpeg", ".png", ".gif", ".webp", ".svg", ".bmp", ".ico",
    ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
    ".zip", ".rar", ".7z", ".tar", ".gz", ".mp3", ".mp4", ".avi",
    ".mov", ".webm", ".woff", ".woff2", ".ttf", ".otf", ".css", ".js",
    ".xml", ".rss", ".exe", ".dmg", ".apk",
  ];
  const COUNTRY_QUERY_HINTS: Record<string, string[]> = {
    ru: ["контакты", "email", "телефон", "telegram"],
    us: ["contact", "email", "phone", "telegram"],
    de: ["kontakt", "impressum", "email", "telefon"],
    ua: ["контакти", "email", "телефон", "telegram"],
    kz: ["контакты", "email", "телефон", "telegram"],
    all: ["contact", "email", "phone", "telegram"],
  };
  const COUNTRY_LOCALE: Record<string, string> = {
    ru: "ru-RU",
    us: "en-US",
    de: "de-DE",
    ua: "uk-UA",
    kz: "ru-KZ",
    all: "en-US",
  };

  function extractDomainToken(keyword: string) {
    const siteMatch = keyword.match(/site:([^\s/]+)/i);
    if (siteMatch?.[1]) {
      return siteMatch[1].replace(/^www\./i, "").toLowerCase();
    }

    try {
      const candidate = keyword.trim();
      const url = new URL(candidate.startsWith("http") ? candidate : `https://${candidate}`);
      if (url.hostname.includes(".")) return url.hostname.replace(/^www\./i, "").toLowerCase();
    } catch {
      // Fall through to text parsing.
    }

    const bareDomain = keyword.match(/\b(?:www\.)?[a-z0-9.-]+\.[a-z]{2,24}\b/i);
    return bareDomain?.[0]?.replace(/^www\./i, "").toLowerCase() || null;
  }

  function buildSearchQueries(keyword: string, country: string) {
    const trimmed = keyword.trim().replace(/\s+/g, " ");
    if (!trimmed) return [];

    const advancedQuery = /(^|\s)(site:|inurl:|intitle:|filetype:)|["()]/i.test(trimmed);
    if (advancedQuery) return [trimmed];

    const hints = COUNTRY_QUERY_HINTS[country] || COUNTRY_QUERY_HINTS.all;
    const domainToken = extractDomainToken(trimmed);
    const queries = new Set<string>([trimmed]);

    if (domainToken && !/site:/i.test(trimmed)) {
      for (const hint of hints.slice(0, 3)) {
        queries.add(`site:${domainToken} ${hint}`);
      }
      return Array.from(queries).slice(0, 4);
    }

    for (const hint of hints.slice(0, 3)) {
      if (!trimmed.toLowerCase().includes(hint.toLowerCase())) {
        queries.add(`${trimmed} ${hint}`);
      }
    }

    return Array.from(queries).slice(0, 4);
  }

  function buildSearchUrl(engine: string, query: string, country: string, pageIndex: number) {
    const googleParams: Record<string, string> = {
      ru: "&gl=ru&hl=ru",
      us: "&gl=us&hl=en",
      de: "&gl=de&hl=de",
      ua: "&gl=ua&hl=uk",
      kz: "&gl=kz&hl=ru",
      all: "",
    };
    const ddgParams: Record<string, string> = {
      ru: "ru-ru",
      us: "us-en",
      de: "de-de",
      ua: "ua-uk",
      kz: "kz-ru",
      all: "",
    };

    if (engine === "google") {
      const geo = googleParams[country] || "";
      return `https://www.google.com/search?q=${encodeURIComponent(query)}&num=100&filter=0&pws=0${geo}&start=${pageIndex * 100}`;
    }

    const locale = ddgParams[country] || "";
    const localeParam = locale ? `&kl=${locale}` : "";
    return `https://duckduckgo.com/?q=${encodeURIComponent(query)}${localeParam}&ia=web&s=${pageIndex * 30}`;
  }

  function normalizeCandidateUrl(input: string, baseUrl?: string | null) {
    if (!input) return null;
    let href = input.trim();
    if (!href || href.startsWith("#") || href.startsWith("javascript:")) return null;

    if (href.includes("/url?q=")) {
      try {
        const params = new URL(href, "https://www.google.com").searchParams;
        href = params.get("q") || href;
      } catch {
        return null;
      }
    }

    if (href.includes("uddg=")) {
      try {
        const params = new URL(href, "https://html.duckduckgo.com").searchParams;
        href = params.get("uddg") || href;
      } catch {
        return null;
      }
    }

    try {
      const url = baseUrl ? new URL(href, baseUrl) : new URL(href);
      if (!["http:", "https:"].includes(url.protocol)) return null;
      url.hash = "";
      for (const param of TRACKING_QUERY_PARAMS) {
        url.searchParams.delete(param);
      }
      if (!url.searchParams.toString()) url.search = "";
      return url.toString();
    } catch {
      return null;
    }
  }

  function getDomainKey(urlValue: string) {
    try {
      return new URL(urlValue).hostname.replace(/^www\./i, "").toLowerCase();
    } catch {
      return "";
    }
  }

  function shouldSkipCandidateUrl(urlValue: string, forcedDomain?: string | null) {
    try {
      const url = new URL(urlValue);
      const host = url.hostname.toLowerCase();
      const pathname = url.pathname.toLowerCase();

      if (forcedDomain && host.replace(/^www\./, "") !== forcedDomain && !host.endsWith(`.${forcedDomain}`)) {
        return true;
      }

      if (SKIPPED_HOST_PATTERNS.some((pattern) => host.includes(pattern))) return true;
      if (pathname === "/" && !forcedDomain && host.split(".").length < 2) return true;
      if (SKIPPED_FILE_EXTENSIONS.some((ext) => pathname.endsWith(ext))) return true;

      return false;
    } catch {
      return true;
    }
  }

  function isSearchEngineNavigationUrl(urlValue: string, engine: string) {
    try {
      const url = new URL(urlValue);
      const host = url.hostname.toLowerCase();
      const pathname = url.pathname.toLowerCase();

      if (engine === "google") {
        if (host.includes("google.")) {
          if (
            pathname.startsWith("/search") ||
            pathname.startsWith("/preferences") ||
            pathname.startsWith("/advanced_search") ||
            pathname.startsWith("/setprefs") ||
            pathname.startsWith("/sorry") ||
            pathname.startsWith("/url")
          ) {
            return true;
          }
        }
      } else if (host.includes("duckduckgo.com")) {
        return true;
      }

      return false;
    } catch {
      return true;
    }
  }

  function extractSearchResultLinks(html: string, engine: string, forcedDomain?: string | null) {
    const $ = cheerio.load(html);
    const searchBaseUrl = engine === "google" ? "https://www.google.com" : "https://duckduckgo.com";
    const selectors = engine === "google"
      ? [
          "div.yuRUbf > a[href]",
          "a[href^='/url?q=']",
          "div.g a[href]",
          "a[href^='http']",
        ]
      : [
          "a[data-testid='result-title-a']",
          "article[data-testid='result'] a[href]",
          "a[data-testid='result-extras-url-link']",
          "a.result__url",
          "a.result__a",
          "ol.react-results--main a[href^='http']",
          "div[data-area='mainline'] a[href^='http']",
          "a[href^='http']",
        ];

    const links: string[] = [];
    const seen = new Set<string>();

    for (const selector of selectors) {
      $(selector).each((_, element) => {
        const href = $(element).attr("href");
        const normalized = normalizeCandidateUrl(href || "", searchBaseUrl);
        if (!normalized || seen.has(normalized) || shouldSkipCandidateUrl(normalized, forcedDomain) || isSearchEngineNavigationUrl(normalized, engine)) return;
        seen.add(normalized);
        links.push(normalized);
      });
      if (links.length >= 50) break;
    }

    return links;
  }

  function extractPriorityInternalLinks(html: string, currentUrl: string, country: string) {
    const baseUrl = new URL(currentUrl);
    const domainKey = getDomainKey(currentUrl);
    const localHints = new Set([
      ...CONTACT_PATH_HINTS,
      ...(COUNTRY_QUERY_HINTS[country] || COUNTRY_QUERY_HINTS.all),
    ].map((item) => item.toLowerCase()));

    const $ = cheerio.load(html);
    const candidates = new Map<string, number>();

    $("a[href]").each((_, element) => {
      const href = ($(element).attr("href") || "").trim();
      const text = $(element).text().trim().toLowerCase();
      const normalized = normalizeCandidateUrl(href, baseUrl.toString());
      if (!normalized || shouldSkipCandidateUrl(normalized)) return;
      if (getDomainKey(normalized) !== domainKey) return;

      let score = 0;
      const nextUrl = new URL(normalized);
      const haystack = `${nextUrl.pathname} ${nextUrl.search} ${text}`.toLowerCase();

      if (nextUrl.pathname === "/" || nextUrl.pathname === baseUrl.pathname) score += 1;
      for (const hint of localHints) {
        if (haystack.includes(hint)) score += 3;
      }
      if (/(email|phone|telegram|whatsapp|contact|support|kontakt|контакт)/i.test(haystack)) score += 2;
      if (nextUrl.pathname.split("/").filter(Boolean).length > 3) score -= 1;

      if (score > 0) {
        const previous = candidates.get(normalized) || 0;
        candidates.set(normalized, Math.max(previous, score));
      }
    });

    return Array.from(candidates.entries())
      .sort((left, right) => right[1] - left[1])
      .slice(0, 6)
      .map(([urlValue]) => urlValue);
  }

  function buildDirectEntryCandidates(keyword: string, country: string) {
    const domainToken = extractDomainToken(keyword);
    const candidates = new Set<string>();

    const addCandidate = (value: string | null | undefined) => {
      const normalized = normalizeCandidateUrl(value || "");
      if (normalized) candidates.add(normalized);
    };

    addCandidate(keyword.trim());

    if (domainToken) {
      addCandidate(`https://${domainToken}`);
      addCandidate(`http://${domainToken}`);
      for (const pathName of DIRECT_CONTACT_PATHS) {
        addCandidate(`https://${domainToken}${pathName}`);
      }
    }

    return Array.from(candidates).slice(0, 12);
  }

  // Parser Logic
  async function runParser(taskId: string, keyword: string, engine: string, proxyId: string | undefined, limit: number, filters: string[], country: string) {
    const task = await getParserTask(taskId);
    if (!task) return;

    const pushLog = (msg: string) => {
      task.logs.unshift(`[${new Date().toLocaleTimeString()}] ${msg}`);
      if (task.logs.length > 50) task.logs.pop();
    };
    let writeQueue = Promise.resolve<unknown>(undefined);
    const queueTaskWrite = async <T>(mutator: () => Promise<T> | T) => {
      const run = async () => {
        const result = await mutator();
        await saveParserTask(task);
        return result;
      };
      const next = writeQueue.then(run, run);
      writeQueue = next.then(() => undefined, () => undefined);
      return next;
    };
    const addLog = (msg: string) => queueTaskWrite(() => pushLog(msg));
    const markTask = (patch: Partial<ParserTask>) =>
      queueTaskWrite(() => {
        Object.assign(task, patch);
      });
    const setProgress = (nextProgress: number) =>
      queueTaskWrite(() => {
        task.progress = Math.max(task.progress, Math.min(97, Math.floor(nextProgress)));
      });
    const addFoundResult = (item: ContactCandidate, sourceUrl: string) =>
      queueTaskWrite(async () => {
        if (task.resultsCount >= limit) return false;
        const created = await addParserResult(task, item, sourceUrl);
        if (!created) return false;
        task.resultsCount += 1;
        task.progress = Math.min(100, Math.floor((task.resultsCount / limit) * 100));
        pushLog(`Найдено [${item.type}]: ${item.value.slice(0, 28)}...`);
        return true;
      });

    const userAgents = [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
    ];

    await queueTaskWrite(() => {
      task.status = "starting";
      task.progress = 5;
      pushLog("Запуск движка Playwright...");
    });

    const proxy = proxies.find((p) => p.id === proxyId);
    const pageTimeoutMs = clamp(
      (task.source === "desktop" ? desktopSettings.timeoutSeconds : 15) * 1000,
      5000,
      120000
    );
    const searchTimeoutMs = Math.max(pageTimeoutMs * 3, 30000);
    const concurrency = clamp(task.source === "desktop" ? desktopSettings.threads : 5, 1, 12);
    const forcedDomain = extractDomainToken(keyword);
    const queryVariants = buildSearchQueries(keyword, country);
    const maxSearchPagesPerQuery = engine === "google" ? 3 : 1;
    const maxInternalPages = task.source === "desktop" ? 6 : 4;
    const processedDomains = new Set<string>();
    const processedPages = new Set<string>();
    let inspectedPages = 0;
    let attemptedSearchPages = 0;
    const siteOnly = filters.length > 0 && filters.every((item) => String(item).toLowerCase() === "site");
    
    let browser: any;
    try {
      const launchOptions: any = {
        headless: true,
        channel: "chromium",
        args: [
          '--no-sandbox', 
          '--disable-setuid-sandbox',
          '--disable-blink-features=AutomationControlled'
        ]
      };

      if (proxy) {
        if (proxy.type === "VLESS") {
          if (desktopSettings.vlessAdapterUrl) {
            launchOptions.proxy = { server: desktopSettings.vlessAdapterUrl };
            await addLog(`VLESS-адаптер подключен: ${desktopSettings.vlessAdapterUrl}`);
          } else {
            await addLog("Выбран VLESS-профиль, но локальный адаптер не настроен. Работаем напрямую.");
          }
        } else {
          launchOptions.proxy = { server: proxy.url };
          await addLog(`Прокси-профиль активирован: ${proxy.name || proxy.type}`);
        }
      } else if (task.source === "cloud" && CLOUD_PROXY_URL) {
        launchOptions.proxy = { server: CLOUD_PROXY_URL };
        await addLog("Облачный VLESS-шлюз подключен.");
      }

      browser = await chromium.launch(launchOptions);

      await addLog("Создаем браузерный профиль...");
      const context = await browser.newContext({
        userAgent: userAgents[Math.floor(Math.random() * userAgents.length)],
        viewport: { width: 1920, height: 1080 },
        deviceScaleFactor: 1,
        locale: COUNTRY_LOCALE[country] || COUNTRY_LOCALE.all,
        ignoreHTTPSErrors: true,
      });
      await context.addInitScript(() => {
        Object.defineProperty(navigator, "webdriver", { get: () => undefined });
      });

      const searchPage = await context.newPage();
      await searchPage.route('**/*.{png,jpg,jpeg,gif,webp,avif,svg,mp4,webm,woff,woff2,ttf,otf}', (route: any) => route.abort());

      const settlePage = async (page: any) => {
        await page.waitForTimeout(700);
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        await page.waitForTimeout(300);
      };

      const crawlDomain = async (entryUrl: string) => {
        const normalizedEntry = normalizeCandidateUrl(entryUrl);
        if (!normalizedEntry || shouldSkipCandidateUrl(normalizedEntry, forcedDomain)) return;

        const domainKey = getDomainKey(normalizedEntry);
        if (!domainKey || processedDomains.has(domainKey)) return;
        processedDomains.add(domainKey);

        const localQueue: string[] = [];
        const localSeen = new Set<string>();
        const enqueue = (candidate: string | null | undefined) => {
          if (!candidate) return;
          const normalized = normalizeCandidateUrl(candidate, normalizedEntry);
          if (!normalized || shouldSkipCandidateUrl(normalized, forcedDomain)) return;
          if (getDomainKey(normalized) !== domainKey) return;
          if (processedPages.has(normalized) || localSeen.has(normalized)) return;
          localSeen.add(normalized);
          localQueue.push(normalized);
        };

        enqueue(normalizedEntry);
        enqueue(`${new URL(normalizedEntry).origin}/`);

        let pagesForDomain = 0;
        while (localQueue.length && pagesForDomain < maxInternalPages && task.resultsCount < limit) {
          const currentUrl = localQueue.shift()!;
          processedPages.add(currentUrl);
          pagesForDomain += 1;
          inspectedPages += 1;

          let page: any;
          try {
            page = await context.newPage();
            await page.route('**/*.{png,jpg,jpeg,gif,webp,avif,svg,mp4,webm,woff,woff2,ttf,otf}', (route: any) => route.abort());
            await addLog(`Открываем ${domainKey}: ${new URL(currentUrl).pathname || "/"}`);
            await page.goto(currentUrl, { waitUntil: "domcontentloaded", timeout: pageTimeoutMs });
            await settlePage(page);

            const finalUrl = page.url();
            const pageHtml = await page.content();

            if (filters.includes("site")) {
              await addFoundResult({ type: "Site", value: new URL(finalUrl).origin, sourceKind: "site", context: "crawl" }, finalUrl);
              if (siteOnly) continue;
            }

            const foundItems = extractContactCandidates(pageHtml, filters);
            if (foundItems.length > 0) {
              await addLog(`Контакты на ${domainKey}: ${foundItems.length}`);
            }

            for (const item of foundItems) {
              if (task.resultsCount >= limit) break;
              await addFoundResult(item, finalUrl);
            }

            if (pagesForDomain <= 2 || foundItems.length === 0) {
              for (const nextUrl of extractPriorityInternalLinks(pageHtml, finalUrl, country)) {
                enqueue(nextUrl);
              }
            }
          } catch (error) {
            await addLog(`Ошибка [${domainKey}]: ${String(error).slice(0, 90)}`);
          } finally {
            if (page && !page.isClosed()) await page.close();
          }

          const progressBySearch = (attemptedSearchPages / Math.max(1, queryVariants.length * maxSearchPagesPerQuery)) * 30;
          const progressByCrawl = Math.min(1, inspectedPages / Math.max(6, limit)) * 42;
          await setProgress(12 + progressBySearch + progressByCrawl);
        }
      };

      const directSeeds = buildDirectEntryCandidates(keyword, country);
      if (directSeeds.length > 0) {
        await addLog(`Прямой обход домена: ${directSeeds.length} стартовых URL`);
        for (const seedUrl of directSeeds) {
          if (task.resultsCount >= limit) break;
          await crawlDomain(seedUrl);
        }
      }

      await addLog(`Поиск [${country}] в ${engine}: ${keyword}`);
      if (queryVariants.length > 1) {
        await addLog(`Подготовлено поисковых вариаций: ${queryVariants.length}`);
      }
      if (forcedDomain) {
        await addLog(`Приоритет домена: ${forcedDomain}`);
      }

      await markTask({ status: "running", progress: 10 });

      for (let queryIndex = 0; queryIndex < queryVariants.length && task.resultsCount < limit; queryIndex += 1) {
        const searchQuery = queryVariants[queryIndex];
        let emptyResultPages = 0;
        await addLog(`SERP запрос ${queryIndex + 1}/${queryVariants.length}: ${searchQuery}`);

        for (let pageIndex = 0; pageIndex < maxSearchPagesPerQuery && task.resultsCount < limit; pageIndex += 1) {
          attemptedSearchPages += 1;
          const currentSearchUrl = buildSearchUrl(engine, searchQuery, country, pageIndex);

          try {
            await searchPage.goto(currentSearchUrl, { waitUntil: "domcontentloaded", timeout: searchTimeoutMs });
            await searchPage.waitForTimeout(1000 + Math.floor(Math.random() * 700));

            for (let scrollIndex = 0; scrollIndex < 4; scrollIndex += 1) {
              await searchPage.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
              await searchPage.waitForTimeout(350);
            }

            const title = await searchPage.title();
            const html = await searchPage.content();
            const bodyText = cheerio.load(html)("body").text().slice(0, 1600).toLowerCase();
            const antiBotSnapshot = `${title.toLowerCase()} ${bodyText}`;

            if (["captcha", "not a robot", "security check", "verify you are human", "unusual traffic"].some((marker) => antiBotSnapshot.includes(marker))) {
              emptyResultPages += 1;
              await addLog("Поисковик отдал anti-bot ответ.");
              if (engine === "google") {
                const fallbackUrl = buildSearchUrl("duckduckgo", searchQuery, country, pageIndex);
                await addLog("Переключаемся на резервную выдачу DuckDuckGo.");
                await searchPage.goto(fallbackUrl, { waitUntil: "domcontentloaded", timeout: searchTimeoutMs });
                try {
                  await searchPage.waitForSelector("a[data-testid=\"result-title-a\"], a[data-testid=\"result-extras-url-link\"], article[data-testid=\"result\"] a[href], a.result__a, ol.react-results--main a[href]", { timeout: 9000 });
                } catch {
                  await searchPage.waitForTimeout(2500);
                }
                for (let ddgScroll = 0; ddgScroll < 3; ddgScroll += 1) {
                  await searchPage.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
                  await searchPage.waitForTimeout(400);
                }
                const fallbackHtml = await searchPage.content();
                const fallbackLinks = extractSearchResultLinks(fallbackHtml, "duckduckgo", forcedDomain)
                  .filter((urlValue) => {
                    const domainKey = getDomainKey(urlValue);
                    return domainKey && !processedDomains.has(domainKey);
                  })
                  .slice(0, 18);

                if (fallbackLinks.length > 0) {
                  emptyResultPages = 0;
                  await addLog(`Резервная выдача нашла доменов: ${fallbackLinks.length}`);
                  for (let batchIndex = 0; batchIndex < fallbackLinks.length && task.resultsCount < limit; batchIndex += concurrency) {
                    const batch = fallbackLinks.slice(batchIndex, batchIndex + concurrency);
                    await Promise.all(batch.map((link) => crawlDomain(link)));
                  }
                  continue;
                }
              }
              if (emptyResultPages >= 2) break;
              continue;
            }

            const links = extractSearchResultLinks(html, engine, forcedDomain)
              .filter((urlValue) => {
                const domainKey = getDomainKey(urlValue);
                return domainKey && !processedDomains.has(domainKey);
              })
              .slice(0, 18);

            if (!links.length) {
              emptyResultPages += 1;
              if (engine === "google") {
                const fallbackUrl = buildSearchUrl("duckduckgo", searchQuery, country, pageIndex);
                await addLog("Google не вернул доменов. Переключаемся на DuckDuckGo.");
                try {
                  await searchPage.goto(fallbackUrl, { waitUntil: "domcontentloaded", timeout: searchTimeoutMs });
                  try {
                    await searchPage.waitForSelector("a[data-testid=\"result-title-a\"], a[data-testid=\"result-extras-url-link\"], article[data-testid=\"result\"] a[href], a.result__a, ol.react-results--main a[href]", { timeout: 9000 });
                  } catch {
                    await searchPage.waitForTimeout(2500);
                  }
                  for (let ddgScroll2 = 0; ddgScroll2 < 3; ddgScroll2 += 1) {
                    await searchPage.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
                    await searchPage.waitForTimeout(400);
                  }
                  const fallbackHtml2 = await searchPage.content();
                  const fallbackLinks2 = extractSearchResultLinks(fallbackHtml2, "duckduckgo", forcedDomain)
                    .filter((urlValue) => {
                      const dk = getDomainKey(urlValue);
                      return dk && !processedDomains.has(dk);
                    })
                    .slice(0, 18);
                  if (fallbackLinks2.length > 0) {
                    emptyResultPages = 0;
                    await addLog(`Резервная выдача нашла доменов: ${fallbackLinks2.length}`);
                    for (let batchIndex = 0; batchIndex < fallbackLinks2.length && task.resultsCount < limit; batchIndex += concurrency) {
                      const batch = fallbackLinks2.slice(batchIndex, batchIndex + concurrency);
                      await Promise.all(batch.map((link) => crawlDomain(link)));
                    }
                    continue;
                  }
                } catch (fbErr) {
                  await addLog(`Ошибка резервной выдачи: ${String(fbErr).slice(0, 100)}`);
                }
              }
              await addLog("На странице выдачи нет новых доменов. Продолжаем fallback-обход.");
              if (emptyResultPages >= 2) break;
              continue;
            }

            emptyResultPages = 0;
            await addLog(`Найдено новых доменов: ${links.length}`);

            for (let batchIndex = 0; batchIndex < links.length && task.resultsCount < limit; batchIndex += concurrency) {
              const batch = links.slice(batchIndex, batchIndex + concurrency);
              await Promise.all(batch.map((link) => crawlDomain(link)));
            }

            const progressWithinQueries = ((queryIndex + (pageIndex + 1) / maxSearchPagesPerQuery) / Math.max(1, queryVariants.length)) * 28;
            await setProgress(12 + progressWithinQueries);
          } catch (searchError) {
            emptyResultPages += 1;
            await addLog(`Ошибка поисковой страницы: ${String(searchError).slice(0, 120)}`);
            if (emptyResultPages >= 2) break;
          }
        }
      }

      if (searchPage && !searchPage.isClosed()) await searchPage.close();
      await browser.close();
      await queueTaskWrite(() => {
        task.status = "completed";
        task.progress = 100;
        pushLog(task.resultsCount > 0 ? "Извлечение завершено." : "Извлечение завершено. Контакты не найдены.");
      });
    } catch (error) {
      await queueTaskWrite(() => {
        task.status = "failed";
        task.error = String(error);
        pushLog(`Критическая ошибка: ${error}`);
      });
      if (browser) {
        try {
          await browser.close();
        } catch {
          // Ignore secondary browser shutdown failures.
        }
      }
    }
  }

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, "..", "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  const server = app.listen(PORT, "0.0.0.0", 4096, () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 0;
  server.maxRequestsPerSocket = 0;
}

startServer().catch(console.error);
