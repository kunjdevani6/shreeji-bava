'use strict';

/**
 * Receipt file storage adapter.
 * - Cloud mode (Render Free + Supabase Storage): when SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY
 *   are set, stores receipts inside a PRIVATE Supabase Storage bucket via REST API.
 * - Local mode: stores receipts on disk inside config.receiptsDir (outside public/).
 *
 * Security: Receipts are NEVER exposed via a public URL. The server checks user/admin
 * permissions on every GET /api/expenses/:id/receipt before fetching and streaming the bytes.
 */

const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');

function isSupabaseStorageEnabled() {
  return Boolean(config.supabaseUrl && config.supabaseServiceKey);
}

function supabaseObjectUrl(filename) {
  const base = config.supabaseUrl.replace(/\/+$/, '');
  const bucket = encodeURIComponent(config.supabaseReceiptsBucket);
  const key = encodeURIComponent(path.basename(filename));
  return `${base}/storage/v1/object/${bucket}/${key}`;
}

function supabaseHeaders(extra = {}) {
  return {
    Authorization: `Bearer ${config.supabaseServiceKey}`,
    apikey: config.supabaseServiceKey,
    ...extra,
  };
}

async function putReceipt(filename, buffer, mimeType) {
  const safeName = path.basename(filename);

  if (isSupabaseStorageEnabled()) {
    const res = await fetch(supabaseObjectUrl(safeName), {
      method: 'POST',
      headers: supabaseHeaders({
        'Content-Type': mimeType || 'application/octet-stream',
        'x-upsert': 'false',
      }),
      body: buffer,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Supabase Storage upload failed (${res.status}): ${body.slice(0, 200)}`);
    }
    return { storage: 'supabase', filename: safeName };
  }

  fs.mkdirSync(config.receiptsDir, { recursive: true });
  const fullPath = path.join(config.receiptsDir, safeName);
  fs.writeFileSync(fullPath, buffer, { flag: 'wx' });
  return { storage: 'local', filename: safeName };
}

async function getReceiptBuffer(filename) {
  const safeName = path.basename(filename);

  if (isSupabaseStorageEnabled()) {
    const base = config.supabaseUrl.replace(/\/+$/, '');
    const bucket = encodeURIComponent(config.supabaseReceiptsBucket);
    const key = encodeURIComponent(safeName);
    const res = await fetch(`${base}/storage/v1/object/authenticated/${bucket}/${key}`, {
      method: 'GET',
      headers: supabaseHeaders(),
    });
    if (res.status === 404 || res.status === 400) return null;
    if (!res.ok) {
      throw new Error(`Supabase Storage download failed (${res.status})`);
    }
    const arr = await res.arrayBuffer();
    return Buffer.from(arr);
  }

  const fullPath = path.join(config.receiptsDir, safeName);
  if (!fullPath.startsWith(config.receiptsDir) || !fs.existsSync(fullPath)) {
    return null;
  }
  return fs.readFileSync(fullPath);
}

async function deleteReceipt(filename) {
  if (!filename) return;
  const safeName = path.basename(filename);

  if (isSupabaseStorageEnabled()) {
    try {
      await fetch(supabaseObjectUrl(safeName), {
        method: 'DELETE',
        headers: supabaseHeaders(),
      });
    } catch (err) {
      console.error('Supabase Storage delete failed:', err.message);
    }
    return;
  }

  const fullPath = path.join(config.receiptsDir, safeName);
  if (!fullPath.startsWith(config.receiptsDir)) return;
  try {
    if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
  } catch (err) {
    console.error('Failed to delete local receipt file:', err.message);
  }
}

module.exports = {
  isSupabaseStorageEnabled,
  putReceipt,
  getReceiptBuffer,
  deleteReceipt,
};
