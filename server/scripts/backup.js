'use strict';

/**
 * Atomic backup script for Shreeji Bava database and receipt files.
 * Usage: npm run backup
 */

const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const { getDb, closeDb } = require('../db');

function timestampSlug() {
  const now = new Date();
  return now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

function main() {
  const stamp = timestampSlug();
  const targetDir = path.join(config.backupsDir, `backup-${stamp}`);
  fs.mkdirSync(targetDir, { recursive: true });

  const db = getDb();
  const dbBackupPath = path.join(targetDir, 'shreeji-bava.sqlite');
  const escaped = dbBackupPath.replace(/'/g, "''");

  // VACUUM INTO creates a consistent atomic snapshot even while WAL is active
  db.exec(`VACUUM INTO '${escaped}'`);
  closeDb();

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
  closeDb();
  process.exit(1);
}
