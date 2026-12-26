'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');

/**
 * Minimal .env loader (no external dependency required).
 * Existing process.env values take precedence over .env file values.
 */
function loadEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    if (!/^[A-Z_][A-Z0-9_]*$/i.test(key)) continue;
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadEnvFile(path.join(ROOT_DIR, '.env'));

function parseBool(value, fallback = false) {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function resolveFromRoot(p) {
  return path.isAbsolute(p) ? p : path.resolve(ROOT_DIR, p);
}

const dataDir = resolveFromRoot(process.env.DATA_DIR || 'data');
const dbPath = resolveFromRoot(process.env.DB_PATH || path.join(dataDir, 'shreeji-bava.sqlite'));
const receiptsDir = resolveFromRoot(process.env.RECEIPTS_DIR || path.join(dataDir, 'receipts'));
const backupsDir = resolveFromRoot(process.env.BACKUPS_DIR || path.join(dataDir, 'backups'));

const config = {
  appName: 'Shreeji Bava',
  rootDir: ROOT_DIR,
  publicDir: path.join(ROOT_DIR, 'public'),
  dataDir,
  dbPath,
  receiptsDir,
  backupsDir,
  port: Number.parseInt(process.env.PORT || '3000', 10),
  host: process.env.HOST || '0.0.0.0',
  nodeEnv: process.env.NODE_ENV || 'development',
  isProd: (process.env.NODE_ENV || 'development') === 'production',
  cookieName: process.env.SESSION_COOKIE_NAME || 'sb_session',
  cookieSecure: parseBool(process.env.COOKIE_SECURE, (process.env.NODE_ENV || 'development') === 'production'),
  sessionTtlDays: Math.max(1, Number.parseInt(process.env.SESSION_TTL_DAYS || '30', 10)),
  trustProxy: process.env.TRUST_PROXY === 'true' || process.env.TRUST_PROXY === '1'
    ? 1
    : parseBool(process.env.TRUST_PROXY, false),
  allowedOrigins: (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  maxReceiptBytes: Math.max(1024 * 1024, Number.parseInt(process.env.MAX_RECEIPT_BYTES || String(8 * 1024 * 1024), 10)),
  timezone: process.env.APP_TIMEZONE || 'Asia/Kolkata',
  // Cloud PostgreSQL (Supabase Free / Neon / etc.) — when set, overrides local SQLite
  databaseUrl: (process.env.DATABASE_URL || '').trim(),
  databaseSsl: parseBool(process.env.DATABASE_SSL, Boolean((process.env.DATABASE_URL || '').trim() && !/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL || ''))),
  // Optional private Supabase Storage bucket for receipt photos (required on stateless hosts like Render Free)
  supabaseUrl: (process.env.SUPABASE_URL || '').trim(),
  supabaseServiceKey: (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim(),
  supabaseReceiptsBucket: (process.env.SUPABASE_RECEIPTS_BUCKET || 'shreeji-bava-receipts').trim(),
};

// Ensure local directories exist when using local SQLite or local receipt storage
if (!config.databaseUrl) {
  for (const dir of [dataDir, path.dirname(dbPath), backupsDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}
if (!config.supabaseUrl || !config.supabaseServiceKey) {
  fs.mkdirSync(receiptsDir, { recursive: true });
}

module.exports = config;
