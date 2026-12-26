'use strict';

const express = require('express');
const config = require('../config');
const { getDb, seedUserCategories, logAudit } = require('../db');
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

// Lightweight in-memory brute-force protection for login attempts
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
    id: u.id,
    username: u.username,
    display_name: u.display_name,
    role: u.role,
    is_active: Boolean(u.is_active),
    last_section: u.last_section,
    created_at: u.created_at,
    updated_at: u.updated_at,
  };
}

// POST /api/auth/login
router.post('/login', (req, res) => {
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
  const user = db.prepare(`
    SELECT id, username, display_name, password_hash, role, is_active, last_section, created_at, updated_at
    FROM users
    WHERE username = ? COLLATE NOCASE
  `).get(username);

  if (!user || !verifyPassword(password, user.password_hash)) {
    recordFailure(attemptKey);
    return res.status(401).json({ error: 'Invalid username or password.' });
  }

  if (user.is_active !== 1) {
    return res.status(403).json({
      error: 'This account is disabled. Please contact the admin.',
    });
  }

  clearFailures(attemptKey);

  // Clean up any existing session token from the same browser before issuing a new one
  const existingToken = parseCookies(req.headers.cookie)[config.cookieName];
  if (existingToken) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(existingToken));
  }

  const rawToken = generateSessionToken();
  const tokenHash = hashToken(rawToken);
  const createdAt = nowISO();
  const expiresAt = new Date(Date.now() + config.sessionTtlDays * 24 * 60 * 60 * 1000).toISOString();
  const userAgent = String(req.headers['user-agent'] || '').slice(0, 250);

  db.prepare(`
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at, user_agent)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(tokenHash, user.id, createdAt, expiresAt, createdAt, userAgent);

  logAudit(db, {
    actorId: user.id,
    action: 'login',
    entityType: 'user',
    entityId: user.id,
    details: { username: user.username },
  });

  setSessionCookie(res, rawToken, req);
  return res.json({ user: serializeUser(user) });
});

// POST /api/auth/logout
router.post('/logout', (req, res) => {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[config.cookieName];
  const db = getDb();

  if (token) {
    const tokenHash = hashToken(token);
    const session = db.prepare('SELECT id, user_id FROM sessions WHERE token_hash = ?').get(tokenHash);
    if (session) {
      db.prepare('DELETE FROM sessions WHERE id = ?').run(session.id);
      logAudit(db, {
        actorId: session.user_id,
        action: 'logout',
        entityType: 'user',
        entityId: session.user_id,
      });
    }
  }

  clearSessionCookie(res, req);
  return res.json({ ok: true, message: 'Logged out successfully.' });
});

// GET /api/auth/me
router.get('/me', requireAuth, (req, res) => {
  return res.json({ user: serializeUser(req.user) });
});

// POST /api/auth/change-password
router.post('/change-password', requireAuth, (req, res) => {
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
  const userRow = db.prepare('SELECT id, password_hash FROM users WHERE id = ?').get(req.user.id);
  if (!userRow || !verifyPassword(currentPassword, userRow.password_hash)) {
    return res.status(400).json({ error: 'Current password is incorrect.' });
  }

  const newHash = hashPassword(newPassword);
  const ts = nowISO();
  db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(newHash, ts, req.user.id);

  // Revoke all other sessions for this user, keep current session active
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(req.user.id, req.sessionId);

  logAudit(db, {
    actorId: req.user.id,
    action: 'change_password',
    entityType: 'user',
    entityId: req.user.id,
  });

  return res.json({ ok: true, message: 'Password updated successfully.' });
});

// POST /api/auth/register — Self-registration for personal account (always role = 'user')
router.post('/register', (req, res) => {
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
  const existing = db.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE').get(username);
  if (existing) {
    return res.status(409).json({ error: 'This username is already taken. Please choose another.' });
  }

  const ts = nowISO();
  const passwordHash = hashPassword(password);
  let newUserId;

  db.exec('BEGIN IMMEDIATE');
  try {
    // Always enforce role = 'user' on self-registration (never trust client role field)
    const result = db.prepare(`
      INSERT INTO users (username, display_name, password_hash, role, is_active, last_section, created_at, updated_at)
      VALUES (?, ?, ?, 'user', 1, 'Home', ?, ?)
    `).run(username, displayName, passwordHash, ts, ts);
    newUserId = Number(result.lastInsertRowid);
    seedUserCategories(db, newUserId, newUserId);
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    if (String(err.message || '').includes('UNIQUE constraint failed')) {
      return res.status(409).json({ error: 'This username is already taken. Please choose another.' });
    }
    throw err;
  }

  // Clear any old browser session cookie before issuing the new user's session
  const existingToken = parseCookies(req.headers.cookie)[config.cookieName];
  if (existingToken) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(existingToken));
  }

  const rawToken = generateSessionToken();
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + config.sessionTtlDays * 24 * 60 * 60 * 1000).toISOString();
  const userAgent = String(req.headers['user-agent'] || '').slice(0, 250);

  db.prepare(`
    INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at, user_agent)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(tokenHash, newUserId, ts, expiresAt, ts, userAgent);

  logAudit(db, {
    actorId: newUserId,
    action: 'register',
    entityType: 'user',
    entityId: newUserId,
    details: { username, display_name: displayName },
  });

  const user = db.prepare(`
    SELECT id, username, display_name, role, is_active, last_section, created_at, updated_at
    FROM users WHERE id = ?
  `).get(newUserId);

  setSessionCookie(res, rawToken, req);
  return res.status(201).json({ user: serializeUser(user) });
});

module.exports = router;
