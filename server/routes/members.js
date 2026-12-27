'use strict';

const express = require('express');
const { getDb, resolveAccessScope, logAudit, isUniqueViolation } = require('../db');
const { nowISO } = require('../utils/format');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

router.use(requireAuth);

// GET /api/members — list member ("Spent By") names for current account (or admin scope)
router.get('/', async (req, res, next) => {
  try {
    const db = getDb();
    const scopeInfo = await resolveAccessScope(db, req.user, req.query);
    if (scopeInfo.error) {
      return res.status(scopeInfo.status).json({ error: scopeInfo.error });
    }

    const includeArchived = req.query.include_archived === '1' || req.query.include_archived === 'true';
    const where = [];
    const params = [];

    if (scopeInfo.scope !== 'all') {
      where.push('m.owner_user_id = ?');
      params.push(scopeInfo.targetUserId);
    }
    if (!includeArchived) {
      where.push('m.is_archived = 0');
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = await db.all(
      `SELECT
        m.id,
        m.owner_user_id,
        m.name,
        m.is_archived,
        m.created_at,
        m.updated_at,
        u.display_name AS owner_name,
        (SELECT COUNT(*) FROM expenses e WHERE e.spent_by_member_id = m.id) AS expense_count,
        (SELECT COALESCE(SUM(e.amount_paise), 0) FROM expenses e WHERE e.spent_by_member_id = m.id) AS total_paise
      FROM members m
      JOIN users u ON u.id = m.owner_user_id
      ${whereSql}
      ORDER BY m.is_archived ASC, LOWER(m.name) ASC`,
      ...params
    );

    const members = rows.map((row) => ({
      id: Number(row.id),
      owner_user_id: Number(row.owner_user_id),
      owner_name: row.owner_name,
      name: row.name,
      is_archived: Number(row.is_archived) === 1,
      expense_count: Number(row.expense_count ?? 0),
      total_paise: Number(row.total_paise ?? 0),
      created_at: row.created_at,
      updated_at: row.updated_at,
      can_manage: req.user.role === 'admin' || Number(row.owner_user_id) === req.user.id,
    }));

    return res.json({ members, scope: scopeInfo });
  } catch (err) {
    return next(err);
  }
});

// POST /api/members — add a new person name to the current account (or specified user for admin)
router.post('/', async (req, res, next) => {
  try {
    const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ');
    if (!name || name.length > 50) {
      return res.status(400).json({ error: 'Name is required (1–50 characters).' });
    }

    const db = getDb();
    let ownerUserId = req.user.id;
    if (req.user.role === 'admin' && req.body?.owner_user_id) {
      const targetId = Number.parseInt(req.body.owner_user_id, 10);
      const exists = await db.get('SELECT id FROM users WHERE id = ?', targetId);
      if (!exists) return res.status(404).json({ error: 'Account not found.' });
      ownerUserId = targetId;
    }

    const duplicate = await db.get(
      'SELECT id, is_archived FROM members WHERE owner_user_id = ? AND LOWER(name) = LOWER(?)',
      ownerUserId,
      name
    );
    if (duplicate) {
      return res.status(409).json({
        error: Number(duplicate.is_archived) === 1
          ? 'This name is archived. Restore it from Settings → Manage Names.'
          : 'This name already exists in your account.',
      });
    }

    const ts = nowISO();
    let newId;
    try {
      newId = await db.insertGetId(
        `INSERT INTO members (owner_user_id, name, is_archived, created_at, updated_at)
         VALUES (?, ?, 0, ?, ?)`,
        ownerUserId,
        name,
        ts,
        ts
      );
    } catch (err) {
      if (isUniqueViolation(err)) {
        return res.status(409).json({ error: 'This name already exists in your account.' });
      }
      throw err;
    }

    await logAudit(db, {
      actorId: req.user.id,
      action: 'create_member',
      entityType: 'member',
      entityId: newId,
      details: { name, owner_user_id: ownerUserId },
    });

    const created = await db.get('SELECT * FROM members WHERE id = ?', newId);
    return res.status(201).json({
      member: {
        id: Number(created.id),
        owner_user_id: Number(created.owner_user_id),
        name: created.name,
        is_archived: false,
        expense_count: 0,
        total_paise: 0,
        created_at: created.created_at,
        updated_at: created.updated_at,
        can_manage: true,
      },
    });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/members/:id — rename a member
router.patch('/:id', async (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isFinite(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid member ID.' });
    }

    const db = getDb();
    const member = await db.get('SELECT * FROM members WHERE id = ?', id);
    if (!member) {
      return res.status(404).json({ error: 'Name not found.' });
    }
    if (req.user.role !== 'admin' && Number(member.owner_user_id) !== req.user.id) {
      return res.status(403).json({ error: 'Forbidden: You cannot modify another account\'s names.' });
    }

    const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ');
    if (!name || name.length > 50) {
      return res.status(400).json({ error: 'Name is required (1–50 characters).' });
    }

    const dup = await db.get(
      'SELECT id FROM members WHERE owner_user_id = ? AND LOWER(name) = LOWER(?) AND id <> ?',
      Number(member.owner_user_id),
      name,
      Number(member.id)
    );
    if (dup) {
      return res.status(409).json({ error: 'Another person in this account already has this name.' });
    }

    const ts = nowISO();
    await db.run('UPDATE members SET name = ?, updated_at = ? WHERE id = ?', name, ts, Number(member.id));

    await logAudit(db, {
      actorId: req.user.id,
      action: 'rename_member',
      entityType: 'member',
      entityId: Number(member.id),
      details: { from: member.name, to: name },
    });

    const updated = await db.get(
      `SELECT m.*,
        (SELECT COUNT(*) FROM expenses e WHERE e.spent_by_member_id = m.id) AS expense_count,
        (SELECT COALESCE(SUM(e.amount_paise), 0) FROM expenses e WHERE e.spent_by_member_id = m.id) AS total_paise
       FROM members m WHERE m.id = ?`,
      Number(member.id)
    );

    return res.json({
      member: {
        id: Number(updated.id),
        owner_user_id: Number(updated.owner_user_id),
        name: updated.name,
        is_archived: Number(updated.is_archived) === 1,
        expense_count: Number(updated.expense_count ?? 0),
        total_paise: Number(updated.total_paise ?? 0),
        created_at: updated.created_at,
        updated_at: updated.updated_at,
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
      return res.status(400).json({ error: 'Invalid member ID.' });
    }

    const db = getDb();
    const member = await db.get('SELECT * FROM members WHERE id = ?', id);
    if (!member) {
      return res.status(404).json({ error: 'Name not found.' });
    }
    if (req.user.role !== 'admin' && Number(member.owner_user_id) !== req.user.id) {
      return res.status(403).json({ error: 'Forbidden: You cannot modify another account\'s names.' });
    }

    const ts = nowISO();
    await db.run(
      'UPDATE members SET is_archived = ?, updated_at = ? WHERE id = ?',
      archived ? 1 : 0,
      ts,
      Number(member.id)
    );

    await logAudit(db, {
      actorId: req.user.id,
      action: archived ? 'archive_member' : 'unarchive_member',
      entityType: 'member',
      entityId: Number(member.id),
      details: { name: member.name },
    });

    const updated = await db.get(
      `SELECT m.*,
        (SELECT COUNT(*) FROM expenses e WHERE e.spent_by_member_id = m.id) AS expense_count,
        (SELECT COALESCE(SUM(e.amount_paise), 0) FROM expenses e WHERE e.spent_by_member_id = m.id) AS total_paise
       FROM members m WHERE m.id = ?`,
      Number(member.id)
    );

    return res.json({
      member: {
        id: Number(updated.id),
        owner_user_id: Number(updated.owner_user_id),
        name: updated.name,
        is_archived: Number(updated.is_archived) === 1,
        expense_count: Number(updated.expense_count ?? 0),
        total_paise: Number(updated.total_paise ?? 0),
        created_at: updated.created_at,
        updated_at: updated.updated_at,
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
