'use strict';

const express = require('express');
const { getDb, resolveAccessScope, canManageCategory, logAudit } = require('../db');
const { SECTIONS, nowISO } = require('../utils/format');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

router.use(requireAuth);

// GET /api/categories
// Query params: section (optional), include_archived (0|1), scope/user_id (admin only)
router.get('/', (req, res) => {
  const db = getDb();
  const scopeInfo = resolveAccessScope(db, req.user, req.query);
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
    // Admin combined view: Shop + all users' Home/Family categories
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

  const rows = db.prepare(`
    SELECT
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
    WHERE ${where.join(' AND ')}
    ORDER BY
      CASE c.section WHEN 'Home' THEN 1 WHEN 'Shop' THEN 2 WHEN 'Family' THEN 3 ELSE 4 END,
      c.is_archived ASC,
      c.sort_order ASC,
      LOWER(c.name) ASC
  `).all(...params);

  const categories = rows.map((row) => ({
    ...row,
    is_archived: row.is_archived === 1,
    can_manage: canManageCategory(req.user, row.section, row.owner_user_id),
  }));

  return res.json({ categories, scope: scopeInfo });
});

// POST /api/categories
router.post('/', (req, res) => {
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
      const exists = db.prepare('SELECT id FROM users WHERE id = ?').get(targetId);
      if (!exists) return res.status(404).json({ error: 'Owner account not found.' });
      ownerUserId = targetId;
    }
  }

  const duplicate = db.prepare(`
    SELECT id, is_archived FROM categories
    WHERE section = ? AND COALESCE(owner_user_id, 0) = ? AND LOWER(name) = LOWER(?)
  `).get(section, ownerUserId ?? 0, name);

  if (duplicate) {
    return res.status(409).json({
      error: duplicate.is_archived
        ? 'An archived category with this name already exists. You can restore it instead.'
        : 'A category with this name already exists in this section.',
    });
  }

  const maxSort = db.prepare(`
    SELECT COALESCE(MAX(sort_order), 0) AS max_sort
    FROM categories
    WHERE section = ? AND COALESCE(owner_user_id, 0) = ?
  `).get(section, ownerUserId ?? 0);

  const ts = nowISO();
  const result = db.prepare(`
    INSERT INTO categories (section, owner_user_id, name, is_archived, sort_order, created_by, created_at, updated_at)
    VALUES (?, ?, ?, 0, ?, ?, ?, ?)
  `).run(section, ownerUserId, name, (maxSort?.max_sort || 0) + 10, req.user.id, ts, ts);

  const created = db.prepare('SELECT * FROM categories WHERE id = ?').get(result.lastInsertRowid);
  logAudit(db, {
    actorId: req.user.id,
    action: 'create_category',
    entityType: 'category',
    entityId: created.id,
    details: { section, name },
  });

  return res.status(201).json({
    category: {
      ...created,
      is_archived: false,
      expense_count: 0,
      can_manage: canManageCategory(req.user, created.section, created.owner_user_id),
    },
  });
});

// PATCH /api/categories/:id (rename)
router.patch('/:id', (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid category ID.' });
  }

  const db = getDb();
  const cat = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
  if (!cat) {
    return res.status(404).json({ error: 'Category not found.' });
  }

  if (!canManageCategory(req.user, cat.section, cat.owner_user_id)) {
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

  const duplicate = db.prepare(`
    SELECT id FROM categories
    WHERE section = ? AND COALESCE(owner_user_id, 0) = ? AND LOWER(name) = LOWER(?) AND id != ?
  `).get(cat.section, cat.owner_user_id ?? 0, name, cat.id);

  if (duplicate) {
    return res.status(409).json({ error: 'Another category with this name already exists in this section.' });
  }

  const ts = nowISO();
  db.prepare('UPDATE categories SET name = ?, updated_at = ? WHERE id = ?').run(name, ts, cat.id);

  logAudit(db, {
    actorId: req.user.id,
    action: 'rename_category',
    entityType: 'category',
    entityId: cat.id,
    details: { from: cat.name, to: name, section: cat.section },
  });

  const updated = db.prepare(`
    SELECT c.*, (SELECT COUNT(*) FROM expenses e WHERE e.category_id = c.id) AS expense_count
    FROM categories c WHERE c.id = ?
  `).get(cat.id);

  return res.json({
    category: {
      ...updated,
      is_archived: updated.is_archived === 1,
      can_manage: true,
    },
  });
});

function setArchiveState(req, res, archived) {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isFinite(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid category ID.' });
  }

  const db = getDb();
  const cat = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
  if (!cat) {
    return res.status(404).json({ error: 'Category not found.' });
  }

  if (!canManageCategory(req.user, cat.section, cat.owner_user_id)) {
    return res.status(403).json({
      error: cat.section === 'Shop'
        ? 'Only the admin can archive shared Shop categories.'
        : 'Forbidden: You cannot modify another user\'s category.',
    });
  }

  const ts = nowISO();
  db.prepare('UPDATE categories SET is_archived = ?, updated_at = ? WHERE id = ?').run(archived ? 1 : 0, ts, cat.id);

  logAudit(db, {
    actorId: req.user.id,
    action: archived ? 'archive_category' : 'unarchive_category',
    entityType: 'category',
    entityId: cat.id,
    details: { name: cat.name, section: cat.section },
  });

  const updated = db.prepare(`
    SELECT c.*, (SELECT COUNT(*) FROM expenses e WHERE e.category_id = c.id) AS expense_count
    FROM categories c WHERE c.id = ?
  `).get(cat.id);

  return res.json({
    category: {
      ...updated,
      is_archived: updated.is_archived === 1,
      can_manage: true,
    },
  });
}

router.post('/:id/archive', (req, res) => setArchiveState(req, res, true));
router.post('/:id/unarchive', (req, res) => setArchiveState(req, res, false));

module.exports = router;
