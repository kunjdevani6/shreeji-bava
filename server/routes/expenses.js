'use strict';

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const multer = require('multer');
const config = require('../config');
const { getDb, resolveAccessScope, canAccessExpense, logAudit } = require('../db');
const { generateUuid } = require('../utils/crypto');
const {
  SECTIONS,
  PAYMENT_METHODS,
  parseAmountToPaise,
  isValidISODate,
  nowISO,
} = require('../utils/format');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

router.use(requireAuth);

// Store uploads in memory so we can sniff magic bytes before writing to disk outside public/.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: config.maxReceiptBytes,
    files: 1,
  },
});

function handleOptionalUpload(req, res, next) {
  const ct = String(req.headers['content-type'] || '');
  if (!ct.includes('multipart/form-data')) {
    return next();
  }
  upload.single('receipt')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      const mb = Math.round(config.maxReceiptBytes / (1024 * 1024));
      return res.status(400).json({ error: `Receipt photo must be smaller than ${mb} MB.` });
    }
    return res.status(400).json({ error: err.message || 'Invalid receipt upload.' });
  });
}

/**
 * Inspect buffer magic bytes to verify genuine image type.
 */
function detectImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  // JPEG
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ext: '.jpg' };
  }
  // PNG
  if (
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: '.png' };
  }
  // GIF
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) {
    return { mime: 'image/gif', ext: '.gif' };
  }
  // WebP
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { mime: 'image/webp', ext: '.webp' };
  }
  return null;
}

function saveReceiptFile(file) {
  const detected = detectImageType(file.buffer);
  if (!detected) {
    return { error: 'Receipt must be a valid image file (JPEG, PNG, WebP, or GIF).' };
  }
  fs.mkdirSync(config.receiptsDir, { recursive: true });
  const filename = `${generateUuid()}${detected.ext}`;
  const fullPath = path.join(config.receiptsDir, filename);
  fs.writeFileSync(fullPath, file.buffer, { flag: 'wx' });
  const safeOriginal = path.basename(String(file.originalname || `receipt${detected.ext}`)).slice(0, 120);
  return {
    filename,
    originalName: safeOriginal,
    mime: detected.mime,
    size: file.buffer.length,
    fullPath,
  };
}

function removeReceiptFile(filename) {
  if (!filename) return;
  const safeName = path.basename(filename);
  const fullPath = path.join(config.receiptsDir, safeName);
  if (!fullPath.startsWith(config.receiptsDir)) return;
  try {
    if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
  } catch (err) {
    console.error('Failed to delete receipt file:', err.message);
  }
}

const EXPENSE_SELECT = `
  SELECT
    e.id,
    e.section,
    e.owner_user_id,
    e.category_id,
    c.name AS category_name,
    c.is_archived AS category_archived,
    e.amount_paise,
    e.expense_date,
    e.payment_method,
    e.description,
    CASE WHEN e.receipt_filename IS NOT NULL AND e.receipt_filename != '' THEN 1 ELSE 0 END AS has_receipt,
    e.receipt_original_name,
    e.receipt_mime,
    e.receipt_size,
    e.created_by,
    creator.display_name AS created_by_name,
    creator.username AS created_by_username,
    e.updated_by,
    updater.display_name AS updated_by_name,
    updater.username AS updated_by_username,
    owner.display_name AS owner_name,
    owner.username AS owner_username,
    e.created_at,
    e.updated_at
  FROM expenses e
  JOIN categories c ON c.id = e.category_id
  JOIN users creator ON creator.id = e.created_by
  JOIN users updater ON updater.id = e.updated_by
  LEFT JOIN users owner ON owner.id = e.owner_user_id
`;

function serializeExpense(row) {
  return {
    id: row.id,
    section: row.section,
    owner_user_id: row.owner_user_id,
    owner_name: row.owner_name || null,
    owner_username: row.owner_username || null,
    category_id: row.category_id,
    category_name: row.category_name,
    category_archived: row.category_archived === 1,
    amount_paise: row.amount_paise,
    expense_date: row.expense_date,
    payment_method: row.payment_method,
    description: row.description || '',
    has_receipt: row.has_receipt === 1,
    receipt_url: row.has_receipt === 1 ? `/api/expenses/${row.id}/receipt` : null,
    receipt_original_name: row.receipt_original_name || null,
    receipt_mime: row.receipt_mime || null,
    receipt_size: row.receipt_size || null,
    created_by: row.created_by,
    created_by_name: row.created_by_name,
    created_by_username: row.created_by_username,
    updated_by: row.updated_by,
    updated_by_name: row.updated_by_name,
    updated_by_username: row.updated_by_username,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function fetchExpenseById(db, id) {
  return db.prepare(`${EXPENSE_SELECT} WHERE e.id = ?`).get(id);
}

// GET /api/expenses
router.get('/', (req, res) => {
  const db = getDb();
  const scopeInfo = resolveAccessScope(db, req.user, req.query);
  if (scopeInfo.error) {
    return res.status(scopeInfo.status).json({ error: scopeInfo.error });
  }

  const where = [];
  const params = [];

  if (scopeInfo.scope !== 'all') {
    where.push("((e.section = 'Shop' AND e.owner_user_id IS NULL) OR (e.section IN ('Home', 'Family') AND e.owner_user_id = ?))");
    params.push(scopeInfo.targetUserId);
  }

  const section = req.query.section ? String(req.query.section) : '';
  if (section && section !== 'All') {
    if (!SECTIONS.includes(section)) {
      return res.status(400).json({ error: 'Invalid section filter.' });
    }
    where.push('e.section = ?');
    params.push(section);
  }

  const startDate = req.query.start_date ? String(req.query.start_date) : '';
  if (startDate) {
    if (!isValidISODate(startDate)) {
      return res.status(400).json({ error: 'Invalid start_date filter.' });
    }
    where.push('e.expense_date >= ?');
    params.push(startDate);
  }

  const endDate = req.query.end_date ? String(req.query.end_date) : '';
  if (endDate) {
    if (!isValidISODate(endDate)) {
      return res.status(400).json({ error: 'Invalid end_date filter.' });
    }
    where.push('e.expense_date <= ?');
    params.push(endDate);
  }

  if (startDate && endDate && startDate > endDate) {
    return res.status(400).json({ error: 'Start date must be on or before end date.' });
  }

  if (req.query.category_id) {
    const categoryId = Number.parseInt(req.query.category_id, 10);
    if (!Number.isFinite(categoryId) || categoryId <= 0) {
      return res.status(400).json({ error: 'Invalid category_id filter.' });
    }
    where.push('e.category_id = ?');
    params.push(categoryId);
  }

  if (req.query.category_name) {
    where.push('LOWER(c.name) = LOWER(?)');
    params.push(String(req.query.category_name).trim());
  }

  const paymentMethod = req.query.payment_method ? String(req.query.payment_method) : '';
  if (paymentMethod && paymentMethod !== 'All') {
    if (!PAYMENT_METHODS.includes(paymentMethod)) {
      return res.status(400).json({ error: 'Invalid payment_method filter.' });
    }
    where.push('e.payment_method = ?');
    params.push(paymentMethod);
  }

  const q = req.query.q ? String(req.query.q).trim() : '';
  if (q) {
    const like = `%${q.replace(/[%_]/g, '\\$&')}%`;
    where.push("(e.description LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')");
    params.push(like, like);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(500, Math.max(1, Number.parseInt(req.query.limit || '200', 10)));
  const offset = Math.max(0, Number.parseInt(req.query.offset || '0', 10));

  const totals = db.prepare(`
    SELECT COUNT(*) AS total_count, COALESCE(SUM(e.amount_paise), 0) AS total_paise
    FROM expenses e
    JOIN categories c ON c.id = e.category_id
    ${whereSql}
  `).get(...params);

  const rows = db.prepare(`
    ${EXPENSE_SELECT}
    ${whereSql}
    ORDER BY e.expense_date DESC, e.created_at DESC, e.id DESC
    LIMIT ? OFFSET ?
  `).all(...params, limit, offset);

  return res.json({
    expenses: rows.map(serializeExpense),
    total_count: totals?.total_count ?? 0,
    total_paise: totals?.total_paise ?? 0,
    limit,
    offset,
    scope: scopeInfo,
  });
});

// GET /api/expenses/:id
router.get('/:id', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid expense ID.' });
  }

  const db = getDb();
  const row = fetchExpenseById(db, id);
  if (!row) {
    return res.status(404).json({ error: 'Expense not found.' });
  }
  if (!canAccessExpense(req.user, row)) {
    return res.status(403).json({ error: 'Forbidden: You do not have access to this expense.' });
  }

  return res.json({ expense: serializeExpense(row) });
});

// GET /api/expenses/:id/receipt — Protected receipt image endpoint
router.get('/:id/receipt', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid expense ID.' });
  }

  const db = getDb();
  const row = db.prepare(`
    SELECT id, section, owner_user_id, receipt_filename, receipt_mime, receipt_original_name
    FROM expenses
    WHERE id = ?
  `).get(id);

  if (!row) {
    return res.status(404).json({ error: 'Expense not found.' });
  }
  if (!canAccessExpense(req.user, row)) {
    return res.status(403).json({ error: 'Forbidden: You cannot view this receipt.' });
  }
  if (!row.receipt_filename) {
    return res.status(404).json({ error: 'No receipt attached to this expense.' });
  }

  const safeName = path.basename(row.receipt_filename);
  const fullPath = path.join(config.receiptsDir, safeName);
  if (!fullPath.startsWith(config.receiptsDir) || !fs.existsSync(fullPath)) {
    return res.status(404).json({ error: 'Receipt file not found on server.' });
  }

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', row.receipt_mime || 'application/octet-stream');
  const dlName = (row.receipt_original_name || safeName).replace(/["\r\n]/g, '');
  res.setHeader('Content-Disposition', `inline; filename="${dlName}"`);

  return res.sendFile(fullPath);
});

// POST /api/expenses
router.post('/', handleOptionalUpload, (req, res) => {
  const db = getDb();
  const body = req.body || {};

  const amountPaise = parseAmountToPaise(body.amount);
  const section = String(body.section || '').trim();
  const categoryId = Number.parseInt(body.category_id, 10);
  const expenseDate = String(body.expense_date || '').trim();
  const paymentMethod = String(body.payment_method || '').trim();
  const description = String(body.description || '').trim().slice(0, 500);
  const clientRequestId = body.client_request_id
    ? String(body.client_request_id).trim().slice(0, 80)
    : null;

  // Idempotency check to prevent duplicate submissions on flaky mobile connections
  if (clientRequestId) {
    const existing = db.prepare(`
      ${EXPENSE_SELECT}
      WHERE e.created_by = ? AND e.client_request_id = ?
    `).get(req.user.id, clientRequestId);
    if (existing) {
      return res.status(200).json({ expense: serializeExpense(existing), duplicate: true });
    }
  }

  if (amountPaise === null) {
    return res.status(400).json({ error: 'Enter a valid amount greater than ₹0.' });
  }
  if (!SECTIONS.includes(section)) {
    return res.status(400).json({ error: 'Select a valid section (Home, Shop, or Family).' });
  }
  if (!Number.isFinite(categoryId) || categoryId <= 0) {
    return res.status(400).json({ error: 'Please select a category.' });
  }
  if (!isValidISODate(expenseDate)) {
    return res.status(400).json({ error: 'Please enter a valid date.' });
  }
  if (!PAYMENT_METHODS.includes(paymentMethod)) {
    return res.status(400).json({ error: 'Select a valid payment method.' });
  }

  const ownerUserId = section === 'Shop' ? null : req.user.id;

  const category = db.prepare('SELECT * FROM categories WHERE id = ?').get(categoryId);
  if (!category) {
    return res.status(400).json({ error: 'Selected category does not exist.' });
  }
  if (category.section !== section) {
    return res.status(400).json({ error: 'Selected category does not belong to this section.' });
  }
  if (section === 'Shop' && category.owner_user_id !== null) {
    return res.status(400).json({ error: 'Invalid shared Shop category.' });
  }
  if (section !== 'Shop' && category.owner_user_id !== ownerUserId) {
    return res.status(403).json({ error: 'Forbidden: You cannot use another user\'s private category.' });
  }
  if (category.is_archived === 1) {
    return res.status(400).json({ error: 'Selected category is archived. Please choose an active category.' });
  }

  let savedReceipt = null;
  if (req.file) {
    const receiptResult = saveReceiptFile(req.file);
    if (receiptResult.error) {
      return res.status(400).json({ error: receiptResult.error });
    }
    savedReceipt = receiptResult;
  }

  const ts = nowISO();
  let newId;
  try {
    db.exec('BEGIN IMMEDIATE');
    const result = db.prepare(`
      INSERT INTO expenses (
        section, owner_user_id, category_id, amount_paise, expense_date,
        payment_method, description,
        receipt_filename, receipt_original_name, receipt_mime, receipt_size,
        client_request_id, created_by, updated_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      section,
      ownerUserId,
      categoryId,
      amountPaise,
      expenseDate,
      paymentMethod,
      description,
      savedReceipt ? savedReceipt.filename : null,
      savedReceipt ? savedReceipt.originalName : null,
      savedReceipt ? savedReceipt.mime : null,
      savedReceipt ? savedReceipt.size : null,
      clientRequestId,
      req.user.id,
      req.user.id,
      ts,
      ts
    );
    newId = Number(result.lastInsertRowid);

    // Remember last selected section per account
    db.prepare('UPDATE users SET last_section = ?, updated_at = ? WHERE id = ?').run(section, ts, req.user.id);

    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    if (savedReceipt) removeReceiptFile(savedReceipt.filename);
    if (String(err.message || '').includes('UNIQUE constraint failed')) {
      const existing = db.prepare(`${EXPENSE_SELECT} WHERE e.created_by = ? AND e.client_request_id = ?`)
        .get(req.user.id, clientRequestId);
      if (existing) {
        return res.status(200).json({ expense: serializeExpense(existing), duplicate: true });
      }
    }
    throw err;
  }

  const created = fetchExpenseById(db, newId);
  return res.status(201).json({ expense: serializeExpense(created) });
});

// PUT /api/expenses/:id
router.put('/:id', handleOptionalUpload, (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid expense ID.' });
  }

  const db = getDb();
  const existing = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id);
  if (!existing) {
    return res.status(404).json({ error: 'Expense not found.' });
  }
  if (!canAccessExpense(req.user, existing)) {
    return res.status(403).json({ error: 'Forbidden: You cannot edit this expense.' });
  }

  const body = req.body || {};
  const amountPaise = parseAmountToPaise(body.amount);
  const section = String(body.section || existing.section).trim();
  const categoryId = Number.parseInt(body.category_id, 10);
  const expenseDate = String(body.expense_date || existing.expense_date).trim();
  const paymentMethod = String(body.payment_method || existing.payment_method).trim();
  const description = body.description !== undefined
    ? String(body.description).trim().slice(0, 500)
    : existing.description;
  const removeReceipt = body.remove_receipt === '1' || body.remove_receipt === 'true' || body.remove_receipt === true;

  if (amountPaise === null) {
    return res.status(400).json({ error: 'Enter a valid amount greater than ₹0.' });
  }
  if (!SECTIONS.includes(section)) {
    return res.status(400).json({ error: 'Select a valid section.' });
  }
  if (!Number.isFinite(categoryId) || categoryId <= 0) {
    return res.status(400).json({ error: 'Please select a category.' });
  }
  if (!isValidISODate(expenseDate)) {
    return res.status(400).json({ error: 'Please enter a valid date.' });
  }
  if (!PAYMENT_METHODS.includes(paymentMethod)) {
    return res.status(400).json({ error: 'Select a valid payment method.' });
  }

  const nextOwnerUserId = section === 'Shop'
    ? null
    : (existing.owner_user_id !== null ? existing.owner_user_id : req.user.id);

  const category = db.prepare('SELECT * FROM categories WHERE id = ?').get(categoryId);
  if (!category || category.section !== section) {
    return res.status(400).json({ error: 'Selected category does not match the chosen section.' });
  }
  if (section === 'Shop' && category.owner_user_id !== null) {
    return res.status(400).json({ error: 'Invalid shared Shop category.' });
  }
  if (section !== 'Shop' && category.owner_user_id !== nextOwnerUserId) {
    return res.status(403).json({ error: 'Forbidden: Category does not belong to this ledger.' });
  }
  // Allow retaining the expense's existing archived category when editing
  if (category.is_archived === 1 && category.id !== existing.category_id) {
    return res.status(400).json({ error: 'Cannot switch to an archived category.' });
  }

  let nextFilename = existing.receipt_filename;
  let nextOrigName = existing.receipt_original_name;
  let nextMime = existing.receipt_mime;
  let nextSize = existing.receipt_size;
  let oldFileToDelete = null;
  let newlySavedReceipt = null;

  if (req.file) {
    const receiptResult = saveReceiptFile(req.file);
    if (receiptResult.error) {
      return res.status(400).json({ error: receiptResult.error });
    }
    newlySavedReceipt = receiptResult;
    oldFileToDelete = existing.receipt_filename;
    nextFilename = receiptResult.filename;
    nextOrigName = receiptResult.originalName;
    nextMime = receiptResult.mime;
    nextSize = receiptResult.size;
  } else if (removeReceipt) {
    oldFileToDelete = existing.receipt_filename;
    nextFilename = null;
    nextOrigName = null;
    nextMime = null;
    nextSize = null;
  }

  const ts = nowISO();
  try {
    db.prepare(`
      UPDATE expenses
      SET
        section = ?,
        owner_user_id = ?,
        category_id = ?,
        amount_paise = ?,
        expense_date = ?,
        payment_method = ?,
        description = ?,
        receipt_filename = ?,
        receipt_original_name = ?,
        receipt_mime = ?,
        receipt_size = ?,
        updated_by = ?,
        updated_at = ?
      WHERE id = ?
    `).run(
      section,
      nextOwnerUserId,
      categoryId,
      amountPaise,
      expenseDate,
      paymentMethod,
      description,
      nextFilename,
      nextOrigName,
      nextMime,
      nextSize,
      req.user.id,
      ts,
      existing.id
    );
  } catch (err) {
    if (newlySavedReceipt) removeReceiptFile(newlySavedReceipt.filename);
    throw err;
  }

  if (oldFileToDelete) {
    removeReceiptFile(oldFileToDelete);
  }

  logAudit(db, {
    actorId: req.user.id,
    action: 'update_expense',
    entityType: 'expense',
    entityId: existing.id,
    details: { section, amount_paise: amountPaise, prev_amount_paise: existing.amount_paise },
  });

  const updated = fetchExpenseById(db, existing.id);
  return res.json({ expense: serializeExpense(updated) });
});

// DELETE /api/expenses/:id
router.delete('/:id', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid expense ID.' });
  }

  const db = getDb();
  const existing = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id);
  if (!existing) {
    return res.status(404).json({ error: 'Expense not found.' });
  }
  if (!canAccessExpense(req.user, existing)) {
    return res.status(403).json({ error: 'Forbidden: You cannot delete this expense.' });
  }

  db.prepare('DELETE FROM expenses WHERE id = ?').run(existing.id);
  if (existing.receipt_filename) {
    removeReceiptFile(existing.receipt_filename);
  }

  logAudit(db, {
    actorId: req.user.id,
    action: 'delete_expense',
    entityType: 'expense',
    entityId: existing.id,
    details: { section: existing.section, amount_paise: existing.amount_paise, date: existing.expense_date },
  });

  return res.json({ ok: true, id: existing.id });
});

module.exports = router;
