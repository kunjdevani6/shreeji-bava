'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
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

let dbInstance = null;

function openDatabase(dbPath = config.dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA synchronous = NORMAL;');
  return db;
}

function seedShopCategories(db, createdBy = null) {
  const ts = nowISO();
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO categories (section, owner_user_id, name, is_archived, sort_order, created_by, created_at, updated_at)
    VALUES ('Shop', NULL, ?, 0, ?, ?, ?, ?)
  `);
  DEFAULT_SHOP_CATEGORIES.forEach((name, idx) => {
    stmt.run(name, (idx + 1) * 10, createdBy, ts, ts);
  });
}

function seedUserCategories(db, userId, createdBy = userId) {
  const ts = nowISO();
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO categories (section, owner_user_id, name, is_archived, sort_order, created_by, created_at, updated_at)
    VALUES (?, ?, ?, 0, ?, ?, ?, ?)
  `);
  DEFAULT_HOME_CATEGORIES.forEach((name, idx) => {
    stmt.run('Home', userId, name, (idx + 1) * 10, createdBy, ts, ts);
  });
  DEFAULT_FAMILY_CATEGORIES.forEach((name, idx) => {
    stmt.run('Family', userId, name, (idx + 1) * 10, createdBy, ts, ts);
  });
}

function logAudit(db, { actorId = null, action, entityType, entityId = null, details = '' }) {
  try {
    const stmt = db.prepare(`
      INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, details, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    stmt.run(actorId, action, entityType, entityId, typeof details === 'string' ? details : JSON.stringify(details), nowISO());
  } catch (err) {
    console.error('Audit log error:', err.message);
  }
}

function initDatabase(dbPath = config.dbPath) {
  const db = openDatabase(dbPath);
  const schemaPath = path.join(__dirname, 'schema.sql');
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  db.exec(schemaSql);
  seedShopCategories(db, null);

  // Purge expired sessions on startup
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowISO());
  return db;
}

function getDb() {
  if (!dbInstance) {
    dbInstance = initDatabase(config.dbPath);
  }
  return dbInstance;
}

function closeDb() {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore close errors during shutdown
    }
    dbInstance = null;
  }
}

/**
 * Resolve which ledger scope the current user is allowed to access.
 * Regular users are strictly locked to their own private Home/Family + shared Shop.
 * Admins may optionally view another user's ledger or all users' ledgers.
 */
function resolveAccessScope(db, user, query = {}) {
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
    const target = db.prepare('SELECT id, username, display_name, is_active FROM users WHERE id = ?').get(targetId);
    if (!target) {
      return { error: 'Selected user account not found.', status: 404 };
    }
    return {
      scope: 'user',
      targetUserId: target.id,
      targetUser: target,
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

/**
 * Helper to check if a user can read/write an expense row.
 */
function canAccessExpense(user, expense) {
  if (!user || !expense) return false;
  if (expense.section === 'Shop' && expense.owner_user_id === null) return true;
  if (user.role === 'admin') return true;
  return expense.owner_user_id === user.id;
}

/**
 * Helper to check if a user can manage (add/rename/archive) a category in a section.
 */
function canManageCategory(user, section, ownerUserId) {
  if (!user) return false;
  if (section === 'Shop') {
    return user.role === 'admin' && ownerUserId === null;
  }
  return user.role === 'admin' || ownerUserId === user.id;
}

module.exports = {
  DEFAULT_HOME_CATEGORIES,
  DEFAULT_SHOP_CATEGORIES,
  DEFAULT_FAMILY_CATEGORIES,
  openDatabase,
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
