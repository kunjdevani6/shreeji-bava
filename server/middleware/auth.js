'use strict';

const config = require('../config');
const { getDb } = require('../db');
const { hashToken } = require('../utils/crypto');
const { nowISO } = require('../utils/format');

function parseCookies(cookieHeader) {
  const cookies = Object.create(null);
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

function setSessionCookie(res, token, req) {
  const maxAgeSeconds = config.sessionTtlDays * 24 * 60 * 60;
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const useSecure = config.cookieSecure || isHttps;
  const parts = [
    `${config.cookieName}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (useSecure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res, req) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const useSecure = config.cookieSecure || isHttps;
  const parts = [
    `${config.cookieName}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (useSecure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function csrfCheck(req, res, next) {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return next();
  }

  const origin = req.headers.origin;
  const host = req.headers.host;

  if (origin) {
    try {
      const originUrl = new URL(origin);
      const originHost = originUrl.host;
      const allowed = originHost === host || config.allowedOrigins.includes(origin);
      if (!allowed) {
        return res.status(403).json({ error: 'Invalid request origin.' });
      }
    } catch {
      return res.status(403).json({ error: 'Malformed Origin header.' });
    }
  }

  const xrw = req.headers['x-requested-with'];
  if (!xrw && !origin) {
    return res.status(403).json({ error: 'Missing required request verification header.' });
  }

  return next();
}

function noStore(req, res, next) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
}

async function requireAuth(req, res, next) {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[config.cookieName];
    if (!token) {
      return res.status(401).json({ error: 'Authentication required. Please log in.' });
    }

    const tokenHash = hashToken(token);
    const db = getDb();
    const row = await db.get(
      `SELECT
        s.id AS session_id,
        s.expires_at,
        u.id AS user_id,
        u.username,
        u.display_name,
        u.role,
        u.is_active,
        u.last_section,
        u.created_at,
        u.updated_at
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?`,
      tokenHash
    );

    if (!row) {
      clearSessionCookie(res, req);
      return res.status(401).json({ error: 'Session expired or invalid. Please log in again.' });
    }

    const now = nowISO();
    const isActive = Number(row.is_active) === 1;
    if (row.expires_at <= now || !isActive) {
      await db.run('DELETE FROM sessions WHERE id = ?', Number(row.session_id));
      clearSessionCookie(res, req);
      return res.status(401).json({
        error: !isActive
          ? 'Your account has been disabled. Please contact the admin.'
          : 'Session expired. Please log in again.',
      });
    }

    await db.run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', now, Number(row.session_id));

    req.sessionId = Number(row.session_id);
    req.sessionTokenHash = tokenHash;
    req.user = {
      id: Number(row.user_id),
      username: row.username,
      display_name: row.display_name,
      role: row.role,
      is_active: isActive,
      last_section: row.last_section,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };

    return next();
  } catch (err) {
    return next(err);
  }
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Forbidden: Admin access required.' });
  }
  return next();
}

module.exports = {
  parseCookies,
  setSessionCookie,
  clearSessionCookie,
  csrfCheck,
  noStore,
  requireAuth,
  requireAdmin,
};
