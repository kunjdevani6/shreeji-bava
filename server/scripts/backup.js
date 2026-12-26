'use strict';

/**
 * Atomic backup script for local SQLite Shreeji Bava database and receipt files.
 * For Supabase PostgreSQL (DATABASE_URL), use Supabase Dashboard Backups or pg_dump.
 * Usage: npm run backup
 */

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const config = require('../config');

function timestampSlug() {
  const now = new Date();
  return now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

function main() {
  if (config.databaseUrl) {
    console.log('Cloud PostgreSQL (DATABASE_URL) is enabled.');
    console.log('Back up using Supabase Dashboard -> Database -> Backups, or run:');
    console.log('  pg_dump "$DATABASE_URL" -Fc -f shreeji-bava-backup.dump');
    return;
  }

  if (!fs.existsSync(config.dbPath)) {
    console.error(`Database file not found at: ${config.dbPath}`);
    process.exit(1);
  }

  const stamp = timestampSlug();
  const targetDir = path.join(config.backupsDir, `backup-${stamp}`);
  fs.mkdirSync(targetDir, { recursive: true });

  const raw = new DatabaseSync(config.dbPath);
  const dbBackupPath = path.join(targetDir, 'shreeji-bava.sqlite');
  const escaped = dbBackupPath.replace(/'/g, "''");

  try {
    // VACUUM INTO creates a consistent atomic snapshot even while WAL is active
    raw.exec(`VACUUM INTO '${escaped}'`);
  } finally {
    raw.close();
  }

  const receiptsBackupDir = path.join(targetDir, 'receipts');
  fs.mkdirSync(receiptsBackupDir, { recursive: true });
  let copiedReceipts = 0;
  if (fs.existsSync(config.receiptsDir)) {
    for (const file of fs.readdirSync(config.receiptsDir)) {
      const src = path.join(config.receiptsDir, file);
      const dst = path.join(receiptsBackupDir, file);
      if (fs.statSync(src).isFile()) {
        fs.copyFileSync(src, dst);
        copiedReceipts += 1;
      }
    }
  }

  const manifest = {
    app: config.appName,
    created_at: new Date().toISOString(),
    db_file: 'shreeji-bava.sqlite',
    receipts_count: copiedReceipts,
  };
  fs.writeFileSync(path.join(targetDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  console.log(`Backup created successfully at: ${targetDir}`);
  console.log(`Database snapshot: ${dbBackupPath}`);
  console.log(`Receipts copied: ${copiedReceipts}`);
}

try {
  main();
} catch (err) {
  console.error('Backup failed:', err.message);
  process.exit(1);
}
