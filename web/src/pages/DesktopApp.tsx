import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  CheckCircle2,
  ChevronRight,
  CircleDot,
  Clock3,
  Cpu,
  Database,
  Download,
  ExternalLink,
  Eye,
  FileSearch,
  Gauge,
  Globe2,
  KeyRound,
  Layers3,
  Link2,
  Loader2,
  LockKeyhole,
  LogOut,
  Mail,
  Network,
  Play,
  Radar,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  Trash2,
  UserRound,
  Wifi,
  Zap,
} from "lucide-react";
import {
  AnimatePresence,
  motion,
  useMotionTemplate,
  useMotionValue,
  useSpring,
  useTransform,
} from "motion/react";
import { InteractiveCanvas } from "../components/InteractiveCanvas";
import { cn } from "../lib/utils";

type DesktopTask = {
  id: string;
  keyword: string;
  engine: string;
  country: string;
  status: string;
  progress: number;
  resultsCount: number;
  limit: number;
  filters: string[];
  logs?: string[];
  createdAt?: string;
  error?: string;
  proxyId?: string;
};

type DesktopResult = {
  id: string;
  taskId: string;
  type: string;
  value: string;
  normalizedValue?: string;
  validationStatus?: string;
  validationScore?: number;
  source: string;
  foundAt: string;
};

type DesktopAccount = {
  id: string;
  username: string;
  email?: string;
  telegram_id?: string;
  plan?: string;
  plan_expires_at?: string | null;
  access_active?: boolean;
  balance?: number;
};

type DesktopProxy = {
  id: string;
  name: string;
  url: string;
  type: string;
  status: string;
  active?: boolean;
  lastCheck?: string;
  details?: Record<string, string>;
};

type DesktopSettingsState = {
  threads: number;
  timeoutSeconds: number;
  vlessAdapterUrl: string;
};

type TabId = "launch" | "tasks" | "results" | "proxies" | "account" | "settings";

const navItems: Array<{ id: TabId; label: string; icon: React.ElementType }> = [
  { id: "launch", label: "Запуск", icon: Play },
  { id: "tasks", label: "Очередь", icon: Activity },
  { id: "results", label: "Данные", icon: Database },
  { id: "proxies", label: "Прокси", icon: Network },
  { id: "account", label: "Акк", icon: UserRound },
  { id: "settings", label: "Настройки", icon: Settings2 },
];

const filters = [
  { id: "email", label: "Email", icon: Mail },
  { id: "phone", label: "Телефоны", icon: Radar },
  { id: "telegram", label: "Telegram", icon: Globe2 },
  { id: "whatsapp", label: "WhatsApp", icon: Zap },
  { id: "site", label: "Сайты", icon: Link2 },
];

const NO_PROXY = "__none__";

const panelMotion = {
  hidden: { opacity: 0, y: 18, scale: 0.985 },
  visible: { opacity: 1, y: 0, scale: 1 },
  exit: { opacity: 0, y: -12, scale: 0.99 },
};

const listMotion = {
  hidden: {},
  visible: { transition: { staggerChildren: 0.055 } },
};

const itemMotion = {
  hidden: { opacity: 0, y: 12 },
  visible: { opacity: 1, y: 0 },
};

function burstFromEvent(event: React.MouseEvent, type: "primary" | "normal" = "normal") {
  window.dispatchEvent(
    new CustomEvent("canvas-burst", {
      detail: { x: event.clientX, y: event.clientY, type },
    })
  );
}

function statusLabel(status: string) {
  const value = status.toLowerCase();
  if (value.includes("complete") || value.includes("done")) return "Завершено";
  if (value.includes("fail") || value.includes("error")) return "Ошибка";
  if (value.includes("queued") || value.includes("pending")) return "В очереди";
  if (value.includes("start")) return "Запуск";
  return "В работе";
}

function statusTone(status: string) {
  const label = statusLabel(status);
  if (label === "Завершено") return "border-emerald-300/20 bg-emerald-300/10 text-emerald-100";
  if (label === "Ошибка") return "border-rose-300/20 bg-rose-300/10 text-rose-100";
  if (label === "В очереди") return "border-white/10 bg-white/[0.04] text-zinc-400";
  return "border-sky-200/25 bg-sky-200/10 text-sky-100";
}

function resultTypeLabel(type: string) {
  if (type === "Phone") return "Телефон";
  if (type === "Site") return "Сайт";
  return type;
}

function validationTone(status?: string) {
  if (status === "valid") return "border-emerald-300/20 bg-emerald-300/10 text-emerald-100";
  if (status === "risky") return "border-amber-300/20 bg-amber-300/10 text-amber-100";
  if (status === "invalid") return "border-rose-300/20 bg-rose-300/10 text-rose-100";
  return "border-white/10 bg-white/[0.04] text-zinc-400";
}

function validationLabel(status?: string) {
  if (status === "valid") return "Валидный";
  if (status === "risky") return "Риск";
  if (status === "invalid") return "Невалидный";
  return "Не проверен";
}

function isPaidPlan(account: DesktopAccount | null) {
  return Boolean(account?.access_active);
}

function accessSummary(account: DesktopAccount | null) {
  if (!account?.plan) return "Бесплатно";
  if (account.plan === "forever") return "Бессрочно";
  if (account.plan === "ADMIN") return "Админ-доступ";
  if (account.plan_expires_at) {
    return `До ${new Date(account.plan_expires_at).toLocaleDateString("ru-RU")}`;
  }
  return "Не активирован";
}

function FieldLabel({ children }: { children: React.ReactNode }) {
  return <label className="mb-2 block text-[10px] font-black uppercase tracking-[0.24em] text-zinc-500">{children}</label>;
}

function LogoMark({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-3">
      <div className="flex h-12 w-12 items-center justify-center rounded-[20px] border border-white/10 bg-white/[0.045] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
        <Zap className="h-6 w-6 fill-white" />
      </div>
      {!compact && (
        <div>
          <p className="text-base font-black leading-none text-white">PARSER</p>
          <p className="mt-1 text-[10px] font-black uppercase tracking-[0.28em] text-sky-200">FRESKO CT</p>
        </div>
      )}
    </div>
  );
}

function SiteButton({
  children,
  onClick,
  variant = "dark",
  className,
  disabled,
}: {
  children: React.ReactNode;
  onClick?: () => void | Promise<void>;
  variant?: "light" | "dark" | "ghost";
  className?: string;
  disabled?: boolean;
}) {
  return (
    <motion.button
      whileTap={{ scale: 0.975 }}
      disabled={disabled}
      onClick={(event) => {
        burstFromEvent(event, variant === "light" ? "primary" : "normal");
        if (onClick) window.setTimeout(() => void onClick(), 180);
      }}
      className={cn(
        "inline-flex h-12 items-center justify-center gap-2 rounded-full border px-5 text-xs font-black uppercase tracking-[0.18em] transition-colors disabled:pointer-events-none disabled:opacity-55",
        variant === "light" && "border-white bg-white text-zinc-950 hover:bg-sky-100",
        variant === "dark" && "border-white/10 bg-white/[0.055] text-white hover:bg-white/[0.095]",
        variant === "ghost" && "border-transparent bg-transparent text-zinc-500 hover:text-white",
        className
      )}
    >
      {children}
    </motion.button>
  );
}

function TiltPanel({
  children,
  className,
  onClick,
}: {
  children: React.ReactNode;
  className?: string;
  onClick?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const glowX = useMotionValue(0);
  const glowY = useMotionValue(0);
  const smoothX = useSpring(x, { stiffness: 260, damping: 36 });
  const smoothY = useSpring(y, { stiffness: 260, damping: 36 });
  const rotateX = useTransform(smoothY, [-0.5, 0.5], ["7deg", "-7deg"]);
  const rotateY = useTransform(smoothX, [-0.5, 0.5], ["-7deg", "7deg"]);

  return (
    <motion.div
      ref={ref}
      variants={itemMotion}
      onClick={onClick}
      onMouseMove={(event) => {
        if (!ref.current) return;
        const rect = ref.current.getBoundingClientRect();
        const localX = event.clientX - rect.left;
        const localY = event.clientY - rect.top;
        x.set(localX / rect.width - 0.5);
        y.set(localY / rect.height - 0.5);
        glowX.set(localX);
        glowY.set(localY);
      }}
      onMouseLeave={() => {
        x.set(0);
        y.set(0);
      }}
      style={{ rotateX, rotateY, transformStyle: "preserve-3d" }}
      className={cn(
        "group relative overflow-hidden rounded-[28px] border border-white/[0.055] bg-white/[0.026] shadow-[0_18px_70px_rgba(0,0,0,0.32),inset_0_1px_0_rgba(255,255,255,0.075)] backdrop-blur-2xl",
        onClick && "cursor-pointer",
        className
      )}
    >
      <motion.div
        className="pointer-events-none absolute -inset-px opacity-0 transition duration-500 group-hover:opacity-100"
        style={{
          background: useMotionTemplate`radial-gradient(420px circle at ${glowX}px ${glowY}px, rgba(255,255,255,0.09), transparent 78%)`,
        }}
      />
      <div className="relative z-[2] h-full" style={{ transform: "translateZ(34px)" }}>
        {children}
      </div>
    </motion.div>
  );
}

function Metric({ label, value, detail, icon: Icon }: { label: string; value: string; detail: string; icon: React.ElementType }) {
  return (
    <TiltPanel className="p-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-[10px] font-black uppercase tracking-[0.24em] text-zinc-500">{label}</p>
          <p className="mt-3 text-2xl font-black leading-none text-white">{value}</p>
        </div>
        <motion.div
          animate={{ y: [0, -4, 0], opacity: [0.75, 1, 0.75] }}
          transition={{ duration: 3.2, repeat: Infinity, ease: "easeInOut" }}
          className="flex h-11 w-11 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.04] text-sky-100"
        >
          <Icon className="h-5 w-5" />
        </motion.div>
      </div>
      <p className="mt-4 text-sm leading-relaxed text-zinc-500">{detail}</p>
    </TiltPanel>
  );
}

function TaskRow({ task, active, onClick }: { task: DesktopTask; active: boolean; onClick: () => void }) {
  return (
    <motion.button
      variants={itemMotion}
      onClick={(event) => {
        burstFromEvent(event);
        window.setTimeout(onClick, 150);
      }}
      className={cn(
        "group w-full rounded-[24px] border p-4 text-left transition-all duration-300 active:scale-[0.99]",
        active ? "border-white/20 bg-white/[0.07]" : "border-white/[0.055] bg-white/[0.022] hover:bg-white/[0.05]"
      )}
    >
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className={cn("rounded-full border px-2 py-1 text-[10px] font-black uppercase tracking-[0.16em]", statusTone(task.status))}>{statusLabel(task.status)}</span>
            <span className="font-mono text-[10px] text-zinc-600">#{task.id.slice(0, 8)}</span>
          </div>
          <p className="mt-3 truncate text-sm font-black text-zinc-100">{task.keyword}</p>
          <p className="mt-1 text-xs text-zinc-500">{task.engine.toUpperCase()} / {task.country.toUpperCase()} / {task.filters.join(", ")}</p>
        </div>
        <div className="w-28 shrink-0">
          <div className="mb-2 flex items-center justify-between font-mono text-[10px] text-zinc-500">
            <span>{Math.min(100, task.progress || 0)}%</span>
            <span>{task.resultsCount || 0}</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-zinc-800">
            <motion.div className="h-full rounded-full bg-white" animate={{ width: `${Math.min(100, task.progress || 0)}%` }} />
          </div>
        </div>
      </div>
    </motion.button>
  );
}

function ShellBackdrop() {
  return (
    <>
      <InteractiveCanvas />
      <div className="pointer-events-none fixed inset-0 z-[0] bg-[radial-gradient(circle_at_50%_0%,rgba(255,255,255,0.09),transparent_32%),linear-gradient(180deg,#020203_0%,#090A10_48%,#020203_100%)]" />
      <div className="pointer-events-none fixed inset-0 z-[1] opacity-[0.035] bg-[linear-gradient(to_right,#fff_1px,transparent_1px),linear-gradient(to_bottom,#fff_1px,transparent_1px)] bg-[size:54px_54px]" />
      <div className="pointer-events-none fixed inset-0 z-[2] bg-[linear-gradient(180deg,transparent,rgba(0,0,0,0.28))]" />
    </>
  );
}

function AuthGate({ onAuthed }: { onAuthed: (account: DesktopAccount) => void }) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [login, setLogin] = useState("");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit() {
    setError("");
    setLoading(true);
    try {
      const endpoint = mode === "login" ? "/api/desktop/account/login" : "/api/desktop/account/register";
      const payload = mode === "login" ? { login, password } : { email, username, password };
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Не удалось войти");
      onAuthed(data.user);
    } catch (err: any) {
      setError(err.message || "Ошибка авторизации");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="relative min-h-[100dvh] overflow-hidden bg-[#020203] text-zinc-100">
      <ShellBackdrop />
      <div className="relative z-10 grid min-h-[100dvh] grid-cols-[1.08fr_0.92fr] max-lg:grid-cols-1">
        <section className="flex min-h-[100dvh] flex-col justify-between p-10 max-lg:min-h-0 max-md:p-5">
          <LogoMark />
          <div className="max-w-3xl py-14">
            <motion.div
              initial={{ opacity: 0, y: 18 }}
              animate={{ opacity: 1, y: 0 }}
              className="mb-7 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.055] px-4 py-2 text-xs font-black uppercase tracking-[0.18em] text-white"
            >
              <motion.span
                animate={{ scale: [1, 1.35, 1], opacity: [0.55, 1, 0.55] }}
                transition={{ duration: 1.8, repeat: Infinity }}
                className="h-2 w-2 rounded-full bg-sky-200"
              />
              Единый аккаунт сайта и программы
            </motion.div>
            <motion.h1
              initial={{ opacity: 0, y: 22 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.65, delay: 0.05 }}
              className="max-w-4xl text-6xl font-black uppercase leading-[0.9] text-white max-md:text-4xl"
            >
              Абсолютный контроль данных на ПК.
            </motion.h1>
            <motion.p
              initial={{ opacity: 0, y: 18 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.55, delay: 0.16 }}
              className="mt-7 max-w-2xl text-lg leading-relaxed text-zinc-400"
            >
              Войди в тот же аккаунт FRESKO, который используешь на сайте. Подписка, профиль и доступ синхронизируются с облаком, а парсер, очередь, прокси и результаты работают локально в desktop-приложении.
            </motion.p>
          </div>
          <div className="grid max-w-3xl grid-cols-3 gap-4 max-md:grid-cols-1">
            <Metric label="Движок" value="Local" detail="Очередь и парсер внутри приложения" icon={Cpu} />
            <Metric label="Аккаунт" value="Cloud" detail="Один логин для сайта и ПК" icon={ShieldCheck} />
            <Metric label="Сеть" value="VLESS" detail="Профили прокси уже в интерфейсе" icon={Network} />
          </div>
        </section>

        <section className="flex items-center justify-center border-l border-white/10 bg-white/[0.025] p-10 backdrop-blur-xl max-lg:border-l-0 max-md:p-5">
          <TiltPanel className="w-full max-w-md p-7">
            <div className="mb-7 flex rounded-full border border-white/10 bg-zinc-950/70 p-1">
              {(["login", "register"] as const).map((item) => (
                <button
                  key={item}
                  onClick={(event) => {
                    burstFromEvent(event);
                    window.setTimeout(() => setMode(item), 140);
                  }}
                  className={cn("relative h-12 flex-1 rounded-full text-sm font-black transition-colors", mode === item ? "text-zinc-950" : "text-zinc-500 hover:text-white")}
                >
                  {mode === item && <motion.span layoutId="auth-pill" className="absolute inset-0 rounded-full bg-white" />}
                  <span className="relative">{item === "login" ? "Вход" : "Регистрация"}</span>
                </button>
              ))}
            </div>

            <div className="space-y-4">
              {mode === "login" ? (
                <div>
                  <FieldLabel>Логин или email</FieldLabel>
                  <div className="relative">
                    <UserRound className="absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-600" />
                    <input value={login} onChange={(event) => setLogin(event.target.value)} className="h-[52px] w-full rounded-2xl border border-white/10 bg-zinc-950/80 pl-11 pr-4 text-sm outline-none transition-colors focus:border-white/35" placeholder="fresko" />
                  </div>
                </div>
              ) : (
                <>
                  <div>
                    <FieldLabel>Логин</FieldLabel>
                    <input value={username} onChange={(event) => setUsername(event.target.value)} className="h-[52px] w-full rounded-2xl border border-white/10 bg-zinc-950/80 px-4 text-sm outline-none transition-colors focus:border-white/35" placeholder="fresko" />
                  </div>
                  <div>
                    <FieldLabel>Email</FieldLabel>
                    <input value={email} onChange={(event) => setEmail(event.target.value)} className="h-[52px] w-full rounded-2xl border border-white/10 bg-zinc-950/80 px-4 text-sm outline-none transition-colors focus:border-white/35" placeholder="mail@example.com" />
                  </div>
                </>
              )}

              <div>
                <FieldLabel>Пароль</FieldLabel>
                <div className="relative">
                  <LockKeyhole className="absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-600" />
                  <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} className="h-[52px] w-full rounded-2xl border border-white/10 bg-zinc-950/80 pl-11 pr-4 text-sm outline-none transition-colors focus:border-white/35" placeholder="Введите пароль" />
                </div>
              </div>

              <AnimatePresence>
                {error && (
                  <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} className="rounded-2xl border border-rose-300/20 bg-rose-300/10 px-4 py-3 text-sm font-bold text-rose-100">
                    {error}
                  </motion.div>
                )}
              </AnimatePresence>

              <SiteButton onClick={submit} disabled={loading} variant="light" className="w-full">
                {loading ? <Loader2 className="h-5 w-5 animate-spin" /> : <KeyRound className="h-5 w-5" />}
                {mode === "login" ? "Войти в аккаунт" : "Создать аккаунт"}
              </SiteButton>
            </div>

            <div className="mt-6 rounded-2xl border border-white/10 bg-zinc-950/55 p-4 text-xs leading-relaxed text-zinc-500">
              Регистрация создаёт аккаунт на сайте FRESKO. Потом с этими же данными можно заходить в личный кабинет и desktop-приложение.
            </div>
          </TiltPanel>
        </section>
      </div>
    </div>
  );
}

function AccessClosed({
  account,
  onLogout,
}: {
  account: DesktopAccount;
  onLogout: () => void | Promise<void>;
}) {
  return (
    <div className="relative min-h-[100dvh] overflow-hidden bg-[#020203] text-zinc-100">
      <ShellBackdrop />
      <div className="relative z-10 flex min-h-[100dvh] items-center justify-center p-6">
        <TiltPanel className="w-full max-w-3xl p-8 md:p-10">
          <div className="flex items-start justify-between gap-6 max-md:flex-col">
            <LogoMark compact />
            <div className="rounded-full border border-amber-300/20 bg-amber-300/10 px-3 py-2 text-[10px] font-black uppercase tracking-[0.18em] text-amber-100">
              Доступ закрыт
            </div>
          </div>

          <div className="mt-10 max-w-2xl">
            <p className="text-[10px] font-black uppercase tracking-[0.28em] text-sky-200">Desktop Access</p>
            <h1 className="mt-4 text-4xl font-black uppercase leading-[0.95] text-white max-md:text-3xl">
              Доступ к приложению закрыт.
            </h1>
            <p className="mt-5 text-base leading-relaxed text-zinc-400">
              Аккаунт <span className="font-black text-white">{account.username}</span> не имеет активной подписки.
              Для покупки доступа к приложению обратись к разработчику.
            </p>
          </div>

          <div className="mt-8 grid grid-cols-3 gap-4 max-md:grid-cols-1">
            <Metric label="Аккаунт" value={account.username} detail={account.email || "Email не указан"} icon={UserRound} />
            <Metric label="Тариф" value={account.plan || "FREE"} detail={accessSummary(account)} icon={ShieldCheck} />
            <Metric label="Telegram" value={account.telegram_id ? "Есть" : "Нет"} detail="Связь с профилем сайта" icon={Globe2} />
          </div>

          <div className="mt-8 flex flex-wrap gap-3">
            <SiteButton
              onClick={() => {
                window.open("https://t.me/Fresko_CT", "_blank", "noopener,noreferrer");
              }}
              variant="light"
            >
              <ExternalLink className="h-4 w-4" />
              Связаться с разработчиком
            </SiteButton>
            <SiteButton
              onClick={() => {
                window.open("https://fresko.top", "_blank", "noopener,noreferrer");
              }}
              variant="dark"
            >
              <Globe2 className="h-4 w-4" />
              Открыть сайт
            </SiteButton>
            <SiteButton onClick={onLogout} variant="ghost">
              <LogOut className="h-4 w-4" />
              Выйти
            </SiteButton>
          </div>
        </TiltPanel>
      </div>
    </div>
  );
}

export function DesktopApp() {
  const [tab, setTab] = useState<TabId>("launch");
  const [account, setAccount] = useState<DesktopAccount | null>(null);
  const [accountLoading, setAccountLoading] = useState(true);
  const [tasks, setTasks] = useState<DesktopTask[]>([]);
  const [results, setResults] = useState<DesktopResult[]>([]);
  const [proxies, setProxies] = useState<DesktopProxy[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState("");
  const [keyword, setKeyword] = useState("site:example.com contact email");
  const [engine, setEngine] = useState("google");
  const [country, setCountry] = useState("ru");
  const [limit, setLimit] = useState(40);
  const [selectedFilters, setSelectedFilters] = useState(["email", "phone"]);
  const [selectedProxyId, setSelectedProxyId] = useState("");
  const [proxyName, setProxyName] = useState("");
  const [proxyUrl, setProxyUrl] = useState("");
  const [threads, setThreads] = useState(5);
  const [timeout, setTimeoutValue] = useState(15);
  const [adapterUrl, setAdapterUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const settingsDirtyRef = useRef(false);
  const accountRef = useRef<DesktopAccount | null>(null);
  const lastAccountRefreshRef = useRef(0);

  const selectedTask = useMemo(() => tasks.find((task) => task.id === selectedTaskId) || tasks[0], [selectedTaskId, tasks]);
  const activeProxy = useMemo(() => {
    if (selectedProxyId === NO_PROXY) return null;
    return proxies.find((proxy) => proxy.id === selectedProxyId) || proxies.find((proxy) => proxy.active) || null;
  }, [selectedProxyId, proxies]);
  const completedCount = tasks.filter((task) => statusLabel(task.status) === "Завершено").length;
  const runningCount = tasks.filter((task) => ["В работе", "Запуск"].includes(statusLabel(task.status))).length;
  const totalResults = results.length || tasks.reduce((sum, task) => sum + (task.resultsCount || 0), 0);
  const resultGroups = useMemo(() => {
    const taskById = new Map(tasks.map((task) => [task.id, task]));
    const grouped = new Map<string, DesktopResult[]>();
    results.forEach((result) => {
      const bucket = grouped.get(result.taskId) || [];
      bucket.push(result);
      grouped.set(result.taskId, bucket);
    });
    return Array.from(grouped.entries()).map(([taskId, items]) => ({
      taskId,
      task: taskById.get(taskId),
      items,
    }));
  }, [results, tasks]);

  function markSettingsDirty() {
    settingsDirtyRef.current = true;
  }

  function applyAccount(nextAccount: DesktopAccount | null) {
    accountRef.current = nextAccount;
    setAccount(nextAccount);
  }

  async function refreshAll() {
    const shouldRefreshAccount =
      !accountRef.current || Date.now() - lastAccountRefreshRef.current > 30000;

    if (shouldRefreshAccount) {
      const accountRes = await fetch("/api/desktop/account");
      lastAccountRefreshRef.current = Date.now();
      if (accountRes.ok) {
        const data = await accountRes.json();
        const nextAccount = data.user || null;
        applyAccount(nextAccount);
        if (!nextAccount || !nextAccount.access_active) {
          setTasks([]);
          setResults([]);
          setProxies([]);
          setSelectedTaskId("");
          return;
        }
      } else if (!accountRef.current) {
        applyAccount(null);
        setTasks([]);
        setResults([]);
        setProxies([]);
        setSelectedTaskId("");
        return;
      }
    }

    const [tasksRes, resultsRes, proxiesRes, settingsRes] = await Promise.all([
      fetch("/api/desktop/tasks"),
      fetch("/api/desktop/results"),
      fetch("/api/desktop/proxies"),
      fetch("/api/desktop/settings"),
    ]);

    if (tasksRes.ok) {
      const data = await tasksRes.json();
      setTasks(data);
      if (!selectedTaskId && data[0]) setSelectedTaskId(data[0].id);
    }
    if (resultsRes.ok) setResults(await resultsRes.json());
    if (proxiesRes.ok) {
      const data = await proxiesRes.json();
      setProxies(data);
      const active = data.find((proxy: DesktopProxy) => proxy.active);
      setSelectedProxyId((current) => {
        if (current === NO_PROXY) return current;
        if (current && data.some((proxy: DesktopProxy) => proxy.id === current)) return current;
        return active?.id || NO_PROXY;
      });
    }
    if (settingsRes.ok) {
      const data: DesktopSettingsState = await settingsRes.json();
      if (!settingsDirtyRef.current) {
        setThreads(data.threads);
        setTimeoutValue(data.timeoutSeconds);
        setAdapterUrl(data.vlessAdapterUrl || "");
      }
    }
  }

  useEffect(() => {
    refreshAll().finally(() => setAccountLoading(false));
    const interval = window.setInterval(() => refreshAll().catch(() => undefined), 1800);
    return () => window.clearInterval(interval);
  }, []);

  async function startTask() {
    if (!account) {
      setMessage("Сначала войди в аккаунт FRESKO.");
      setTab("account");
      return;
    }
    if (!account.access_active) {
      setMessage("Нужна активная подписка в облачном кабинете.");
      setTab("account");
      return;
    }
    if (!keyword.trim()) {
      setMessage("Введи запрос, URL или поисковый оператор.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/desktop/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          keyword,
          engine,
          country,
          limit,
          filters: selectedFilters,
          proxyId: selectedProxyId === NO_PROXY ? null : selectedProxyId || activeProxy?.id || null,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Не удалось запустить задачу");
      setSelectedTaskId(data.taskId);
      setTab("tasks");
      await refreshAll();
    } catch (err: any) {
      setMessage(err.message || "Не удалось запустить задачу");
    } finally {
      setBusy(false);
    }
  }

  async function addProxy() {
    setMessage("");
    try {
      const response = await fetch("/api/desktop/proxies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: proxyName, url: proxyUrl }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Не удалось добавить прокси");
      setProxyName("");
      setProxyUrl("");
      setSelectedProxyId(data.id);
      await refreshAll();
    } catch (err: any) {
      setMessage(err.message || "Не удалось добавить прокси");
    }
  }

  async function proxyAction(id: string, action: "select" | "test" | "delete") {
    if (action === "delete") {
      await fetch(`/api/desktop/proxies/${id}`, { method: "DELETE" });
    } else {
      await fetch(`/api/desktop/proxies/${id}/${action}`, { method: "POST" });
      if (action === "select") setSelectedProxyId(id);
    }
    await refreshAll();
  }

  async function clearProxySelection() {
    setSelectedProxyId(NO_PROXY);
    await fetch("/api/desktop/proxies/clear", { method: "POST" });
    await refreshAll();
  }

  async function clearResults(taskId?: string) {
    const label = taskId ? "результаты этой задачи" : "все результаты";
    if (!window.confirm(`Удалить ${label}?`)) return;
    await fetch(`/api/desktop/results${taskId ? `?taskId=${encodeURIComponent(taskId)}` : ""}`, { method: "DELETE" });
    await refreshAll();
  }

  async function deleteResult(resultId: string) {
    await fetch(`/api/desktop/results/${resultId}`, { method: "DELETE" });
    await refreshAll();
  }

  async function deleteTask(taskId: string) {
    if (!window.confirm("Удалить задачу вместе с результатами?")) return;
    await fetch(`/api/desktop/tasks/${taskId}`, { method: "DELETE" });
    setSelectedTaskId((current) => (current === taskId ? "" : current));
    await refreshAll();
  }

  async function logout() {
    await fetch("/api/desktop/account/logout", { method: "POST" });
    applyAccount(null);
    setTab("account");
  }

  async function saveSettings() {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/desktop/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ threads, timeoutSeconds: timeout, vlessAdapterUrl: adapterUrl }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Не удалось сохранить настройки");
      settingsDirtyRef.current = false;
      if (data.settings) {
        setThreads(data.settings.threads);
        setTimeoutValue(data.settings.timeoutSeconds);
        setAdapterUrl(data.settings.vlessAdapterUrl || "");
      }
      setMessage("Настройки сохранены.");
      await refreshAll();
    } catch (err: any) {
      setMessage(err.message || "Не удалось сохранить настройки");
    } finally {
      setBusy(false);
    }
  }

  function toggleFilter(id: string) {
    setSelectedFilters((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  }

  function navigate(nextTab: TabId) {
    setTab(nextTab);
  }

  if (accountLoading) {
    return (
      <div className="relative flex min-h-[100dvh] items-center justify-center overflow-hidden bg-[#020203] text-zinc-100">
        <ShellBackdrop />
        <div className="relative z-10 flex items-center gap-3 rounded-full border border-white/10 bg-white/[0.055] px-6 py-4 text-sm font-black uppercase tracking-[0.16em]">
          <Loader2 className="h-5 w-5 animate-spin text-sky-100" />
          Проверяем аккаунт и локальный движок
        </div>
      </div>
    );
  }

  if (!account) {
    return <AuthGate onAuthed={(user) => { applyAccount(user); setTab("launch"); refreshAll().catch(() => undefined); }} />;
  }

  if (!account.access_active) {
    return <AccessClosed account={account} onLogout={logout} />;
  }

  return (
    <div className="relative min-h-[100dvh] overflow-hidden bg-[#020203] text-zinc-100 font-sans">
      <ShellBackdrop />

      <header className="fixed left-0 right-0 top-0 z-30 border-b border-white/10 bg-[#050507]/75 backdrop-blur-xl">
        <div className="mx-auto flex h-20 max-w-[1500px] items-center justify-between gap-6 px-8 max-md:px-4">
          <LogoMark />

          <nav className="hidden items-center gap-1 rounded-full border border-white/10 bg-white/[0.045] p-1 md:flex">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={(event) => {
                    burstFromEvent(event, active ? "normal" : "primary");
                    window.setTimeout(() => navigate(item.id), active ? 0 : 160);
                  }}
                  className={cn("relative flex h-11 items-center gap-2 rounded-full px-4 text-xs font-black uppercase tracking-[0.12em] transition-colors", active ? "text-zinc-950" : "text-zinc-500 hover:text-white")}
                >
                  {active && <motion.span layoutId="desktop-nav-pill" className="absolute inset-0 rounded-full bg-white" transition={{ type: "spring", stiffness: 360, damping: 32 }} />}
                  <Icon className="relative h-4 w-4" />
                  <span className="relative">{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-3">
            <div className="hidden text-right sm:block">
              <p className="text-sm font-black text-white">{account.username}</p>
              <p className={cn("text-[10px] font-black uppercase tracking-[0.2em]", isPaidPlan(account) ? "text-emerald-200" : "text-amber-200")}>{account.plan || "FREE"}</p>
            </div>
            <SiteButton onClick={logout} variant="dark" className="px-4">
              <LogOut className="h-4 w-4" />
            </SiteButton>
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-[1500px] px-8 pb-8 pt-28 max-md:px-4">
        <div className="mb-7 grid grid-cols-[minmax(0,1fr)_390px] items-end gap-6 max-xl:grid-cols-1">
          <div>
            <p className="text-[10px] font-black uppercase tracking-[0.32em] text-sky-200">PARSER DESKTOP</p>
            <h1 className="mt-3 max-w-5xl text-5xl font-black uppercase leading-[0.92] text-white max-md:text-3xl">
              Тот же FRESKO, только как рабочий инструмент.
            </h1>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-[22px] border border-white/10 bg-white/[0.035] p-4">
              <p className="font-mono text-xl font-black text-white">{tasks.length}</p>
              <p className="mt-1 text-[10px] uppercase tracking-[0.18em] text-zinc-500">задач</p>
            </div>
            <div className="rounded-[22px] border border-white/10 bg-white/[0.035] p-4">
              <p className="font-mono text-xl font-black text-white">{totalResults}</p>
              <p className="mt-1 text-[10px] uppercase tracking-[0.18em] text-zinc-500">контактов</p>
            </div>
            <div className="rounded-[22px] border border-white/10 bg-white/[0.035] p-4">
              <p className="font-mono text-xl font-black text-white">{proxies.length}</p>
              <p className="mt-1 text-[10px] uppercase tracking-[0.18em] text-zinc-500">прокси</p>
            </div>
          </div>
        </div>

        <div className="grid h-[calc(100dvh-210px)] min-h-[680px] grid-cols-[minmax(0,1fr)_390px] gap-6 max-xl:h-auto max-xl:grid-cols-1">
          <section className="min-w-0 overflow-y-auto pr-1">
            <AnimatePresence mode="wait">
              {tab === "launch" && (
                <motion.div key="launch" variants={panelMotion} initial="hidden" animate="visible" exit="exit" transition={{ duration: 0.28 }} className="grid grid-cols-[1.22fr_0.78fr] gap-6 max-lg:grid-cols-1">
                  <TiltPanel className="p-7">
                    <div className="mb-7 flex items-start justify-between gap-6">
                      <div>
                        <p className="text-[10px] font-black uppercase tracking-[0.28em] text-sky-200">Новая задача</p>
                        <h2 className="mt-3 max-w-2xl text-4xl font-black leading-tight text-white max-md:text-3xl">
                          Запрос, фильтры, прокси и запуск в один клик.
                        </h2>
                      </div>
                      <FileSearch className="mt-1 h-8 w-8 text-white/70" />
                    </div>

                    <div className="space-y-5">
                      <div>
                        <FieldLabel>Запрос / URL / поисковый оператор</FieldLabel>
                        <textarea value={keyword} onChange={(event) => setKeyword(event.target.value)} rows={5} className="w-full resize-none rounded-[22px] border border-white/10 bg-zinc-950/78 px-4 py-4 text-sm text-zinc-100 outline-none transition-colors placeholder:text-zinc-700 focus:border-white/35" placeholder="site:domain.com contact email" />
                      </div>

                      <div className="grid grid-cols-4 gap-3 max-md:grid-cols-2">
                        <div>
                          <FieldLabel>Движок</FieldLabel>
                          <select value={engine} onChange={(event) => setEngine(event.target.value)} className="h-12 w-full rounded-2xl border border-white/10 bg-zinc-950 px-4 text-sm font-bold outline-none focus:border-white/35">
                            <option value="google">Google</option>
                            <option value="duckduckgo">DuckDuckGo</option>
                          </select>
                        </div>
                        <div>
                          <FieldLabel>Гео</FieldLabel>
                          <select value={country} onChange={(event) => setCountry(event.target.value)} className="h-12 w-full rounded-2xl border border-white/10 bg-zinc-950 px-4 text-sm font-bold outline-none focus:border-white/35">
                            <option value="ru">RU</option>
                            <option value="us">US</option>
                            <option value="de">DE</option>
                            <option value="kz">KZ</option>
                            <option value="all">ALL</option>
                          </select>
                        </div>
                        <div>
                          <FieldLabel>Лимит</FieldLabel>
                          <input value={limit} onChange={(event) => setLimit(Number(event.target.value))} min={1} max={500} type="number" className="h-12 w-full rounded-2xl border border-white/10 bg-zinc-950 px-4 text-sm font-bold outline-none focus:border-white/35" />
                        </div>
                        <div>
                          <FieldLabel>Прокси</FieldLabel>
                          <select value={selectedProxyId || activeProxy?.id || NO_PROXY} onChange={(event) => setSelectedProxyId(event.target.value)} className="h-12 w-full rounded-2xl border border-white/10 bg-zinc-950 px-4 text-sm font-bold outline-none focus:border-white/35">
                            <option value={NO_PROXY}>Без прокси</option>
                            {proxies.map((proxy) => <option key={proxy.id} value={proxy.id}>{proxy.name}</option>)}
                          </select>
                        </div>
                      </div>

                      <div>
                        <FieldLabel>Что доставать</FieldLabel>
                        <div className="grid grid-cols-5 gap-3 max-lg:grid-cols-3 max-md:grid-cols-2">
                          {filters.map((filter) => {
                            const Icon = filter.icon;
                            const active = selectedFilters.includes(filter.id);
                            return (
                              <button
                                key={filter.id}
                                onClick={(event) => {
                                  burstFromEvent(event);
                                  window.setTimeout(() => toggleFilter(filter.id), 120);
                                }}
                                className={cn("flex h-20 flex-col items-center justify-center gap-2 rounded-[22px] border text-xs font-black transition-all active:scale-[0.98]", active ? "border-white/25 bg-white/[0.09] text-white" : "border-white/10 bg-zinc-950/62 text-zinc-500 hover:text-zinc-200")}
                              >
                                <Icon className="h-4 w-4" /> {filter.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <AnimatePresence>
                        {message && <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} className="rounded-2xl border border-amber-300/20 bg-amber-300/10 px-4 py-3 text-sm font-bold text-amber-100">{message}</motion.div>}
                      </AnimatePresence>

                      <SiteButton onClick={startTask} disabled={busy} variant="light" className="w-full">
                        {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Play className="h-5 w-5 fill-zinc-950" />}
                        Запустить задачу
                      </SiteButton>
                    </div>
                  </TiltPanel>

                  <motion.div variants={listMotion} initial="hidden" animate="visible" className="grid gap-4">
                    <Metric label="Очередь" value={`${tasks.length}`} detail={`${runningCount} сейчас в работе, ${completedCount} завершено`} icon={Activity} />
                    <Metric label="Контакты" value={`${totalResults}`} detail="Найдено в локальной сессии" icon={Database} />
                    <Metric label="Прокси" value={`${proxies.length}`} detail={activeProxy ? `Активен: ${activeProxy.name}` : "Можно работать напрямую"} icon={Network} />
                    <TiltPanel className={cn("p-5", isPaidPlan(account) ? "border-emerald-300/18 bg-emerald-300/[0.05]" : "border-amber-300/18 bg-amber-300/[0.05]")}>
                      <div className="flex items-start gap-4">
                        <ShieldCheck className={cn("mt-1 h-5 w-5 shrink-0", isPaidPlan(account) ? "text-emerald-200" : "text-amber-200")} />
                        <div>
                          <p className="text-sm font-black text-white">Доступ: {account.plan || "FREE"}</p>
                          <p className="mt-2 text-sm leading-relaxed text-zinc-400">{accessSummary(account)}. После изменения тарифа на сайте нажми синхронизацию сверху.</p>
                        </div>
                      </div>
                    </TiltPanel>
                  </motion.div>
                </motion.div>
              )}

              {tab === "tasks" && (
                <motion.div key="tasks" variants={panelMotion} initial="hidden" animate="visible" exit="exit" className="space-y-5">
                  <div className="flex items-end justify-between gap-4">
                    <div>
                      <p className="text-[10px] font-black uppercase tracking-[0.28em] text-sky-200">Очередь</p>
                      <h2 className="mt-2 text-4xl font-black uppercase text-white">Задачи парсинга</h2>
                    </div>
                    <SiteButton onClick={() => setTab("launch")} variant="dark"><Play className="h-4 w-4" /> Новая</SiteButton>
                  </div>
                  <motion.div variants={listMotion} initial="hidden" animate="visible" className="space-y-3">
                    {tasks.length === 0 ? (
                      <TiltPanel className="flex h-80 flex-col items-center justify-center p-8 text-center">
                        <Terminal className="h-10 w-10 text-zinc-600" />
                        <p className="mt-4 text-lg font-black text-white">Очередь пустая</p>
                        <p className="mt-2 max-w-sm text-sm text-zinc-500">Запусти первую задачу, и здесь появится прогресс, статус и журнал выполнения.</p>
                      </TiltPanel>
                    ) : tasks.map((task) => <TaskRow key={task.id} task={task} active={selectedTask?.id === task.id} onClick={() => setSelectedTaskId(task.id)} />)}
                  </motion.div>
                </motion.div>
              )}

              {tab === "results" && (
                <motion.div key="results" variants={panelMotion} initial="hidden" animate="visible" exit="exit" className="space-y-5">
                  <div className="flex items-end justify-between gap-4">
                    <div>
                      <p className="text-[10px] font-black uppercase tracking-[0.28em] text-sky-200">Данные</p>
                      <h2 className="mt-2 text-4xl font-black uppercase text-white">Результаты</h2>
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <button onClick={() => clearResults()} disabled={results.length === 0} className="inline-flex h-12 items-center gap-2 rounded-full border border-rose-300/15 bg-rose-300/8 px-5 text-xs font-black uppercase tracking-[0.16em] text-rose-100 transition-colors hover:bg-rose-300/12 disabled:cursor-not-allowed disabled:opacity-45"><Trash2 className="h-4 w-4" /> Очистить</button>
                      <a href="/api/desktop/results/export" className="inline-flex h-12 items-center gap-2 rounded-full bg-white px-5 text-xs font-black uppercase tracking-[0.16em] text-zinc-950 transition-colors hover:bg-sky-100"><Download className="h-4 w-4" /> CSV</a>
                    </div>
                  </div>
                  {resultGroups.length === 0 ? (
                    <TiltPanel className="flex h-80 flex-col items-center justify-center p-8 text-center">
                      <Database className="h-10 w-10 text-zinc-600" />
                      <p className="mt-4 text-lg font-black text-white">Пока нет результатов</p>
                      <p className="mt-2 max-w-sm text-sm text-zinc-500">Каждый запрос появится отдельным блоком, чтобы данные не смешивались.</p>
                    </TiltPanel>
                  ) : resultGroups.map((group) => (
                    <TiltPanel key={group.taskId} className="overflow-hidden">
                      <div className="flex items-start justify-between gap-4 border-b border-white/10 px-5 py-4 max-md:flex-col">
                        <div className="min-w-0">
                          <p className="line-clamp-2 text-sm font-black text-white">{group.task?.keyword || "Удаленная задача"}</p>
                          <p className="mt-1 text-[10px] font-black uppercase tracking-[0.16em] text-zinc-500">{group.items.length} результатов · {group.task ? statusLabel(group.task.status) : "архив"}</p>
                        </div>
                        <div className="flex shrink-0 flex-wrap gap-2">
                          <a href={`/api/desktop/results/export?taskId=${group.taskId}`} className="inline-flex h-10 items-center gap-2 rounded-full border border-white/10 bg-white/[0.055] px-4 text-[10px] font-black uppercase tracking-[0.14em] text-zinc-200 hover:bg-white/[0.09]"><Download className="h-4 w-4" /> CSV</a>
                          <button onClick={() => clearResults(group.taskId)} className="inline-flex h-10 items-center gap-2 rounded-full border border-rose-300/15 bg-rose-300/8 px-4 text-[10px] font-black uppercase tracking-[0.14em] text-rose-100 hover:bg-rose-300/12"><Trash2 className="h-4 w-4" /> Очистить</button>
                          {group.task && <button onClick={() => deleteTask(group.taskId)} className="inline-flex h-10 items-center gap-2 rounded-full border border-white/10 bg-white/[0.035] px-4 text-[10px] font-black uppercase tracking-[0.14em] text-zinc-300 hover:bg-white/[0.07]">Задача</button>}
                        </div>
                      </div>
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-white/10 text-[10px] uppercase tracking-[0.18em] text-zinc-500">
                          <tr><th className="px-5 py-4">Тип</th><th className="px-5 py-4">Значение</th><th className="px-5 py-4">Валидация</th><th className="px-5 py-4">Источник</th><th className="px-5 py-4">Дата</th><th className="px-5 py-4"></th></tr>
                        </thead>
                        <tbody>
                          {group.items.map((result) => (
                            <tr key={result.id} className="border-b border-white/5 transition-colors hover:bg-white/[0.025]">
                              <td className="px-5 py-4 font-black text-sky-100">{resultTypeLabel(result.type)}</td>
                              <td className="px-5 py-4 font-mono text-zinc-100">
                                <div>{result.normalizedValue || result.value}</div>
                                {result.normalizedValue && result.normalizedValue !== result.value && (
                                  <div className="mt-1 text-[10px] text-zinc-600">{result.value}</div>
                                )}
                              </td>
                              <td className="px-5 py-4">
                                <span className={cn("inline-flex rounded-full border px-2 py-1 text-[10px] font-black uppercase tracking-[0.14em]", validationTone(result.validationStatus))}>
                                  {validationLabel(result.validationStatus)} · {result.validationScore || 0}
                                </span>
                              </td>
                              <td className="max-w-[300px] truncate px-5 py-4 text-zinc-500">{result.source}</td>
                              <td className="px-5 py-4 text-zinc-500">{result.foundAt}</td>
                              <td className="px-5 py-4 text-right"><button onClick={() => deleteResult(result.id)} title="Удалить строку" className="rounded-xl border border-rose-300/15 bg-rose-300/8 p-2 text-rose-200 hover:bg-rose-300/12"><Trash2 className="h-4 w-4" /></button></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </TiltPanel>
                  ))}
                </motion.div>
              )}

              {tab === "proxies" && (
                <motion.div key="proxies" variants={panelMotion} initial="hidden" animate="visible" exit="exit" className="space-y-5">
                  <div>
                    <p className="text-[10px] font-black uppercase tracking-[0.28em] text-sky-200">Сеть</p>
                    <h2 className="mt-2 text-4xl font-black uppercase text-white">Прокси и VLESS</h2>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <button onClick={clearProxySelection} className={cn("inline-flex h-11 items-center gap-2 rounded-full border px-4 text-xs font-black uppercase tracking-[0.14em] transition-colors", activeProxy ? "border-white/10 bg-white/[0.045] text-zinc-300 hover:bg-white/[0.08]" : "border-emerald-300/20 bg-emerald-300/10 text-emerald-100")}>
                        <Wifi className="h-4 w-4" /> Без прокси
                      </button>
                      {activeProxy && (
                        <span className="inline-flex h-11 items-center rounded-full border border-white/10 bg-zinc-950/55 px-4 text-xs font-bold text-zinc-400">Сейчас: {activeProxy.name}</span>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-[0.82fr_1.18fr] gap-6 max-lg:grid-cols-1">
                    <TiltPanel className="p-6">
                      <p className="text-lg font-black text-white">Добавить профиль</p>
                      <p className="mt-2 text-sm leading-relaxed text-zinc-500">VLESS уже сохраняется и выбирается в задачах. Для реального VLESS-туннеля следующим шагом подключим локальный sing-box/xray adapter.</p>
                      <div className="mt-5 space-y-4">
                        <div><FieldLabel>Название</FieldLabel><input value={proxyName} onChange={(event) => setProxyName(event.target.value)} className="h-12 w-full rounded-2xl border border-white/10 bg-zinc-950 px-4 text-sm outline-none focus:border-white/35" placeholder="Main VLESS" /></div>
                        <div><FieldLabel>Ссылка</FieldLabel><textarea value={proxyUrl} onChange={(event) => setProxyUrl(event.target.value)} rows={5} className="w-full resize-none rounded-2xl border border-white/10 bg-zinc-950 px-4 py-3 font-mono text-xs outline-none focus:border-white/35" placeholder="vless://... или socks5://127.0.0.1:1080" /></div>
                        <SiteButton onClick={addProxy} variant="light" className="w-full"><Link2 className="h-4 w-4" /> Сохранить</SiteButton>
                      </div>
                    </TiltPanel>

                    <motion.div variants={listMotion} initial="hidden" animate="visible" className="space-y-3">
                      {proxies.length === 0 ? (
                        <TiltPanel className="flex min-h-[360px] flex-col items-center justify-center p-8 text-center">
                          <Wifi className="h-10 w-10 text-zinc-600" />
                          <p className="mt-4 text-lg font-black text-white">Прокси не добавлены</p>
                          <p className="mt-2 max-w-sm text-sm text-zinc-500">Добавь VLESS или SOCKS/HTTP профиль, чтобы выбирать его при запуске задачи.</p>
                        </TiltPanel>
                      ) : proxies.map((proxy) => (
                        <motion.div key={proxy.id} variants={itemMotion} className={cn("rounded-[26px] border p-5", proxy.active ? "border-white/20 bg-white/[0.07]" : "border-white/[0.055] bg-white/[0.025]")}>
                          <div className="flex items-start justify-between gap-4">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="rounded-full border border-white/10 bg-zinc-950 px-2 py-1 text-[10px] font-black uppercase tracking-[0.16em] text-zinc-400">{proxy.type}</span>
                                {proxy.active && <span className="rounded-full border border-emerald-300/20 bg-emerald-300/10 px-2 py-1 text-[10px] font-black uppercase tracking-[0.16em] text-emerald-100">Активен</span>}
                              </div>
                              <p className="mt-3 text-base font-black text-white">{proxy.name}</p>
                              <p className="mt-1 truncate font-mono text-xs text-zinc-500">{proxy.url}</p>
                              <p className="mt-3 text-xs text-zinc-500">Статус: {proxy.status === "needs-adapter" ? "нужен VLESS adapter" : proxy.status}</p>
                            </div>
                            <div className="flex shrink-0 gap-2">
                              <button title="Выбрать" onClick={() => proxyAction(proxy.id, "select")} className="rounded-xl border border-white/10 bg-white/[0.035] p-3 text-zinc-300 hover:bg-white/[0.07]"><CircleDot className="h-4 w-4" /></button>
                              <button title="Проверить" onClick={() => proxyAction(proxy.id, "test")} className="rounded-xl border border-white/10 bg-white/[0.035] p-3 text-zinc-300 hover:bg-white/[0.07]"><Gauge className="h-4 w-4" /></button>
                              <button title="Удалить" onClick={() => proxyAction(proxy.id, "delete")} className="rounded-xl border border-rose-300/15 bg-rose-300/8 p-3 text-rose-200 hover:bg-rose-300/12"><Trash2 className="h-4 w-4" /></button>
                            </div>
                          </div>
                        </motion.div>
                      ))}
                    </motion.div>
                  </div>
                </motion.div>
              )}

              {tab === "account" && (
                <motion.div key="account" variants={panelMotion} initial="hidden" animate="visible" exit="exit" className="space-y-5">
                  <TiltPanel className="p-8">
                    <div className="flex items-start justify-between gap-8 max-md:flex-col">
                      <div>
                        <p className="text-[10px] font-black uppercase tracking-[0.28em] text-sky-200">Профиль</p>
                        <h2 className="mt-3 text-5xl font-black uppercase text-white max-md:text-3xl">{account.username}</h2>
                        <p className="mt-2 text-zinc-500">{account.email || "Email не указан"}</p>
                      </div>
                      <div className="rounded-[26px] border border-white/10 bg-zinc-950/65 p-5 text-right">
                        <p className="text-[10px] font-black uppercase tracking-[0.2em] text-zinc-500">Тариф</p>
                        <p className={cn("mt-2 text-2xl font-black", isPaidPlan(account) ? "text-emerald-200" : "text-amber-200")}>{account.plan || "FREE"}</p>
                        <p className="mt-1 text-xs text-zinc-500">{accessSummary(account)}</p>
                        <p className="mt-1 font-mono text-xs text-zinc-500">Баланс: {account.balance ?? 0}</p>
                      </div>
                    </div>
                  </TiltPanel>
                  <div className="grid grid-cols-3 gap-4 max-md:grid-cols-1">
                    <Metric label="ID" value={account.id.slice(0, 8)} detail="Облачный аккаунт FRESKO" icon={KeyRound} />
                    <Metric label="Telegram" value={account.telegram_id ? "Есть" : "Нет"} detail="Привязка делается на сайте" icon={ShieldCheck} />
                    <Metric label="Доступ" value={isPaidPlan(account) ? "Активен" : "Free"} detail={accessSummary(account)} icon={Eye} />
                  </div>
                </motion.div>
              )}

              {tab === "settings" && (
                <motion.div key="settings" variants={panelMotion} initial="hidden" animate="visible" exit="exit" className="space-y-5">
                  <div>
                    <p className="text-[10px] font-black uppercase tracking-[0.28em] text-sky-200">Параметры</p>
                    <h2 className="mt-2 text-4xl font-black uppercase text-white">Настройки движка</h2>
                  </div>
                  <div className="grid grid-cols-2 gap-5 max-lg:grid-cols-1">
                    <TiltPanel className="p-6">
                      <SlidersHorizontal className="h-6 w-6 text-sky-100" />
                      <p className="mt-5 text-lg font-black text-white">Производительность</p>
                      <div className="mt-5 space-y-4">
                        <div><FieldLabel>Потоки</FieldLabel><input type="number" min={1} max={12} value={threads} onChange={(event) => { markSettingsDirty(); setThreads(Number(event.target.value)); }} className="h-12 w-full rounded-2xl border border-white/10 bg-zinc-950 px-4 text-sm outline-none focus:border-white/35" /></div>
                        <div><FieldLabel>Таймаут страницы, сек</FieldLabel><input type="number" min={5} max={120} value={timeout} onChange={(event) => { markSettingsDirty(); setTimeoutValue(Number(event.target.value)); }} className="h-12 w-full rounded-2xl border border-white/10 bg-zinc-950 px-4 text-sm outline-none focus:border-white/35" /></div>
                        <div><FieldLabel>VLESS adapter URL</FieldLabel><input value={adapterUrl} onChange={(event) => { markSettingsDirty(); setAdapterUrl(event.target.value); }} className="h-12 w-full rounded-2xl border border-white/10 bg-zinc-950 px-4 text-sm outline-none focus:border-white/35" placeholder="socks5://127.0.0.1:2080" /></div>
                        <SiteButton onClick={saveSettings} variant="light" className="w-full">
                          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
                          Сохранить
                        </SiteButton>
                      </div>
                    </TiltPanel>
                    <TiltPanel className="p-6">
                      <Layers3 className="h-6 w-6 text-sky-100" />
                      <p className="mt-5 text-lg font-black text-white">Сетевой контур</p>
                      <p className="mt-3 text-sm leading-relaxed text-zinc-500">VLESS-ключи уже сохраняются в профилях. Чтобы парсер реально пускал трафик через VLESS, укажи локальный SOCKS-адаптер от sing-box или xray. HTTP и SOCKS-прокси работают напрямую.</p>
                      <div className="mt-6 flex items-center gap-2 rounded-2xl border border-white/10 bg-zinc-950/55 px-4 py-3 text-xs font-bold text-zinc-400">
                        <Clock3 className="h-4 w-4" /> {adapterUrl ? "Adapter URL сохранен" : "Нужен adapter URL"}
                      </div>
                    </TiltPanel>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </section>

          <aside className="overflow-hidden">
            <TiltPanel className="h-full p-6">
              <div className="mb-5 flex items-center justify-between">
                <div>
                  <p className="text-[10px] font-black uppercase tracking-[0.22em] text-zinc-500">Инспектор</p>
                  <p className="mt-1 line-clamp-2 text-sm font-bold text-zinc-200">{selectedTask ? selectedTask.keyword : "Нет выбранной задачи"}</p>
                </div>
                <ChevronRight className="h-4 w-4 text-zinc-600" />
              </div>

              {selectedTask ? (
                <div className="space-y-5">
                  <div className="rounded-3xl border border-white/10 bg-zinc-950/55 p-5">
                    <div className="flex items-center justify-between">
                      <span className={cn("rounded-full border px-2 py-1 text-[10px] font-black uppercase tracking-[0.16em]", statusTone(selectedTask.status))}>{statusLabel(selectedTask.status)}</span>
                      <span className="font-mono text-xs text-zinc-500">{selectedTask.progress || 0}%</span>
                    </div>
                    <div className="mt-5 h-2 overflow-hidden rounded-full bg-zinc-800">
                      <motion.div className="h-full rounded-full bg-white" animate={{ width: `${Math.min(100, selectedTask.progress || 0)}%` }} />
                    </div>
                    <div className="mt-5 grid grid-cols-3 gap-3 text-center">
                      <div className="rounded-2xl bg-zinc-950/70 p-3"><p className="font-mono text-lg font-black">{selectedTask.resultsCount || 0}</p><p className="text-[10px] text-zinc-600">найдено</p></div>
                      <div className="rounded-2xl bg-zinc-950/70 p-3"><p className="font-mono text-lg font-black">{selectedTask.limit}</p><p className="text-[10px] text-zinc-600">лимит</p></div>
                      <div className="rounded-2xl bg-zinc-950/70 p-3"><p className="font-mono text-lg font-black">{selectedTask.filters.length}</p><p className="text-[10px] text-zinc-600">типы</p></div>
                    </div>
                  </div>

                  <div className="rounded-3xl border border-white/10 bg-zinc-950/70 p-5">
                    <div className="mb-4 flex items-center gap-2 text-[10px] font-black uppercase tracking-[0.2em] text-zinc-500"><Terminal className="h-4 w-4" /> Журнал</div>
                    <div className="max-h-[360px] space-y-2 overflow-y-auto pr-1">
                      {(selectedTask.logs || ["Ожидание вывода движка..."]).map((log, index) => (
                        <motion.div key={`${log}-${index}`} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="rounded-xl border border-white/5 bg-white/[0.02] px-3 py-2 font-mono text-[11px] leading-relaxed text-zinc-400">
                          {log}
                        </motion.div>
                      ))}
                    </div>
                  </div>

                  <a href={`/api/desktop/results/export?taskId=${selectedTask.id}`} className="flex h-12 w-full items-center justify-center gap-2 rounded-full border border-white/10 bg-white/[0.055] text-xs font-black uppercase tracking-[0.16em] text-zinc-200 hover:bg-white/[0.09]">
                    <ExternalLink className="h-4 w-4" /> Экспорт задачи
                  </a>
                </div>
              ) : (
                <div className="flex h-[520px] flex-col items-center justify-center text-center text-zinc-600">
                  <Terminal className="h-10 w-10" />
                  <p className="mt-4 text-sm font-bold">Запусти задачу, и здесь будет живой журнал.</p>
                </div>
              )}
            </TiltPanel>
          </aside>
        </div>
      </main>
    </div>
  );
}
