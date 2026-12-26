'use strict';

const express = require('express');
const { getDb, resolveAccessScope, canManageCategory, logAudit } = require('../db');
const { SECTIONS, nowISO } = require('../utils/format');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

router.use(requireAuth);

// GET /api/categories
router.get('/', async (req, res, next) => {
  try {
    const db = getDb();
    const scopeInfo = await resolveAccessScope(db, req.user, req.query);
    if (scopeInfo.error) {
      return res.status(scopeInfo.status).json({ error: scopeInfo.error });
    }

    const section = req.query.section ? String(req.query.section) : '';
    if (section && !SECTIONS.includes(section)) {
      return res.status(400).json({ error: 'Invalid section.' });
    }

    const includeArchived = req.query.include_archived === '1' || req.query.include_archived === 'true';

    const where = [];
    const params = [];

    if (scopeInfo.scope === 'all') {
      if (section) {
        where.push('c.section = ?');
        params.push(section);
      }
    } else {
      const uid = scopeInfo.targetUserId;
      if (section === 'Shop') {
        where.push("c.section = 'Shop' AND c.owner_user_id IS NULL");
      } else if (section === 'Home' || section === 'Family') {
        where.push('c.section = ? AND c.owner_user_id = ?');
        params.push(section, uid);
      } else {
        where.push("((c.section = 'Shop' AND c.owner_user_id IS NULL) OR (c.section IN ('Home', 'Family') AND c.owner_user_id = ?))");
        params.push(uid);
      }
    }

    if (!includeArchived) {
      where.push('c.is_archived = 0');
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = await db.all(
      `SELECT
        c.id,
        c.section,
        c.owner_user_id,
        c.name,
        c.is_archived,
        c.sort_order,
        c.created_at,
        c.updated_at,
        u.display_name AS owner_name,
        (SELECT COUNT(*) FROM expenses e WHERE e.category_id = c.id) AS expense_count
      FROM categories c
      LEFT JOIN users u ON u.id = c.owner_user_id
      ${whereSql}
      ORDER BY
        CASE c.section WHEN 'Home' THEN 1 WHEN 'Shop' THEN 2 WHEN 'Family' THEN 3 ELSE 4 END,
        c.is_archived ASC,
        c.sort_order ASC,
        LOWER(c.name) ASC`,
      ...params
    );

    const categories = rows.map((row) => ({
      ...row,
      id: Number(row.id),
      owner_user_id: row.owner_user_id !== null ? Number(row.owner_user_id) : null,
      sort_order: Number(row.sort_order),
      expense_count: Number(row.expense_count ?? 0),
      is_archived: Number(row.is_archived) === 1,
      can_manage: canManageCategory(req.user, row.section, row.owner_user_id !== null ? Number(row.owner_user_id) : null),
    }));

    return res.json({ categories, scope: scopeInfo });
  } catch (err) {
    return next(err);
  }
});

// POST /api/categories
router.post('/', async (req, res, next) => {
  try {
    const section = String(req.body?.section || '').trim();
    const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ');

    if (!SECTIONS.includes(section)) {
      return res.status(400).json({ error: 'Section must be Home, Shop, or Family.' });
    }
    if (!name || name.length > 60) {
      return res.status(400).json({ error: 'Category name is required (1–60 characters).' });
    }

    if (section === 'Shop' && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Only the admin can add shared Shop categories.' });
    }

    const db = getDb();
    let ownerUserId = null;
    if (section !== 'Shop') {
      ownerUserId = req.user.id;
      if (req.user.role === 'admin' && req.body?.owner_user_id) {
        const targetId = Number.parseInt(req.body.owner_user_id, 10);
        const exists = await db.get('SELECT id FROM users WHERE id = ?', targetId);
        if (!exists) return res.status(404).json({ error: 'Owner account not found.' });
        ownerUserId = targetId;
      }
    }

    const duplicate = await db.get(
      `SELECT id, is_archived FROM categories
       WHERE section = ? AND COALESCE(owner_user_id, 0) = ? AND LOWER(name) = LOWER(?)`,
      section,
      ownerUserId ?? 0,
      name
    );

    if (duplicate) {
      return res.status(409).json({
        error: Number(duplicate.is_archived) === 1
          ? 'An archived category with this name already exists. You can restore it instead.'
          : 'A category with this name already exists in this section.',
      });
    }

    const maxSort = await db.get(
      `SELECT COALESCE(MAX(sort_order), 0) AS max_sort
       FROM categories
       WHERE section = ? AND COALESCE(owner_user_id, 0) = ?`,
      section,
      ownerUserId ?? 0
    );

    const ts = nowISO();
    const newId = await db.insertGetId(
      `INSERT INTO categories (section, owner_user_id, name, is_archived, sort_order, created_by, created_at, updated_at)
       VALUES (?, ?, ?, 0, ?, ?, ?, ?)`,
      section,
      ownerUserId,
      name,
      Number(maxSort?.max_sort || 0) + 10,
      req.user.id,
      ts,
      ts
    );

    const created = await db.get('SELECT * FROM categories WHERE id = ?', newId);
    await logAudit(db, {
      actorId: req.user.id,
      action: 'create_category',
      entityType: 'category',
      entityId: newId,
      details: { section, name },
    });

    const createdOwner = created.owner_user_id !== null ? Number(created.owner_user_id) : null;
    return res.status(201).json({
      category: {
        ...created,
        id: Number(created.id),
        owner_user_id: createdOwner,
        sort_order: Number(created.sort_order),
        is_archived: false,
        expense_count: 0,
        can_manage: canManageCategory(req.user, created.section, createdOwner),
      },
    });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/categories/:id
router.patch('/:id', async (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid category ID.' });
    }

    const db = getDb();
    const cat = await db.get('SELECT * FROM categories WHERE id = ?', id);
    if (!cat) {
      return res.status(404).json({ error: 'Category not found.' });
    }

    const ownerId = cat.owner_user_id !== null ? Number(cat.owner_user_id) : null;
    if (!canManageCategory(req.user, cat.section, ownerId)) {
      return res.status(403).json({
        error: cat.section === 'Shop'
          ? 'Only the admin can modify shared Shop categories.'
          : 'Forbidden: You cannot modify another user\'s category.',
      });
    }

    const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ');
    if (!name || name.length > 60) {
      return res.status(400).json({ error: 'Category name is required (1–60 characters).' });
    }

    const duplicate = await db.get(
      `SELECT id FROM categories
       WHERE section = ? AND COALESCE(owner_user_id, 0) = ? AND LOWER(name) = LOWER(?) AND id <> ?`,
      cat.section,
      ownerId ?? 0,
      name,
      Number(cat.id)
    );

    if (duplicate) {
      return res.status(409).json({ error: 'Another category with this name already exists in this section.' });
    }

    const ts = nowISO();
    await db.run('UPDATE categories SET name = ?, updated_at = ? WHERE id = ?', name, ts, Number(cat.id));

    await logAudit(db, {
      actorId: req.user.id,
      action: 'rename_category',
      entityType: 'category',
      entityId: Number(cat.id),
      details: { from: cat.name, to: name, section: cat.section },
    });

    const updated = await db.get(
      `SELECT c.*, (SELECT COUNT(*) FROM expenses e WHERE e.category_id = c.id) AS expense_count
       FROM categories c WHERE c.id = ?`,
      Number(cat.id)
    );

    return res.json({
      category: {
        ...updated,
        id: Number(updated.id),
        owner_user_id: updated.owner_user_id !== null ? Number(updated.owner_user_id) : null,
        expense_count: Number(updated.expense_count ?? 0),
        is_archived: Number(updated.is_archived) === 1,
        can_manage: true,
      },
    });
  } catch (err) {
    return next(err);
  }
});

async function setArchiveState(req, res, next, archived) {
  try {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid category ID.' });
    }

    const db = getDb();
    const cat = await db.get('SELECT * FROM categories WHERE id = ?', id);
    if (!cat) {
      return res.status(404).json({ error: 'Category not found.' });
    }

    const ownerId = cat.owner_user_id !== null ? Number(cat.owner_user_id) : null;
    if (!canManageCategory(req.user, cat.section, ownerId)) {
      return res.status(403).json({
        error: cat.section === 'Shop'
          ? 'Only the admin can archive shared Shop categories.'
          : 'Forbidden: You cannot modify another user\'s category.',
      });
    }

    const ts = nowISO();
    await db.run(
      'UPDATE categories SET is_archived = ?, updated_at = ? WHERE id = ?',
      archived ? 1 : 0,
      ts,
      Number(cat.id)
    );

    await logAudit(db, {
      actorId: req.user.id,
      action: archived ? 'archive_category' : 'unarchive_category',
      entityType: 'category',
      entityId: Number(cat.id),
      details: { name: cat.name, section: cat.section },
    });

    const updated = await db.get(
      `SELECT c.*, (SELECT COUNT(*) FROM expenses e WHERE e.category_id = c.id) AS expense_count
       FROM categories c WHERE c.id = ?`,
      Number(cat.id)
    );

    return res.json({
      category: {
        ...updated,
        id: Number(updated.id),
        owner_user_id: updated.owner_user_id !== null ? Number(updated.owner_user_id) : null,
        expense_count: Number(updated.expense_count ?? 0),
        is_archived: Number(updated.is_archived) === 1,
        can_manage: true,
      },
    });
  } catch (err) {
    return next(err);
  }
}

router.post('/:id/archive', (req, res, next) => setArchiveState(req, res, next, true));
router.post('/:id/unarchive', (req, res, next) => setArchiveState(req, res, next, false));

module.exports = router;
