'use strict';

/**
 * Interactive or environment-driven admin account setup script.
 * Usage (interactive):
 *   npm run setup-admin
 * Usage (non-interactive via env vars):
 *   ADMIN_USERNAME=owner ADMIN_NAME="Owner" ADMIN_PASSWORD="strong-password" npm run setup-admin
 */

const readline = require('node:readline/promises');
const { stdin, stdout } = require('node:process');
const { getDb, seedUserCategories, logAudit, closeDb } = require('../db');
const { hashPassword } = require('../utils/crypto');
const { nowISO } = require('../utils/format');

async function main() {
  let username = (process.env.ADMIN_USERNAME || '').trim().toLowerCase();
  let displayName = (process.env.ADMIN_NAME || '').trim();
  let password = process.env.ADMIN_PASSWORD || '';

  if (!username || !displayName || !password) {
    const rl = readline.createInterface({ input: stdin, output: stdout });
    try {
      if (!username) {
        username = (await rl.question('Admin username (e.g. admin): ')).trim().toLowerCase();
      }
      if (!displayName) {
        displayName = (await rl.question('Admin display name (e.g. Family Admin): ')).trim();
      }
      if (!password) {
        password = await rl.question('Admin password (min 6 characters): ');
      }
    } finally {
      rl.close();
    }
  }

  if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
    console.error('Error: Username must be 3–32 characters (letters, numbers, dot, underscore, hyphen).');
    process.exit(1);
  }
  if (!displayName) {
    console.error('Error: Display name is required.');
    process.exit(1);
  }
  if (password.length < 6) {
    console.error('Error: Password must be at least 6 characters.');
    process.exit(1);
  }

  const db = getDb();
  const ts = nowISO();
  const passwordHash = hashPassword(password);
  const existing = db.prepare('SELECT id, username FROM users WHERE username = ? COLLATE NOCASE').get(username);

  if (existing) {
    db.prepare(`
      UPDATE users
      SET display_name = ?, password_hash = ?, role = 'admin', is_active = 1, updated_at = ?
      WHERE id = ?
    `).run(displayName, passwordHash, ts, existing.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(existing.id);
    seedUserCategories(db, existing.id, existing.id);
    logAudit(db, {
      actorId: existing.id,
      action: 'setup_admin_reset',
      entityType: 'user',
      entityId: existing.id,
      details: { username },
    });
    console.log(`Updated existing admin account "${username}" (active sessions cleared).`);
  } else {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = db.prepare(`
        INSERT INTO users (username, display_name, password_hash, role, is_active, last_section, created_at, updated_at)
        VALUES (?, ?, ?, 'admin', 1, 'Home', ?, ?)
      `).run(username, displayName, passwordHash, ts, ts);
      const userId = Number(result.lastInsertRowid);
      seedUserCategories(db, userId, userId);
      db.exec('COMMIT');
      logAudit(db, {
        actorId: userId,
        action: 'setup_admin_create',
        entityType: 'user',
        entityId: userId,
        details: { username },
      });
      console.log(`Created admin account "${username}" (ID: ${userId}).`);
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  closeDb();
}

main().catch((err) => {
  console.error('Setup failed:', err.message);
  closeDb();
  process.exit(1);
});
