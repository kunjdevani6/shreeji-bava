'use strict';

const express = require('express');
const { getDb, seedUserCategories, logAudit } = require('../db');
const { hashPassword } = require('../utils/crypto');
const { nowISO, getCurrentMonthBoundsISO, SECTIONS } = require('../utils/format');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();

router.use(requireAuth, requireAdmin);

function serializeAdminUser(row) {
  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    role: row.role,
    is_active: row.is_active === 1,
    last_section: row.last_section,
    created_at: row.created_at,
    updated_at: row.updated_at,
    last_seen_at: row.last_seen_at || null,
    home_count: row.home_count ?? 0,
    family_count: row.family_count ?? 0,
    shop_created_count: row.shop_created_count ?? 0,
    home_total_paise: row.home_total_paise ?? 0,
    family_total_paise: row.family_total_paise ?? 0,
    shop_created_total_paise: row.shop_created_total_paise ?? 0,
    active_sessions: row.active_sessions ?? 0,
  };
}

// GET /api/admin/users
router.get('/users', (req, res) => {
  const db = getDb();
  const rows = db.prepare(`
    SELECT
      u.id,
      u.username,
      u.display_name,
      u.role,
      u.is_active,
      u.last_section,
      u.created_at,
      u.updated_at,
      (SELECT MAX(s.last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS last_seen_at,
      (SELECT COUNT(*) FROM expenses e WHERE e.owner_user_id = u.id AND e.section = 'Home') AS home_count,
      (SELECT COUNT(*) FROM expenses e WHERE e.owner_user_id = u.id AND e.section = 'Family') AS family_count,
      (SELECT COUNT(*) FROM expenses e WHERE e.section = 'Shop' AND e.owner_user_id IS NULL AND e.created_by = u.id) AS shop_created_count,
      (SELECT COALESCE(SUM(e.amount_paise), 0) FROM expenses e WHERE e.owner_user_id = u.id AND e.section = 'Home') AS home_total_paise,
      (SELECT COALESCE(SUM(e.amount_paise), 0) FROM expenses e WHERE e.owner_user_id = u.id AND e.section = 'Family') AS family_total_paise,
      (SELECT COALESCE(SUM(e.amount_paise), 0) FROM expenses e WHERE e.section = 'Shop' AND e.owner_user_id IS NULL AND e.created_by = u.id) AS shop_created_total_paise,
      (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS active_sessions
    FROM users u
    ORDER BY u.is_active DESC, CASE u.role WHEN 'admin' THEN 1 ELSE 2 END, LOWER(u.display_name) ASC
  `).all(nowISO());

  const shopStats = db.prepare(`
    SELECT COUNT(*) AS count, COALESCE(SUM(amount_paise), 0) AS total_paise
    FROM expenses
    WHERE section = 'Shop' AND owner_user_id IS NULL
  `).get();

  return res.json({
    users: rows.map(serializeAdminUser),
    shop: {
      count: shopStats?.count ?? 0,
      total_paise: shopStats?.total_paise ?? 0,
    },
  });
});

// POST /api/admin/users
router.post('/users', (req, res) => {
  const username = String(req.body?.username || '').trim().toLowerCase();
  const displayName = String(req.body?.display_name || '').trim();
  const password = String(req.body?.password || '');
  const role = req.body?.role === 'admin' ? 'admin' : 'user';

  if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
    return res.status(400).json({
      error: 'Username must be 3–32 characters using letters, numbers, dot, underscore, or hyphen.',
    });
  }
  if (!displayName || displayName.length > 60) {
    return res.status(400).json({ error: 'Display name is required (1–60 characters).' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
  }

  const db = getDb();
  const existing = db.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE').get(username);
  if (existing) {
    return res.status(409).json({ error: 'An account with this username already exists.' });
  }

  const ts = nowISO();
  const passwordHash = hashPassword(password);

  db.exec('BEGIN IMMEDIATE');
  let newUserId;
  try {
    const result = db.prepare(`
      INSERT INTO users (username, display_name, password_hash, role, is_active, last_section, created_at, updated_at)
      VALUES (?, ?, ?, ?, 1, 'Home', ?, ?)
    `).run(username, displayName, passwordHash, role, ts, ts);
    newUserId = Number(result.lastInsertRowid);
    seedUserCategories(db, newUserId, req.user.id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  logAudit(db, {
    actorId: req.user.id,
    action: 'create_user',
    entityType: 'user',
    entityId: newUserId,
    details: { username, display_name: displayName, role },
  });

  const created = db.prepare(`
    SELECT id, username, display_name, role, is_active, last_section, created_at, updated_at
    FROM users WHERE id = ?
  `).get(newUserId);

  return res.status(201).json({ user: serializeAdminUser(created) });
});

// PATCH /api/admin/users/:id (update username, display_name, role, is_active, last_section)
router.patch('/users/:id', (req, res) => {
  const targetId = Number.parseInt(req.params.id, 10);
  if (!Number.isFinite(targetId) || targetId <= 0) {
    return res.status(400).json({ error: 'Invalid user ID.' });
  }

  const db = getDb();
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId);
  if (!target) {
    return res.status(404).json({ error: 'User account not found.' });
  }

  const nextUsername = req.body?.username !== undefined
    ? String(req.body.username).trim().toLowerCase()
    : target.username;
  const nextDisplayName = req.body?.display_name !== undefined
    ? String(req.body.display_name).trim().replace(/\s+/g, ' ')
    : target.display_name;
  const nextRole = req.body?.role !== undefined
    ? (req.body.role === 'admin' ? 'admin' : 'user')
    : target.role;
  const nextIsActive = req.body?.is_active !== undefined
    ? (req.body.is_active ? 1 : 0)
    : target.is_active;
  const nextLastSection = req.body?.last_section !== undefined
    ? String(req.body.last_section).trim()
    : target.last_section;

  if (!/^[a-z0-9._-]{3,32}$/.test(nextUsername)) {
    return res.status(400).json({
      error: 'Username must be 3–32 characters using letters, numbers, dot, underscore, or hyphen.',
    });
  }
  if (!nextDisplayName || nextDisplayName.length > 60) {
    return res.status(400).json({ error: 'Display name must be 1–60 characters.' });
  }
  if (!SECTIONS.includes(nextLastSection)) {
    return res.status(400).json({ error: 'Default section must be Home, Shop, or Family.' });
  }

  if (nextUsername.toLowerCase() !== target.username.toLowerCase()) {
    const dup = db.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE AND id != ?').get(nextUsername, target.id);
    if (dup) {
      return res.status(409).json({ error: 'Another account already uses this username.' });
    }
  }

  if (target.id === req.user.id && nextIsActive === 0) {
    return res.status(400).json({ error: 'You cannot disable your own active admin account.' });
  }
  if (target.id === req.user.id && nextRole !== 'admin') {
    return res.status(400).json({ error: 'You cannot remove admin privileges from your own account.' });
  }

  // Ensure at least one active admin remains
  if (target.role === 'admin' && (nextRole !== 'admin' || nextIsActive === 0)) {
    const otherAdmins = db.prepare(`
      SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND is_active = 1 AND id != ?
    `).get(target.id);
    if (!otherAdmins || otherAdmins.cnt === 0) {
      return res.status(400).json({ error: 'At least one active admin account is required.' });
    }
  }

  const ts = nowISO();
  db.prepare(`
    UPDATE users
    SET username = ?, display_name = ?, role = ?, is_active = ?, last_section = ?, updated_at = ?
    WHERE id = ?
  `).run(nextUsername, nextDisplayName, nextRole, nextIsActive, nextLastSection, ts, target.id);

  // Immediately revoke sessions if user is disabled
  if (nextIsActive === 0) {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
  }

  logAudit(db, {
    actorId: req.user.id,
    action: nextIsActive === 0 ? 'disable_user' : 'update_user',
    entityType: 'user',
    entityId: target.id,
    details: {
      username: nextUsername,
      display_name: nextDisplayName,
      role: nextRole,
      is_active: Boolean(nextIsActive),
      last_section: nextLastSection,
    },
  });

  const updated = db.prepare(`
    SELECT
      u.id, u.username, u.display_name, u.role, u.is_active, u.last_section, u.created_at, u.updated_at,
      (SELECT MAX(s.last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS last_seen_at,
      (SELECT COUNT(*) FROM expenses e WHERE e.owner_user_id = u.id AND e.section = 'Home') AS home_count,
      (SELECT COUNT(*) FROM expenses e WHERE e.owner_user_id = u.id AND e.section = 'Family') AS family_count,
      (SELECT COUNT(*) FROM expenses e WHERE e.section = 'Shop' AND e.owner_user_id IS NULL AND e.created_by = u.id) AS shop_created_count,
      (SELECT COALESCE(SUM(e.amount_paise), 0) FROM expenses e WHERE e.owner_user_id = u.id AND e.section = 'Home') AS home_total_paise,
      (SELECT COALESCE(SUM(e.amount_paise), 0) FROM expenses e WHERE e.owner_user_id = u.id AND e.section = 'Family') AS family_total_paise,
      (SELECT COALESCE(SUM(e.amount_paise), 0) FROM expenses e WHERE e.section = 'Shop' AND e.owner_user_id IS NULL AND e.created_by = u.id) AS shop_created_total_paise,
      (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS active_sessions
    FROM users u WHERE u.id = ?
  `).get(nowISO(), target.id);

  return res.json({ user: serializeAdminUser(updated) });
});

// POST /api/admin/users/:id/reset-password
router.post('/users/:id/reset-password', (req, res) => {
  const targetId = Number.parseInt(req.params.id, 10);
  if (!Number.isFinite(targetId) || targetId <= 0) {
    return res.status(400).json({ error: 'Invalid user ID.' });
  }

  const newPassword = String(req.body?.new_password || '');
  if (newPassword.length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters long.' });
  }

  const db = getDb();
  const target = db.prepare('SELECT id, username FROM users WHERE id = ?').get(targetId);
  if (!target) {
    return res.status(404).json({ error: 'User account not found.' });
  }

  const ts = nowISO();
  const passwordHash = hashPassword(newPassword);
  db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(passwordHash, ts, target.id);

  // Force logout of target user's sessions (unless admin resetting self, keep current session)
  if (target.id === req.user.id) {
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(target.id, req.sessionId);
  } else {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
  }

  logAudit(db, {
    actorId: req.user.id,
    action: 'reset_user_password',
    entityType: 'user',
    entityId: target.id,
    details: { username: target.username },
  });

  return res.json({ ok: true, message: `Password reset for ${target.username}.` });
});

// GET /api/admin/ledgers/summary — Overview of every user's private totals + shared Shop once
router.get('/ledgers/summary', (req, res) => {
  const db = getDb();
  const monthBounds = getCurrentMonthBoundsISO();

  const perUser = db.prepare(`
    SELECT
      u.id,
      u.username,
      u.display_name,
      u.role,
      u.is_active,
      COALESCE(SUM(CASE WHEN e.section = 'Home' THEN e.amount_paise ELSE 0 END), 0) AS home_month_paise,
      COALESCE(SUM(CASE WHEN e.section = 'Family' THEN e.amount_paise ELSE 0 END), 0) AS family_month_paise,
      COUNT(e.id) AS month_count
    FROM users u
    LEFT JOIN expenses e
      ON e.owner_user_id = u.id
      AND e.expense_date >= ?
      AND e.expense_date <= ?
    GROUP BY u.id
    ORDER BY u.is_active DESC, LOWER(u.display_name) ASC
  `).all(monthBounds.start, monthBounds.end);

  const shopMonth = db.prepare(`
    SELECT COALESCE(SUM(amount_paise), 0) AS total_paise, COUNT(*) AS count
    FROM expenses
    WHERE section = 'Shop' AND owner_user_id IS NULL
      AND expense_date >= ? AND expense_date <= ?
  `).get(monthBounds.start, monthBounds.end);

  return res.json({
    period: monthBounds,
    users: perUser.map((u) => ({ ...u, is_active: u.is_active === 1 })),
    shop_month: {
      total_paise: shopMonth?.total_paise ?? 0,
      count: shopMonth?.count ?? 0,
    },
  });
});

module.exports = router;
