'use strict';

/**
 * Interactive or environment-driven admin account setup script.
 * Works with both local SQLite and cloud PostgreSQL (DATABASE_URL).
 *
 * Usage (interactive):
 *   npm run setup-admin
 * Usage (non-interactive via env vars):
 *   ADMIN_USERNAME=kunj ADMIN_NAME="Kunj Devani" ADMIN_PASSWORD="strong-password" npm run setup-admin
 */

const readline = require('node:readline/promises');
const { stdin, stdout } = require('node:process');
const { initDatabase, seedUserCategories, logAudit, closeDb } = require('../db');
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
        username = (await rl.question('Admin username (e.g. kunj): ')).trim().toLowerCase();
      }
      if (!displayName) {
        displayName = (await rl.question('Admin display name (e.g. Kunj Devani): ')).trim();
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

  const db = await initDatabase();
  const ts = nowISO();
  const passwordHash = hashPassword(password);
  const existing = await db.get('SELECT id, username FROM users WHERE LOWER(username) = LOWER(?)', username);

  if (existing) {
    const id = Number(existing.id);
    await db.run(
      `UPDATE users
       SET display_name = ?, password_hash = ?, role = 'admin', is_active = 1, updated_at = ?
       WHERE id = ?`,
      displayName,
      passwordHash,
      ts,
      id
    );
    await db.run('DELETE FROM sessions WHERE user_id = ?', id);
    await seedUserCategories(db, id, id);
    await logAudit(db, {
      actorId: id,
      action: 'setup_admin_reset',
      entityType: 'user',
      entityId: id,
      details: { username },
    });
    console.log(`Updated existing admin account "${username}" (${db.dialect}, active sessions cleared).`);
  } else {
    const userId = await db.transaction(async (tx) => {
      const id = await tx.insertGetId(
        `INSERT INTO users (username, display_name, password_hash, role, is_active, last_section, created_at, updated_at)
         VALUES (?, ?, ?, 'admin', 1, 'Home', ?, ?)`,
        username,
        displayName,
        passwordHash,
        ts,
        ts
      );
      await seedUserCategories(tx, id, id);
      return id;
    });
    await logAudit(db, {
      actorId: userId,
      action: 'setup_admin_create',
      entityType: 'user',
      entityId: userId,
      details: { username },
    });
    console.log(`Created admin account "${username}" (ID: ${userId}, DB: ${db.dialect}).`);
  }

  await closeDb();
}

main().catch(async (err) => {
  console.error('Setup failed:', err.message);
  await closeDb();
  process.exit(1);
});
