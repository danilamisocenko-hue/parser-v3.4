import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs/promises';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let db: any = null;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isSqliteBusy(error: any) {
  const message = String(error?.message || "");
  return error?.code === "SQLITE_BUSY" || message.includes("SQLITE_BUSY") || message.includes("database is locked");
}

async function ensureColumn(table: string, column: string, definition: string) {
  const columns = await db.all(`PRAGMA table_info(${table})`);
  if (!columns.some((item: any) => item.name === column)) {
    await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export async function getDb() {
  if (db) return db;

  const dbDir = process.env.FRESKO_DATA_DIR
    ? path.join(process.env.FRESKO_DATA_DIR, 'shared')
    : path.join(process.cwd(), 'shared');
  await fs.mkdir(dbDir, { recursive: true });
  const dbPath = path.join(dbDir, 'database.sqlite');
  
  db = await open({
    filename: dbPath,
    driver: sqlite3.Database
  });

  for (const method of ["run", "get", "all", "exec"]) {
    const original = db[method].bind(db);
    db[method] = async (...args: any[]) => {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        try {
          return await original(...args);
        } catch (error) {
          if (!isSqliteBusy(error) || attempt === 7) throw error;
          await sleep(120 * (attempt + 1));
        }
      }
    };
  }

  await db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
  `);

  await db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE,
      email TEXT UNIQUE,
      password TEXT,
      telegram_id TEXT UNIQUE,
      plan TEXT DEFAULT 'FREE',
      plan_expires_at DATETIME,
      balance REAL DEFAULT 0,
      task_credits INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      userId TEXT,
      service TEXT,
      category TEXT,
      keyword TEXT,
      progress INTEGER DEFAULT 0,
      status TEXT DEFAULT 'pending',
      resultUrl TEXT,
      createdAt DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS telegram_auth_requests (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      code TEXT UNIQUE,
      status TEXT DEFAULT 'pending',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      category TEXT,
      service TEXT,
      link TEXT,
      status TEXT DEFAULT 'pending',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS auth_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      ip TEXT,
      user_agent TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS tickets (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      subject TEXT,
      status TEXT DEFAULT 'open',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS promo_codes (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE,
      discount_percent INTEGER DEFAULT 0,
      max_usages INTEGER DEFAULT 1,
      current_usages INTEGER DEFAULT 0,
      expires_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      amount REAL DEFAULT 0,
      type TEXT,
      description TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS parser_tasks (
      id TEXT PRIMARY KEY,
      source TEXT DEFAULT 'cloud',
      user_id TEXT,
      account_id TEXT,
      category TEXT,
      service TEXT,
      keyword TEXT,
      engine TEXT DEFAULT 'google',
      country TEXT DEFAULT 'ru',
      limit_count INTEGER DEFAULT 10,
      filters_json TEXT DEFAULT '[]',
      proxy_id TEXT,
      status TEXT DEFAULT 'pending',
      progress INTEGER DEFAULT 0,
      results_count INTEGER DEFAULT 0,
      logs_json TEXT DEFAULT '[]',
      error TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS parser_results (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      type TEXT NOT NULL,
      value TEXT NOT NULL,
      normalized_value TEXT,
      validation_status TEXT DEFAULT 'unchecked',
      validation_score INTEGER DEFAULT 0,
      validation_details_json TEXT DEFAULT '{}',
      source TEXT NOT NULL,
      found_at TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_parser_tasks_source_user
      ON parser_tasks(source, user_id, account_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_parser_results_task_id
      ON parser_results(task_id, value);
  `);

  await ensureColumn('users', 'telegram_id', 'TEXT UNIQUE');
  await ensureColumn('users', 'balance', 'REAL DEFAULT 0');
  await ensureColumn('users', 'task_credits', 'INTEGER DEFAULT 0');
  await ensureColumn('users', 'created_at', 'DATETIME DEFAULT CURRENT_TIMESTAMP');
  await ensureColumn('users', 'plan_expires_at', 'DATETIME');
  await ensureColumn('parser_results', 'normalized_value', 'TEXT');
  await ensureColumn('parser_results', 'validation_status', "TEXT DEFAULT 'unchecked'");
  await ensureColumn('parser_results', 'validation_score', 'INTEGER DEFAULT 0');
  await ensureColumn('parser_results', 'validation_details_json', "TEXT DEFAULT '{}'");

  return db;
}
