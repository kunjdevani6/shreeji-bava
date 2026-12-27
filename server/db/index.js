'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { Pool } = require('pg');
const config = require('../config');
const { nowISO } = require('../utils/format');

const DEFAULT_HOME_CATEGORIES = [
  'Vegetables',
  'Milk & Dairy',
  'Groceries',
  'Water Bill',
  'Electricity Bill',
  'Gas Bill',
  'Petrol',
  'Household Items',
  'Maintenance',
  'Miscellaneous',
];

const DEFAULT_SHOP_CATEGORIES = [
  'Electricity Bill',
  'Raw Materials',
  'Food & Refreshments',
  'Travel',
  'Purchase of Goods',
  'Shop Rent',
  'Shop Bike Petrol',
  'Maintenance',
  'Packaging',
  'Miscellaneous',
];

const DEFAULT_FAMILY_CATEGORIES = [
  'Family Travel',
  'Food & Restaurants',
  'Entertainment',
  'Shopping',
  'Festivals & Celebrations',
  'Gifts',
  'Medical Expenses',
  'Miscellaneous',
];

let adapterInstance = null;
let initPromise = null;

/**
 * Convert SQLite-style `?` placeholders to PostgreSQL `$1, $2, ...`,
 * skipping `?` inside single-quoted string literals.
 */
function toPgSql(sql) {
  let out = '';
  let idx = 1;
  let inSingle = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      if (inSingle && sql[i + 1] === "'") {
        out += "''";
        i += 1;
        continue;
      }
      inSingle = !inSingle;
      out += ch;
    } else if (ch === '?' && !inSingle) {
      out += `$${idx++}`;
    } else {
      out += ch;
    }
  }
  return out;
}

function createSqliteAdapter(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const raw = new DatabaseSync(dbPath);
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec('PRAGMA journal_mode = WAL;');
  raw.exec('PRAGMA busy_timeout = 5000;');
  raw.exec('PRAGMA synchronous = NORMAL;');

  const execOps = {
    dialect: 'sqlite',
    async get(sql, ...params) {
      return raw.prepare(sql).get(...params) || null;
    },
    async all(sql, ...params) {
      return raw.prepare(sql).all(...params);
    },
    async run(sql, ...params) {
      const info = raw.prepare(sql).run(...params);
      return {
        changes: Number(info.changes ?? 0),
        lastInsertRowid: info.lastInsertRowid !== undefined ? Number(info.lastInsertRowid) : null,
      };
    },
    async insertGetId(sql, ...params) {
      const info = raw.prepare(sql).run(...params);
      return Number(info.lastInsertRowid);
    },
    async exec(sql) {
      raw.exec(sql);
    },
  };

  return {
    ...execOps,
    async transaction(fn) {
      raw.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(execOps);
        raw.exec('COMMIT');
        return result;
      } catch (err) {
        try { raw.exec('ROLLBACK'); } catch { /* ignore */ }
        throw err;
      }
    },
    async close() {
      raw.close();
    },
  };
}

function createPgAdapter(connectionString, useSsl) {
  const pool = new Pool({
    connectionString,
    ssl: useSsl ? { rejectUnauthorized: false } : false,
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 15000,
  });

  function wrapClient(client) {
    return {
      dialect: 'postgres',
      async get(sql, ...params) {
        const res = await client.query(toPgSql(sql), params);
        return res.rows[0] || null;
      },
      async all(sql, ...params) {
        const res = await client.query(toPgSql(sql), params);
        return res.rows;
      },
      async run(sql, ...params) {
        const res = await client.query(toPgSql(sql), params);
        return {
          changes: Number(res.rowCount ?? 0),
          lastInsertRowid: null,
        };
      },
      async insertGetId(sql, ...params) {
        const cleaned = sql.trim().replace(/;$/, '');
        const withReturn = /\bRETURNING\b/i.test(cleaned) ? cleaned : `${cleaned} RETURNING id`;
        const res = await client.query(toPgSql(withReturn), params);
        return Number(res.rows[0]?.id);
      },
      async exec(sql) {
        await client.query(sql);
      },
    };
  }

  const rootOps = wrapClient(pool);

  return {
    ...rootOps,
    async transaction(fn) {
      const client = await pool.connect();
      const txOps = wrapClient(client);
      try {
        await client.query('BEGIN');
        const result = await fn(txOps);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        try { await client.query('ROLLBACK'); } catch { /* ignore */ }
        throw err;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
}

function isUniqueViolation(err) {
  if (!err) return false;
  if (err.code === '23505') return true; // PostgreSQL unique_violation
  return String(err.message || '').includes('UNIQUE constraint failed');
}

async function seedShopCategories(db, createdBy = null) {
  const ts = nowISO();
  for (let idx = 0; idx < DEFAULT_SHOP_CATEGORIES.length; idx++) {
    const name = DEFAULT_SHOP_CATEGORIES[idx];
    await db.run(
      `INSERT INTO categories (section, owner_user_id, name, is_archived, sort_order, created_by, created_at, updated_at)
       VALUES ('Shop', NULL, ?, 0, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING`,
      name,
      (idx + 1) * 10,
      createdBy,
      ts,
      ts
    );
  }
}

async function seedUserCategories(db, userId, createdBy = userId) {
  const ts = nowISO();
  for (let idx = 0; idx < DEFAULT_HOME_CATEGORIES.length; idx++) {
    const name = DEFAULT_HOME_CATEGORIES[idx];
    await db.run(
      `INSERT INTO categories (section, owner_user_id, name, is_archived, sort_order, created_by, created_at, updated_at)
       VALUES ('Home', ?, ?, 0, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING`,
      userId,
      name,
      (idx + 1) * 10,
      createdBy,
      ts,
      ts
    );
  }
  for (let idx = 0; idx < DEFAULT_FAMILY_CATEGORIES.length; idx++) {
    const name = DEFAULT_FAMILY_CATEGORIES[idx];
    await db.run(
      `INSERT INTO categories (section, owner_user_id, name, is_archived, sort_order, created_by, created_at, updated_at)
       VALUES ('Family', ?, ?, 0, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING`,
      userId,
      name,
      (idx + 1) * 10,
      createdBy,
      ts,
      ts
    );
  }
}

async function logAudit(db, { actorId = null, action, entityType, entityId = null, details = '' }) {
  try {
    await db.run(
      `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, details, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      actorId,
      action,
      entityType,
      entityId,
      typeof details === 'string' ? details : JSON.stringify(details),
      nowISO()
    );
  } catch (err) {
    console.error('Audit log error:', err.message);
  }
}

async function runMigrations(db) {
  // Ensure spent_by_member_id column exists on pre-existing databases (zero data loss)
  if (db.dialect === 'postgres') {
    await db.exec(
      'ALTER TABLE expenses ADD COLUMN IF NOT EXISTS spent_by_member_id INTEGER REFERENCES members(id) ON DELETE SET NULL'
    );
  } else {
    const cols = await db.all('PRAGMA table_info(expenses)');
    const hasCol = cols.some((c) => c.name === 'spent_by_member_id');
    if (!hasCol) {
      await db.exec(
        'ALTER TABLE expenses ADD COLUMN spent_by_member_id INTEGER REFERENCES members(id) ON DELETE SET NULL'
      );
    }
  }
  await db.exec('CREATE INDEX IF NOT EXISTS idx_expenses_spent_by ON expenses(spent_by_member_id)');
}

async function initDatabase() {
  if (adapterInstance) return adapterInstance;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const usePg = Boolean(config.databaseUrl);
    const db = usePg
      ? createPgAdapter(config.databaseUrl, config.databaseSsl)
      : createSqliteAdapter(config.dbPath);

    const schemaFile = usePg ? 'schema.pg.sql' : 'schema.sql';
    const schemaSql = fs.readFileSync(path.join(__dirname, schemaFile), 'utf8');
    await db.exec(schemaSql);
    await runMigrations(db);
    await seedShopCategories(db, null);

    // Purge expired sessions on startup
    await db.run('DELETE FROM sessions WHERE expires_at <= ?', nowISO());

    adapterInstance = db;
    return db;
  })();

  try {
    return await initPromise;
  } catch (err) {
    initPromise = null;
    throw err;
  }
}

function getDb() {
  if (!adapterInstance) {
    throw new Error('Database not initialized yet. Call await initDatabase() first.');
  }
  return adapterInstance;
}

async function closeDb() {
  if (adapterInstance) {
    const inst = adapterInstance;
    adapterInstance = null;
    initPromise = null;
    try {
      await inst.close();
    } catch {
      // ignore close errors during shutdown
    }
  }
}

/**
 * Resolve which ledger scope the current user is allowed to access.
 * Regular users are strictly locked to their own private Home/Family + shared Shop.
 * Admins may optionally view another user's ledger or all users' ledgers.
 */
async function resolveAccessScope(db, user, query = {}) {
  if (user.role !== 'admin') {
    if (query.scope && query.scope !== 'mine') {
      return { error: 'Forbidden: Only admins can view other ledgers.', status: 403 };
    }
    if (query.user_id !== undefined && query.user_id !== '' && Number(query.user_id) !== user.id) {
      return { error: 'Forbidden: You cannot access another user\'s private records.', status: 403 };
    }
    return {
      scope: 'mine',
      targetUserId: user.id,
      targetUser: { id: user.id, username: user.username, display_name: user.display_name },
      label: user.display_name,
      isViewingOther: false,
    };
  }

  const rawScope = String(query.scope || '').toLowerCase();
  const rawUserId = query.user_id;

  if (rawScope === 'all') {
    return {
      scope: 'all',
      targetUserId: null,
      targetUser: null,
      label: 'All Users (Combined)',
      isViewingOther: true,
    };
  }

  if (rawUserId !== undefined && rawUserId !== '' && Number(rawUserId) !== user.id) {
    const targetId = Number.parseInt(rawUserId, 10);
    if (!Number.isFinite(targetId) || targetId <= 0) {
      return { error: 'Invalid user_id parameter.', status: 400 };
    }
    const target = await db.get(
      'SELECT id, username, display_name, is_active FROM users WHERE id = ?',
      targetId
    );
    if (!target) {
      return { error: 'Selected user account not found.', status: 404 };
    }
    return {
      scope: 'user',
      targetUserId: Number(target.id),
      targetUser: { ...target, id: Number(target.id), is_active: Number(target.is_active) },
      label: target.display_name,
      isViewingOther: true,
    };
  }

  return {
    scope: 'mine',
    targetUserId: user.id,
    targetUser: { id: user.id, username: user.username, display_name: user.display_name },
    label: user.display_name,
    isViewingOther: false,
  };
}

function canAccessExpense(user, expense) {
  if (!user || !expense) return false;
  if (expense.section === 'Shop' && expense.owner_user_id === null) return true;
  if (user.role === 'admin') return true;
  return Number(expense.owner_user_id) === Number(user.id);
}

function canManageCategory(user, section, ownerUserId) {
  if (!user) return false;
  if (section === 'Shop') {
    return user.role === 'admin' && ownerUserId === null;
  }
  return user.role === 'admin' || Number(ownerUserId) === Number(user.id);
}

module.exports = {
  DEFAULT_HOME_CATEGORIES,
  DEFAULT_SHOP_CATEGORIES,
  DEFAULT_FAMILY_CATEGORIES,
  toPgSql,
  isUniqueViolation,
  initDatabase,
  seedShopCategories,
  seedUserCategories,
  logAudit,
  getDb,
  closeDb,
  resolveAccessScope,
  canAccessExpense,
  canManageCategory,
};
