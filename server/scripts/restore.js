'use strict';

/**
 * Restore Shreeji Bava database and receipts from a backup folder.
 * IMPORTANT: Stop the running server before restoring.
 * Usage: node server/scripts/restore.js <path-to-backup-folder>
 */

const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');

function main() {
  const backupArg = process.argv[2];
  if (!backupArg) {
    console.error('Usage: node server/scripts/restore.js <path-to-backup-folder>');
    process.exit(1);
  }

  const backupDir = path.resolve(backupArg);
  const srcDb = path.join(backupDir, 'shreeji-bava.sqlite');
  const srcReceipts = path.join(backupDir, 'receipts');

  if (!fs.existsSync(srcDb)) {
    console.error(`Error: Backup database not found at ${srcDb}`);
    process.exit(1);
  }

  // Keep a safety copy of the current DB before overwriting
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  if (fs.existsSync(config.dbPath)) {
    const safetyCopy = `${config.dbPath}.pre-restore-${stamp}`;
    fs.copyFileSync(config.dbPath, safetyCopy);
    console.log(`Saved safety copy of current DB to: ${safetyCopy}`);
  }

  // Remove stale WAL/SHM files before restoring snapshot
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${config.dbPath}${suffix}`;
    if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
  }

  fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
  fs.copyFileSync(srcDb, config.dbPath);

  let restoredReceipts = 0;
  if (fs.existsSync(srcReceipts)) {
    fs.mkdirSync(config.receiptsDir, { recursive: true });
    for (const file of fs.readdirSync(srcReceipts)) {
      const src = path.join(srcReceipts, file);
      const dst = path.join(config.receiptsDir, file);
      if (fs.statSync(src).isFile()) {
        fs.copyFileSync(src, dst);
        restoredReceipts += 1;
      }
    }
  }

  console.log('Restore completed successfully.');
  console.log(`Database restored to: ${config.dbPath}`);
  console.log(`Receipts restored: ${restoredReceipts}`);
  console.log('Restart the Shreeji Bava server now.');
}

try {
  main();
} catch (err) {
  console.error('Restore failed:', err.message);
  process.exit(1);
}
