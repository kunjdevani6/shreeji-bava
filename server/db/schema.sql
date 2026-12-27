-- Shreeji Bava Expense Manager — SQLite Database Schema
-- Amounts are stored as exact integer paise (1 INR = 100 paise).

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  is_active     INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  last_section  TEXT NOT NULL DEFAULT 'Home' CHECK (last_section IN ('Home', 'Shop', 'Family')),
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash   TEXT NOT NULL UNIQUE,
  user_id      INTEGER NOT NULL,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  user_agent   TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

-- Categories:
--   Shop categories have owner_user_id IS NULL (shared across all accounts, editable only by admin).
--   Home and Family categories have owner_user_id = owning user's id.
CREATE TABLE IF NOT EXISTS categories (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  section       TEXT NOT NULL CHECK (section IN ('Home', 'Shop', 'Family')),
  owner_user_id INTEGER,
  name          TEXT NOT NULL,
  is_archived   INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
  sort_order    INTEGER NOT NULL DEFAULT 100,
  created_by    INTEGER,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  CHECK (
    (section = 'Shop' AND owner_user_id IS NULL) OR
    (section IN ('Home', 'Family') AND owner_user_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_categories_unique_name
  ON categories(section, COALESCE(owner_user_id, 0), LOWER(name));

CREATE INDEX IF NOT EXISTS idx_categories_lookup
  ON categories(section, owner_user_id, is_archived, sort_order);

-- Members ("Spent By" names inside each account / ID):
-- Allows multiple people (e.g. Kunj, Mom, Dad) to share one login ID
-- while tracking exactly who spent each expense.
CREATE TABLE IF NOT EXISTS members (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_user_id INTEGER NOT NULL,
  name          TEXT NOT NULL,
  is_archived   INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_members_unique_name
  ON members(owner_user_id, LOWER(name));

CREATE INDEX IF NOT EXISTS idx_members_owner
  ON members(owner_user_id, is_archived, name);

-- Expenses:
--   Shop expenses have owner_user_id IS NULL (single shared Shop ledger).
--   Home and Family expenses have owner_user_id = owning user's id (private to that user + admin audit).
--   amount_paise stores exact integer paise (> 0).
CREATE TABLE IF NOT EXISTS expenses (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  section               TEXT NOT NULL CHECK (section IN ('Home', 'Shop', 'Family')),
  owner_user_id         INTEGER,
  category_id           INTEGER NOT NULL,
  spent_by_member_id    INTEGER,
  amount_paise          INTEGER NOT NULL CHECK (amount_paise > 0),
  expense_date          TEXT NOT NULL,
  payment_method        TEXT NOT NULL CHECK (payment_method IN ('Cash', 'UPI', 'Card', 'Bank Transfer')),
  description           TEXT NOT NULL DEFAULT '',
  receipt_filename      TEXT,
  receipt_original_name TEXT,
  receipt_mime          TEXT,
  receipt_size          INTEGER,
  client_request_id     TEXT,
  created_by            INTEGER NOT NULL,
  updated_by            INTEGER NOT NULL,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE RESTRICT,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE RESTRICT,
  FOREIGN KEY (spent_by_member_id) REFERENCES members(id) ON DELETE SET NULL,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT,
  FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE RESTRICT,
  CHECK (
    (section = 'Shop' AND owner_user_id IS NULL) OR
    (section IN ('Home', 'Family') AND owner_user_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_expenses_idempotency
  ON expenses(created_by, client_request_id)
  WHERE client_request_id IS NOT NULL AND client_request_id != '';

CREATE INDEX IF NOT EXISTS idx_expenses_date
  ON expenses(expense_date DESC, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_expenses_owner_section_date
  ON expenses(owner_user_id, section, expense_date DESC);

CREATE INDEX IF NOT EXISTS idx_expenses_section_date
  ON expenses(section, expense_date DESC);

CREATE INDEX IF NOT EXISTS idx_expenses_category
  ON expenses(category_id);

CREATE TABLE IF NOT EXISTS audit_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id    INTEGER,
  action      TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id   INTEGER,
  details     TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL,
  FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at
  ON audit_logs(created_at DESC);
