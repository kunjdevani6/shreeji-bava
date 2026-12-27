'use strict';

const path = require('node:path');
const express = require('express');
const multer = require('multer');
const config = require('../config');
const { getDb, resolveAccessScope, canAccessExpense, logAudit, isUniqueViolation } = require('../db');
const { generateUuid } = require('../utils/crypto');
const { putReceipt, getReceiptBuffer, deleteReceipt } = require('../utils/storage');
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

function detectImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ext: '.jpg' };
  }
  if (
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: '.png' };
  }
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) {
    return { mime: 'image/gif', ext: '.gif' };
  }
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { mime: 'image/webp', ext: '.webp' };
  }
  return null;
}

async function saveReceiptFile(file) {
  const detected = detectImageType(file.buffer);
  if (!detected) {
    return { error: 'Receipt must be a valid image file (JPEG, PNG, WebP, or GIF).' };
  }
  const filename = `${generateUuid()}${detected.ext}`;
  await putReceipt(filename, file.buffer, detected.mime);
  const safeOriginal = path.basename(String(file.originalname || `receipt${detected.ext}`)).slice(0, 120);
  return {
    filename,
    originalName: safeOriginal,
    mime: detected.mime,
    size: file.buffer.length,
  };
}

const EXPENSE_SELECT = `
  SELECT
    e.id,
    e.section,
    e.owner_user_id,
    e.category_id,
    c.name AS category_name,
    c.is_archived AS category_archived,
    e.spent_by_member_id,
    m.name AS spent_by_member_name,
    m.is_archived AS spent_by_member_archived,
    e.amount_paise,
    e.expense_date,
    e.payment_method,
    e.description,
    CASE WHEN e.receipt_filename IS NOT NULL AND e.receipt_filename <> '' THEN 1 ELSE 0 END AS has_receipt,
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
  LEFT JOIN members m ON m.id = e.spent_by_member_id
  JOIN users creator ON creator.id = e.created_by
  JOIN users updater ON updater.id = e.updated_by
  LEFT JOIN users owner ON owner.id = e.owner_user_id
`;

function serializeExpense(row) {
  const hasReceipt = Number(row.has_receipt) === 1;
  const spentByMemberId = row.spent_by_member_id !== null && row.spent_by_member_id !== undefined
    ? Number(row.spent_by_member_id)
    : null;
  return {
    id: Number(row.id),
    section: row.section,
    owner_user_id: row.owner_user_id !== null ? Number(row.owner_user_id) : null,
    owner_name: row.owner_name || null,
    owner_username: row.owner_username || null,
    category_id: Number(row.category_id),
    category_name: row.category_name,
    category_archived: Number(row.category_archived) === 1,
    spent_by_member_id: spentByMemberId,
    spent_by_name: row.spent_by_member_name || row.created_by_name,
    spent_by_member_archived: Number(row.spent_by_member_archived) === 1,
    amount_paise: Number(row.amount_paise),
    expense_date: row.expense_date,
    payment_method: row.payment_method,
    description: row.description || '',
    has_receipt: hasReceipt,
    receipt_url: hasReceipt ? `/api/expenses/${Number(row.id)}/receipt` : null,
    receipt_original_name: row.receipt_original_name || null,
    receipt_mime: row.receipt_mime || null,
    receipt_size: row.receipt_size !== null ? Number(row.receipt_size) : null,
    created_by: Number(row.created_by),
    created_by_name: row.created_by_name,
    created_by_username: row.created_by_username,
    updated_by: Number(row.updated_by),
    updated_by_name: row.updated_by_name,
    updated_by_username: row.updated_by_username,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function fetchExpenseById(db, id) {
  return db.get(`${EXPENSE_SELECT} WHERE e.id = ?`, id);
}

// GET /api/expenses
router.get('/', async (req, res, next) => {
  try {
    const db = getDb();
    const scopeInfo = await resolveAccessScope(db, req.user, req.query);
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

    if (req.query.spent_by_member_id) {
      const memberId = Number.parseInt(req.query.spent_by_member_id, 10);
      if (!Number.isFinite(memberId) || memberId <= 0) {
        return res.status(400).json({ error: 'Invalid spent_by_member_id filter.' });
      }
      where.push('e.spent_by_member_id = ?');
      params.push(memberId);
    }

    if (req.query.spent_by_name) {
      where.push('LOWER(COALESCE(m.name, creator.display_name)) = LOWER(?)');
      params.push(String(req.query.spent_by_name).trim());
    }

    const q = req.query.q ? String(req.query.q).trim() : '';
    if (q) {
      const like = `%${q.replace(/[%_]/g, '\\$&').toLowerCase()}%`;
      where.push("(LOWER(e.description) LIKE ? ESCAPE '\\' OR LOWER(c.name) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(m.name, creator.display_name)) LIKE ? ESCAPE '\\')");
      params.push(like, like, like);
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const limit = Math.min(500, Math.max(1, Number.parseInt(req.query.limit || '200', 10)));
    const offset = Math.max(0, Number.parseInt(req.query.offset || '0', 10));

    const totals = await db.get(
      `SELECT COUNT(*) AS total_count, COALESCE(SUM(e.amount_paise), 0) AS total_paise
       FROM expenses e
       JOIN categories c ON c.id = e.category_id
       LEFT JOIN members m ON m.id = e.spent_by_member_id
       JOIN users creator ON creator.id = e.created_by
       ${whereSql}`,
      ...params
    );

    const rows = await db.all(
      `${EXPENSE_SELECT}
       ${whereSql}
       ORDER BY e.expense_date DESC, e.created_at DESC, e.id DESC
       LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset
    );

    return res.json({
      expenses: rows.map(serializeExpense),
      total_count: Number(totals?.total_count ?? 0),
      total_paise: Number(totals?.total_paise ?? 0),
      limit,
      offset,
      scope: scopeInfo,
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/expenses/:id
router.get('/:id', async (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid expense ID.' });
    }

    const db = getDb();
    const row = await fetchExpenseById(db, id);
    if (!row) {
      return res.status(404).json({ error: 'Expense not found.' });
    }
    if (!canAccessExpense(req.user, row)) {
      return res.status(403).json({ error: 'Forbidden: You do not have access to this expense.' });
    }

    return res.json({ expense: serializeExpense(row) });
  } catch (err) {
    return next(err);
  }
});

// GET /api/expenses/:id/receipt — Protected receipt image endpoint
router.get('/:id/receipt', async (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid expense ID.' });
    }

    const db = getDb();
    const row = await db.get(
      `SELECT id, section, owner_user_id, receipt_filename, receipt_mime, receipt_original_name
       FROM expenses
       WHERE id = ?`,
      id
    );

    if (!row) {
      return res.status(404).json({ error: 'Expense not found.' });
    }
    if (!canAccessExpense(req.user, row)) {
      return res.status(403).json({ error: 'Forbidden: You cannot view this receipt.' });
    }
    if (!row.receipt_filename) {
      return res.status(404).json({ error: 'No receipt attached to this expense.' });
    }

    const buf = await getReceiptBuffer(row.receipt_filename);
    if (!buf) {
      return res.status(404).json({ error: 'Receipt file not found.' });
    }

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', row.receipt_mime || 'application/octet-stream');
    const dlName = (row.receipt_original_name || path.basename(row.receipt_filename)).replace(/["\r\n]/g, '');
    res.setHeader('Content-Disposition', `inline; filename="${dlName}"`);

    return res.send(buf);
  } catch (err) {
    return next(err);
  }
});

// POST /api/expenses
router.post('/', handleOptionalUpload, async (req, res, next) => {
  try {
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

    if (clientRequestId) {
      const existing = await db.get(
        `${EXPENSE_SELECT} WHERE e.created_by = ? AND e.client_request_id = ?`,
        req.user.id,
        clientRequestId
      );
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

    const category = await db.get('SELECT * FROM categories WHERE id = ?', categoryId);
    if (!category) {
      return res.status(400).json({ error: 'Selected category does not exist.' });
    }
    if (category.section !== section) {
      return res.status(400).json({ error: 'Selected category does not belong to this section.' });
    }
    if (section === 'Shop' && category.owner_user_id !== null) {
      return res.status(400).json({ error: 'Invalid shared Shop category.' });
    }
    if (section !== 'Shop' && Number(category.owner_user_id) !== Number(ownerUserId)) {
      return res.status(403).json({ error: 'Forbidden: You cannot use another user\'s private category.' });
    }
    if (Number(category.is_archived) === 1) {
      return res.status(400).json({ error: 'Selected category is archived. Please choose an active category.' });
    }

    let spentByMemberId = null;
    if (body.spent_by_member_id !== undefined && body.spent_by_member_id !== null && String(body.spent_by_member_id).trim() !== '') {
      const mid = Number.parseInt(body.spent_by_member_id, 10);
      if (!Number.isFinite(mid) || mid <= 0) {
        return res.status(400).json({ error: 'Invalid person selected for Spent By.' });
      }
      const member = await db.get('SELECT * FROM members WHERE id = ?', mid);
      if (!member) {
        return res.status(400).json({ error: 'Selected person name does not exist.' });
      }
      if (req.user.role !== 'admin' && Number(member.owner_user_id) !== req.user.id) {
        return res.status(403).json({ error: 'Forbidden: You cannot use another account\'s member name.' });
      }
      if (Number(member.is_archived) === 1) {
        return res.status(400).json({ error: 'Selected name is archived. Please choose an active name.' });
      }
      spentByMemberId = Number(member.id);
    }

    let savedReceipt = null;
    if (req.file) {
      const receiptResult = await saveReceiptFile(req.file);
      if (receiptResult.error) {
        return res.status(400).json({ error: receiptResult.error });
      }
      savedReceipt = receiptResult;
    }

    const ts = nowISO();
    let newId;
    try {
      newId = await db.transaction(async (tx) => {
        const id = await tx.insertGetId(
          `INSERT INTO expenses (
            section, owner_user_id, category_id, spent_by_member_id, amount_paise, expense_date,
            payment_method, description,
            receipt_filename, receipt_original_name, receipt_mime, receipt_size,
            client_request_id, created_by, updated_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          section,
          ownerUserId,
          categoryId,
          spentByMemberId,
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
        await tx.run('UPDATE users SET last_section = ?, updated_at = ? WHERE id = ?', section, ts, req.user.id);
        return id;
      });
    } catch (err) {
      if (savedReceipt) await deleteReceipt(savedReceipt.filename);
      if (isUniqueViolation(err) && clientRequestId) {
        const existing = await db.get(
          `${EXPENSE_SELECT} WHERE e.created_by = ? AND e.client_request_id = ?`,
          req.user.id,
          clientRequestId
        );
        if (existing) {
          return res.status(200).json({ expense: serializeExpense(existing), duplicate: true });
        }
      }
      throw err;
    }

    const created = await fetchExpenseById(db, newId);
    return res.status(201).json({ expense: serializeExpense(created) });
  } catch (err) {
    return next(err);
  }
});

// PUT /api/expenses/:id
router.put('/:id', handleOptionalUpload, async (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid expense ID.' });
    }

    const db = getDb();
    const existing = await db.get('SELECT * FROM expenses WHERE id = ?', id);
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
      : (existing.owner_user_id !== null ? Number(existing.owner_user_id) : req.user.id);

    const category = await db.get('SELECT * FROM categories WHERE id = ?', categoryId);
    if (!category || category.section !== section) {
      return res.status(400).json({ error: 'Selected category does not match the chosen section.' });
    }
    if (section === 'Shop' && category.owner_user_id !== null) {
      return res.status(400).json({ error: 'Invalid shared Shop category.' });
    }
    if (section !== 'Shop' && Number(category.owner_user_id) !== Number(nextOwnerUserId)) {
      return res.status(403).json({ error: 'Forbidden: Category does not belong to this ledger.' });
    }
    if (Number(category.is_archived) === 1 && Number(category.id) !== Number(existing.category_id)) {
      return res.status(400).json({ error: 'Cannot switch to an archived category.' });
    }

    let nextSpentByMemberId = existing.spent_by_member_id !== null && existing.spent_by_member_id !== undefined
      ? Number(existing.spent_by_member_id)
      : null;
    if (body.spent_by_member_id !== undefined) {
      const rawMid = String(body.spent_by_member_id ?? '').trim();
      if (rawMid === '') {
        nextSpentByMemberId = null;
      } else {
        const mid = Number.parseInt(rawMid, 10);
        if (!Number.isFinite(mid) || mid <= 0) {
          return res.status(400).json({ error: 'Invalid person selected for Spent By.' });
        }
        const member = await db.get('SELECT * FROM members WHERE id = ?', mid);
        if (!member) {
          return res.status(400).json({ error: 'Selected person name does not exist.' });
        }
        if (req.user.role !== 'admin' && Number(member.owner_user_id) !== req.user.id && Number(member.id) !== nextSpentByMemberId) {
          return res.status(403).json({ error: 'Forbidden: You cannot use another account\'s member name.' });
        }
        if (Number(member.is_archived) === 1 && Number(member.id) !== nextSpentByMemberId) {
          return res.status(400).json({ error: 'Cannot switch to an archived name.' });
        }
        nextSpentByMemberId = Number(member.id);
      }
    }

    let nextFilename = existing.receipt_filename;
    let nextOrigName = existing.receipt_original_name;
    let nextMime = existing.receipt_mime;
    let nextSize = existing.receipt_size;
    let oldFileToDelete = null;
    let newlySavedReceipt = null;

    if (req.file) {
      const receiptResult = await saveReceiptFile(req.file);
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
      await db.run(
        `UPDATE expenses
         SET
           section = ?,
           owner_user_id = ?,
           category_id = ?,
           spent_by_member_id = ?,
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
         WHERE id = ?`,
        section,
        nextOwnerUserId,
        categoryId,
        nextSpentByMemberId,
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
        Number(existing.id)
      );
    } catch (err) {
      if (newlySavedReceipt) await deleteReceipt(newlySavedReceipt.filename);
      throw err;
    }

    if (oldFileToDelete) {
      await deleteReceipt(oldFileToDelete);
    }

    await logAudit(db, {
      actorId: req.user.id,
      action: 'update_expense',
      entityType: 'expense',
      entityId: Number(existing.id),
      details: { section, amount_paise: amountPaise, prev_amount_paise: Number(existing.amount_paise) },
    });

    const updated = await fetchExpenseById(db, Number(existing.id));
    return res.json({ expense: serializeExpense(updated) });
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/expenses/:id
router.delete('/:id', async (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid expense ID.' });
    }

    const db = getDb();
    const existing = await db.get('SELECT * FROM expenses WHERE id = ?', id);
    if (!existing) {
      return res.status(404).json({ error: 'Expense not found.' });
    }
    if (!canAccessExpense(req.user, existing)) {
      return res.status(403).json({ error: 'Forbidden: You cannot delete this expense.' });
    }

    await db.run('DELETE FROM expenses WHERE id = ?', Number(existing.id));
    if (existing.receipt_filename) {
      await deleteReceipt(existing.receipt_filename);
    }

    await logAudit(db, {
      actorId: req.user.id,
      action: 'delete_expense',
      entityType: 'expense',
      entityId: Number(existing.id),
      details: { section: existing.section, amount_paise: Number(existing.amount_paise), date: existing.expense_date },
    });

    return res.json({ ok: true, id: Number(existing.id) });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
