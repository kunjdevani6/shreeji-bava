'use strict';

const express = require('express');
const config = require('../config');
const { getDb, seedUserCategories, logAudit, isUniqueViolation } = require('../db');
const {
  verifyPassword,
  hashPassword,
  generateSessionToken,
  hashToken,
} = require('../utils/crypto');
const { nowISO } = require('../utils/format');
const {
  setSessionCookie,
  clearSessionCookie,
  requireAuth,
  parseCookies,
} = require('../middleware/auth');

const router = express.Router();

const loginAttempts = new Map();
const MAX_FAILED_ATTEMPTS = 8;
const LOCKOUT_WINDOW_MS = 10 * 60 * 1000;

function getAttemptKey(req, username) {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  return `${ip}:${String(username || '').toLowerCase()}`;
}

function checkRateLimit(key) {
  const entry = loginAttempts.get(key);
  if (!entry) return true;
  if (Date.now() - entry.firstAt > LOCKOUT_WINDOW_MS) {
    loginAttempts.delete(key);
    return true;
  }
  return entry.count < MAX_FAILED_ATTEMPTS;
}

function recordFailure(key) {
  const entry = loginAttempts.get(key);
  if (!entry || Date.now() - entry.firstAt > LOCKOUT_WINDOW_MS) {
    loginAttempts.set(key, { count: 1, firstAt: Date.now() });
  } else {
    entry.count += 1;
  }
}

function clearFailures(key) {
  loginAttempts.delete(key);
}

function serializeUser(u) {
  return {
    id: Number(u.id),
    username: u.username,
    display_name: u.display_name,
    role: u.role,
    is_active: Number(u.is_active) === 1 || u.is_active === true,
    last_section: u.last_section,
    created_at: u.created_at,
    updated_at: u.updated_at,
  };
}

// Shared login handler (requireAdminRole enforces admin-only login endpoint)
async function handleLogin(req, res, next, { requireAdminRole = false } = {}) {
  try {
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');

    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required.' });
    }

    const attemptKey = getAttemptKey(req, username);
    if (!checkRateLimit(attemptKey)) {
      return res.status(429).json({
        error: 'Too many failed login attempts. Please wait 10 minutes and try again.',
      });
    }

    const db = getDb();
    const user = await db.get(
      `SELECT id, username, display_name, password_hash, role, is_active, last_section, created_at, updated_at
       FROM users
       WHERE LOWER(username) = LOWER(?)`,
      username
    );

    if (!user || !verifyPassword(password, user.password_hash)) {
      recordFailure(attemptKey);
      return res.status(401).json({ error: 'Invalid username or password.' });
    }

    if (Number(user.is_active) !== 1) {
      return res.status(403).json({
        error: 'This account is disabled. Please contact the admin.',
      });
    }

    if (requireAdminRole && user.role !== 'admin') {
      await logAudit(db, {
        actorId: Number(user.id),
        action: 'admin_login_denied',
        entityType: 'user',
        entityId: Number(user.id),
        details: { username: user.username },
      });
      return res.status(403).json({
        error: 'Access denied. Only the admin account can sign in here.',
      });
    }

    clearFailures(attemptKey);

    const existingToken = parseCookies(req.headers.cookie)[config.cookieName];
    if (existingToken) {
      await db.run('DELETE FROM sessions WHERE token_hash = ?', hashToken(existingToken));
    }

    const rawToken = generateSessionToken();
    const tokenHash = hashToken(rawToken);
    const createdAt = nowISO();
    const expiresAt = new Date(Date.now() + config.sessionTtlDays * 24 * 60 * 60 * 1000).toISOString();
    const userAgent = String(req.headers['user-agent'] || '').slice(0, 250);

    await db.run(
      `INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at, user_agent)
       VALUES (?, ?, ?, ?, ?, ?)`,
      tokenHash,
      Number(user.id),
      createdAt,
      expiresAt,
      createdAt,
      userAgent
    );

    await logAudit(db, {
      actorId: Number(user.id),
      action: requireAdminRole ? 'admin_login' : 'login',
      entityType: 'user',
      entityId: Number(user.id),
      details: { username: user.username },
    });

    setSessionCookie(res, rawToken, req);
    return res.json({ user: serializeUser(user) });
  } catch (err) {
    return next(err);
  }
}

// POST /api/auth/login
router.post('/login', (req, res, next) => handleLogin(req, res, next, { requireAdminRole: false }));

// POST /api/auth/admin-login — Strictly admin accounts only (403 for members)
router.post('/admin-login', (req, res, next) => handleLogin(req, res, next, { requireAdminRole: true }));

// POST /api/auth/logout
router.post('/logout', async (req, res, next) => {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[config.cookieName];
    const db = getDb();

    if (token) {
      const tokenHash = hashToken(token);
      const session = await db.get('SELECT id, user_id FROM sessions WHERE token_hash = ?', tokenHash);
      if (session) {
        await db.run('DELETE FROM sessions WHERE id = ?', Number(session.id));
        await logAudit(db, {
          actorId: Number(session.user_id),
          action: 'logout',
          entityType: 'user',
          entityId: Number(session.user_id),
        });
      }
    }

    clearSessionCookie(res, req);
    return res.json({ ok: true, message: 'Logged out successfully.' });
  } catch (err) {
    return next(err);
  }
});

// GET /api/auth/me
router.get('/me', requireAuth, (req, res) => {
  return res.json({ user: serializeUser(req.user) });
});

// PATCH /api/auth/profile — Let user update their own Dashboard / Expense Manager name
router.patch('/profile', requireAuth, async (req, res, next) => {
  try {
    const displayName = String(req.body?.display_name || '').trim().replace(/\s+/g, ' ');
    if (!displayName || displayName.length > 60) {
      return res.status(400).json({ error: 'Name must be 1–60 characters.' });
    }
    const db = getDb();
    const ts = nowISO();
    await db.run('UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?', displayName, ts, req.user.id);
    await logAudit(db, {
      actorId: req.user.id,
      action: 'update_profile',
      entityType: 'user',
      entityId: req.user.id,
      details: { display_name: displayName },
    });
    const updated = await db.get(
      `SELECT id, username, display_name, role, is_active, last_section, created_at, updated_at
       FROM users WHERE id = ?`,
      req.user.id
    );
    return res.json({ user: serializeUser(updated) });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/change-password
router.post('/change-password', requireAuth, async (req, res, next) => {
  try {
    const currentPassword = String(req.body?.current_password || '');
    const newPassword = String(req.body?.new_password || '');
    const confirmPassword = String(req.body?.confirm_password || '');

    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Current password and new password are required.' });
    }
    if (newPassword.length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters long.' });
    }
    if (confirmPassword && newPassword !== confirmPassword) {
      return res.status(400).json({ error: 'New password and confirmation do not match.' });
    }

    const db = getDb();
    const userRow = await db.get('SELECT id, password_hash FROM users WHERE id = ?', req.user.id);
    if (!userRow || !verifyPassword(currentPassword, userRow.password_hash)) {
      return res.status(400).json({ error: 'Current password is incorrect.' });
    }

    const newHash = hashPassword(newPassword);
    const ts = nowISO();
    await db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', newHash, ts, req.user.id);
    await db.run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', req.user.id, req.sessionId);

    await logAudit(db, {
      actorId: req.user.id,
      action: 'change_password',
      entityType: 'user',
      entityId: req.user.id,
    });

    return res.json({ ok: true, message: 'Password updated successfully.' });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/register — Self-registration (always role = 'user')
router.post('/register', async (req, res, next) => {
  try {
    const displayName = String(req.body?.display_name || '').trim().replace(/\s+/g, ' ');
    const username = String(req.body?.username || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const confirmPassword = String(req.body?.confirm_password || '');

    if (!displayName || displayName.length > 60) {
      return res.status(400).json({ error: 'Please enter your name (1–60 characters).' });
    }
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
      return res.status(400).json({
        error: 'Username must be 3–32 characters using letters, numbers, dot, underscore, or hyphen.',
      });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
    }
    if (confirmPassword && password !== confirmPassword) {
      return res.status(400).json({ error: 'Password and confirmation do not match.' });
    }

    const db = getDb();
    const existing = await db.get('SELECT id FROM users WHERE LOWER(username) = LOWER(?)', username);
    if (existing) {
      return res.status(409).json({ error: 'This username is already taken. Please choose another.' });
    }

    const ts = nowISO();
    const passwordHash = hashPassword(password);
    let newUserId;

    try {
      newUserId = await db.transaction(async (tx) => {
        const uid = await tx.insertGetId(
          `INSERT INTO users (username, display_name, password_hash, role, is_active, last_section, created_at, updated_at)
           VALUES (?, ?, ?, 'user', 1, 'Home', ?, ?)`,
          username,
          displayName,
          passwordHash,
          ts,
          ts
        );
        await seedUserCategories(tx, uid, uid);
        return uid;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        return res.status(409).json({ error: 'This username is already taken. Please choose another.' });
      }
      throw err;
    }

    const existingToken = parseCookies(req.headers.cookie)[config.cookieName];
    if (existingToken) {
      await db.run('DELETE FROM sessions WHERE token_hash = ?', hashToken(existingToken));
    }

    const rawToken = generateSessionToken();
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + config.sessionTtlDays * 24 * 60 * 60 * 1000).toISOString();
    const userAgent = String(req.headers['user-agent'] || '').slice(0, 250);

    await db.run(
      `INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at, user_agent)
       VALUES (?, ?, ?, ?, ?, ?)`,
      tokenHash,
      newUserId,
      ts,
      expiresAt,
      ts,
      userAgent
    );

    await logAudit(db, {
      actorId: newUserId,
      action: 'register',
      entityType: 'user',
      entityId: newUserId,
      details: { username, display_name: displayName },
    });

    const user = await db.get(
      `SELECT id, username, display_name, role, is_active, last_section, created_at, updated_at
       FROM users WHERE id = ?`,
      newUserId
    );

    setSessionCookie(res, rawToken, req);
    return res.status(201).json({ user: serializeUser(user) });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
