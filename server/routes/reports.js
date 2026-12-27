'use strict';

const path = require('node:path');
const fs = require('node:fs');
const express = require('express');
const PDFDocument = require('pdfkit');
const { getDb, resolveAccessScope } = require('../db');
const {
  SECTIONS,
  PAYMENT_METHODS,
  formatINR,
  getTodayISO,
  addDaysISO,
  getCurrentMonthBoundsISO,
  getPreviousMonthBoundsISO,
  resolveReportPeriod,
  formatDateDisplay,
  formatDateTimeDisplay,
} = require('../utils/format');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

router.use(requireAuth);

// Locate open-licensed TTF fonts with full Indian Rupee (₹ U+20B9) support
function resolveFontPaths() {
  const dejavuDir = path.dirname(require.resolve('dejavu-fonts-ttf/package.json'));
  const regular = path.join(dejavuDir, 'ttf', 'DejaVuSans.ttf');
  const bold = path.join(dejavuDir, 'ttf', 'DejaVuSans-Bold.ttf');
  if (fs.existsSync(regular) && fs.existsSync(bold)) {
    return { regular, bold };
  }
  return null;
}

const FONT_PATHS = resolveFontPaths();

/**
 * Shared filter + report aggregation builder used by BOTH JSON summary and PDF export
 * so totals, categories, and transactions always match exactly.
 */
async function buildReportData(db, user, query) {
  const scopeInfo = await resolveAccessScope(db, user, query);
  if (scopeInfo.error) {
    return { error: scopeInfo.error, status: scopeInfo.status };
  }

  const periodInfo = resolveReportPeriod({
    period: query.period,
    date: query.date,
    startDate: query.start_date,
    endDate: query.end_date,
    year: query.year,
    month: query.month,
  });
  if (periodInfo.error) {
    return { error: periodInfo.error, status: 400 };
  }

  const section = query.section && query.section !== 'All' ? String(query.section) : '';
  if (section && !SECTIONS.includes(section)) {
    return { error: 'Invalid section filter.', status: 400 };
  }

  const paymentMethod = query.payment_method && query.payment_method !== 'All' ? String(query.payment_method) : '';
  if (paymentMethod && !PAYMENT_METHODS.includes(paymentMethod)) {
    return { error: 'Invalid payment method filter.', status: 400 };
  }

  const spentByName = query.spent_by_name && query.spent_by_name !== 'All'
    ? String(query.spent_by_name).trim()
    : '';

  const categoryId = query.category_id ? Number.parseInt(query.category_id, 10) : null;
  if (query.category_id && (!Number.isFinite(categoryId) || categoryId <= 0)) {
    return { error: 'Invalid category_id filter.', status: 400 };
  }
  let categoryLabel = 'All Categories';
  if (categoryId) {
    const cat = await db.get('SELECT id, name, section, owner_user_id FROM categories WHERE id = ?', categoryId);
    if (!cat) return { error: 'Selected category not found.', status: 404 };
    if (user.role !== 'admin' && cat.section !== 'Shop' && Number(cat.owner_user_id) !== user.id) {
      return { error: 'Forbidden: You cannot filter by another user\'s category.', status: 403 };
    }
    categoryLabel = `${cat.name} (${cat.section})`;
  }

  const where = ['e.expense_date >= ?', 'e.expense_date <= ?'];
  const params = [periodInfo.startDate, periodInfo.endDate];

  if (scopeInfo.scope !== 'all') {
    where.push("((e.section = 'Shop' AND e.owner_user_id IS NULL) OR (e.section IN ('Home', 'Family') AND e.owner_user_id = ?))");
    params.push(scopeInfo.targetUserId);
  }
  if (section) {
    where.push('e.section = ?');
    params.push(section);
  }
  if (paymentMethod) {
    where.push('e.payment_method = ?');
    params.push(paymentMethod);
  }
  if (categoryId) {
    where.push('e.category_id = ?');
    params.push(categoryId);
  }
  if (spentByName) {
    where.push('LOWER(COALESCE(m.name, creator.display_name)) = LOWER(?)');
    params.push(spentByName);
  }

  const whereSql = `WHERE ${where.join(' AND ')}`;

  // Fetch exact matching transactions (each shared Shop expense has owner_user_id NULL and is counted ONCE).
  const rawTransactions = await db.all(
    `SELECT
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
      creator.display_name AS created_by_name,
      updater.display_name AS updated_by_name,
      owner.display_name AS owner_name,
      e.created_at,
      e.updated_at
    FROM expenses e
    JOIN categories c ON c.id = e.category_id
    LEFT JOIN members m ON m.id = e.spent_by_member_id
    JOIN users creator ON creator.id = e.created_by
    JOIN users updater ON updater.id = e.updated_by
    LEFT JOIN users owner ON owner.id = e.owner_user_id
    ${whereSql}
    ORDER BY e.expense_date DESC, e.created_at DESC, e.id DESC`,
    ...params
  );

  const transactions = rawTransactions.map((tx) => ({
    ...tx,
    id: Number(tx.id),
    owner_user_id: tx.owner_user_id !== null ? Number(tx.owner_user_id) : null,
    category_id: Number(tx.category_id),
    spent_by_member_id: tx.spent_by_member_id !== null && tx.spent_by_member_id !== undefined ? Number(tx.spent_by_member_id) : null,
    spent_by_name: tx.spent_by_member_name || tx.created_by_name,
    spent_by_member_archived: Number(tx.spent_by_member_archived) === 1,
    amount_paise: Number(tx.amount_paise),
    category_archived: Number(tx.category_archived) === 1,
    has_receipt: Number(tx.has_receipt) === 1,
  }));

  // Aggregate totals strictly from the same matched transactions
  let totalPaise = 0;
  const sectionTotals = { Home: 0, Shop: 0, Family: 0 };
  const sectionCounts = { Home: 0, Shop: 0, Family: 0 };
  const categoryMap = new Map();
  const paymentMap = new Map();
  const memberMap = new Map();

  for (const tx of transactions) {
    totalPaise += tx.amount_paise;
    sectionTotals[tx.section] = (sectionTotals[tx.section] || 0) + tx.amount_paise;
    sectionCounts[tx.section] = (sectionCounts[tx.section] || 0) + 1;

    const catKey = `${tx.section}::${tx.category_name.toLowerCase()}`;
    const existingCat = categoryMap.get(catKey);
    if (existingCat) {
      existingCat.total_paise += tx.amount_paise;
      existingCat.count += 1;
      if (tx.category_archived) existingCat.is_archived = true;
    } else {
      categoryMap.set(catKey, {
        section: tx.section,
        category_id: tx.category_id,
        category_name: tx.category_name,
        is_archived: Boolean(tx.category_archived),
        total_paise: tx.amount_paise,
        count: 1,
      });
    }

    const payEntry = paymentMap.get(tx.payment_method) || { payment_method: tx.payment_method, total_paise: 0, count: 0 };
    payEntry.total_paise += tx.amount_paise;
    payEntry.count += 1;
    paymentMap.set(tx.payment_method, payEntry);

    const mName = tx.spent_by_name || tx.created_by_name || 'Unknown';
    const mKey = mName.toLowerCase();
    const existingMem = memberMap.get(mKey);
    if (existingMem) {
      existingMem.total_paise += tx.amount_paise;
      existingMem.count += 1;
      if (tx.spent_by_member_archived) existingMem.is_archived = true;
    } else {
      memberMap.set(mKey, {
        name: mName,
        total_paise: tx.amount_paise,
        count: 1,
        is_archived: Boolean(tx.spent_by_member_archived),
      });
    }
  }

  const byCategory = Array.from(categoryMap.values())
    .sort((a, b) => b.total_paise - a.total_paise || a.category_name.localeCompare(b.category_name))
    .map((item) => ({
      ...item,
      percentage: totalPaise > 0 ? Math.round((item.total_paise / totalPaise) * 1000) / 10 : 0,
    }));

  const byMember = Array.from(memberMap.values())
    .sort((a, b) => b.total_paise - a.total_paise || a.name.localeCompare(b.name))
    .map((item) => ({
      ...item,
      percentage: totalPaise > 0 ? Math.round((item.total_paise / totalPaise) * 1000) / 10 : 0,
    }));

  const byPayment = Array.from(paymentMap.values())
    .sort((a, b) => b.total_paise - a.total_paise);

  // Build spending trend buckets
  const trend = buildTrendBuckets(periodInfo, transactions);

  // Current calendar month vs previous calendar month comparison (for same scope & optional section/payment/category filters)
  const today = getTodayISO();
  const curMonth = getCurrentMonthBoundsISO(today);
  const prevMonth = getPreviousMonthBoundsISO(today);

  async function computeMonthTotals(bounds) {
    const mWhere = ['e.expense_date >= ?', 'e.expense_date <= ?'];
    const mParams = [bounds.start, bounds.end];
    if (scopeInfo.scope !== 'all') {
      mWhere.push("((e.section = 'Shop' AND e.owner_user_id IS NULL) OR (e.section IN ('Home', 'Family') AND e.owner_user_id = ?))");
      mParams.push(scopeInfo.targetUserId);
    }
    if (section) {
      mWhere.push('e.section = ?');
      mParams.push(section);
    }
    if (paymentMethod) {
      mWhere.push('e.payment_method = ?');
      mParams.push(paymentMethod);
    }
    if (categoryId) {
      mWhere.push('e.category_id = ?');
      mParams.push(categoryId);
    }
    if (spentByName) {
      mWhere.push('LOWER(COALESCE(m.name, creator.display_name)) = LOWER(?)');
      mParams.push(spentByName);
    }

    const row = await db.get(
      `SELECT
        COALESCE(SUM(e.amount_paise), 0) AS total_paise,
        COALESCE(SUM(CASE WHEN e.section = 'Home' THEN e.amount_paise ELSE 0 END), 0) AS home_paise,
        COALESCE(SUM(CASE WHEN e.section = 'Shop' THEN e.amount_paise ELSE 0 END), 0) AS shop_paise,
        COALESCE(SUM(CASE WHEN e.section = 'Family' THEN e.amount_paise ELSE 0 END), 0) AS family_paise,
        COUNT(*) AS count
      FROM expenses e
      LEFT JOIN members m ON m.id = e.spent_by_member_id
      JOIN users creator ON creator.id = e.created_by
      WHERE ${mWhere.join(' AND ')}`,
      ...mParams
    );

    return {
      start_date: bounds.start,
      end_date: bounds.end,
      total_paise: Number(row?.total_paise ?? 0),
      Home: Number(row?.home_paise ?? 0),
      Shop: Number(row?.shop_paise ?? 0),
      Family: Number(row?.family_paise ?? 0),
      count: Number(row?.count ?? 0),
    };
  }

  const currentMonthStats = await computeMonthTotals(curMonth);
  const previousMonthStats = await computeMonthTotals(prevMonth);
  const diffPaise = currentMonthStats.total_paise - previousMonthStats.total_paise;
  const pctChange = previousMonthStats.total_paise > 0
    ? Math.round((diffPaise / previousMonthStats.total_paise) * 1000) / 10
    : (currentMonthStats.total_paise > 0 ? null : 0);

  return {
    scope: scopeInfo,
    period: periodInfo,
    filters: {
      section: section || 'All',
      payment_method: paymentMethod || 'All',
      category_id: categoryId,
      category_label: categoryLabel,
      spent_by_name: spentByName || 'All',
    },
    totals: {
      total_paise: totalPaise,
      Home: sectionTotals.Home,
      Shop: sectionTotals.Shop,
      Family: sectionTotals.Family,
      count: transactions.length,
      counts: sectionCounts,
    },
    by_category: byCategory,
    by_member: byMember,
    by_payment: byPayment,
    trend,
    comparison: {
      current_month: {
        ...currentMonthStats,
        label: new Date(`${curMonth.start}T00:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
      },
      previous_month: {
        ...previousMonthStats,
        label: new Date(`${prevMonth.start}T00:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
      },
      diff_paise: diffPaise,
      percent_change: pctChange,
    },
    transactions: transactions.map((tx) => ({
      ...tx,
      category_archived: Boolean(tx.category_archived),
      has_receipt: Boolean(tx.has_receipt),
    })),
  };
}

function buildTrendBuckets(periodInfo, transactions) {
  const buckets = new Map();
  const useMonthly =
    periodInfo.period === 'yearly' ||
    (periodInfo.period === 'custom' && daysBetween(periodInfo.startDate, periodInfo.endDate) > 62);

  if (useMonthly) {
    let cursor = periodInfo.startDate.slice(0, 7);
    const endMonth = periodInfo.endDate.slice(0, 7);
    while (cursor <= endMonth) {
      const [y, m] = cursor.split('-').map(Number);
      const label = new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-IN', {
        month: 'short',
        year: periodInfo.period === 'yearly' ? undefined : '2-digit',
        timeZone: 'UTC',
      });
      buckets.set(cursor, { key: cursor, label, total_paise: 0, count: 0 });
      const nextY = m === 12 ? y + 1 : y;
      const nextM = m === 12 ? 1 : m + 1;
      cursor = `${String(nextY).padStart(4, '0')}-${String(nextM).padStart(2, '0')}`;
    }
    for (const tx of transactions) {
      const key = tx.expense_date.slice(0, 7);
      const b = buckets.get(key);
      if (b) {
        b.total_paise += tx.amount_paise;
        b.count += 1;
      }
    }
  } else {
    let cursor = periodInfo.startDate;
    while (cursor <= periodInfo.endDate) {
      const [y, m, d] = cursor.split('-').map(Number);
      const dt = new Date(Date.UTC(y, m - 1, d));
      const label = periodInfo.period === 'weekly'
        ? dt.toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' })
        : (periodInfo.period === 'monthly'
          ? String(d)
          : dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'UTC' }));
      buckets.set(cursor, { key: cursor, label, total_paise: 0, count: 0 });
      cursor = addDaysISO(cursor, 1);
    }
    for (const tx of transactions) {
      const b = buckets.get(tx.expense_date);
      if (b) {
        b.total_paise += tx.amount_paise;
        b.count += 1;
      }
    }
  }

  return Array.from(buckets.values());
}

function daysBetween(startISO, endISO) {
  const s = Date.parse(`${startISO}T00:00:00Z`);
  const e = Date.parse(`${endISO}T00:00:00Z`);
  return Math.max(0, Math.round((e - s) / (24 * 60 * 60 * 1000)));
}

// GET /api/reports/summary
router.get('/summary', async (req, res, next) => {
  try {
    const db = getDb();
    const data = await buildReportData(db, req.user, req.query);
    if (data.error) {
      return res.status(data.status || 400).json({ error: data.error });
    }
    return res.json(data);
  } catch (err) {
    return next(err);
  }
});

// GET /api/reports/pdf — Server-generated printable A4 PDF with repeated table headers
router.get('/pdf', async (req, res, next) => {
  let data;
  try {
    const db = getDb();
    data = await buildReportData(db, req.user, req.query);
    if (data.error) {
      return res.status(data.status || 400).json({ error: data.error });
    }
  } catch (err) {
    return next(err);
  }

  const fileSlug = `${data.period.period}-${data.period.startDate}_to_${data.period.endDate}`.replace(/[^a-zA-Z0-9_-]/g, '');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="Shreeji-Bava-Report-${fileSlug}.pdf"`);
  res.setHeader('Cache-Control', 'no-store, private');

  const doc = new PDFDocument({
    size: 'A4',
    margin: 36,
    bufferPages: true,
    info: {
      Title: `Shreeji Bava — Expense Report (${data.period.label})`,
      Author: 'Shreeji Bava Expense Manager',
      Subject: `Expenses ${data.period.startDate} to ${data.period.endDate}`,
    },
  });

  doc.pipe(res);

  const fontRegular = FONT_PATHS ? FONT_PATHS.regular : 'Helvetica';
  const fontBold = FONT_PATHS ? FONT_PATHS.bold : 'Helvetica-Bold';

  // Crisp multi-color linen palette matching the app UI (no pure white background!)
  const C = {
    pageBg: '#F4F1EA',
    sandCard: '#ECE8DF',
    sandHeader: '#DCEBE9',
    creamRow: '#EAE6DD',
    border: '#C5BFB2',
    text: '#1F2624',
    muted: '#55605B',
    accent: '#1D6F6A',
    accentDark: '#155551',
  };

  const pageWidth = doc.page.width; // 595.28
  const pageHeight = doc.page.height; // 841.89
  const margin = 36;
  const contentWidth = pageWidth - margin * 2; // 523.28
  const bottomLimit = pageHeight - 50;

  function paintPageBackground() {
    doc.save();
    doc.rect(0, 0, pageWidth, pageHeight).fill(C.pageBg);
    doc.restore();
  }

  paintPageBackground();
  doc.on('pageAdded', () => {
    paintPageBackground();
  });

  // Top Header Banner
  const headerTop = margin;
  doc.roundedRect(margin, headerTop, contentWidth, 68, 8).fill(C.sandHeader);
  doc.lineWidth(0.75).roundedRect(margin, headerTop, contentWidth, 68, 8).stroke(C.border);

  doc.font(fontBold).fontSize(20).fillColor(C.text)
    .text(data.scope.label || 'Shreeji Bava', margin + 16, headerTop + 13, { width: 320, lineBreak: false, ellipsis: true });
  const periodTitleMap = {
    weekly: 'Weekly Expense Report (Mon–Sun)',
    monthly: 'Monthly Expense Report',
    yearly: 'Yearly Expense Report',
    custom: 'Custom Expense Report',
  };
  doc.font(fontRegular).fontSize(10).fillColor(C.muted)
    .text(`${periodTitleMap[data.period.period] || 'Expense Report'} · Shreeji Bava`, margin + 16, headerTop + 40, { width: 320 });

  doc.font(fontBold).fontSize(9.5).fillColor(C.text)
    .text(data.period.label, margin + 300, headerTop + 16, { width: contentWidth - 316, align: 'right' });
  doc.font(fontRegular).fontSize(8.2).fillColor(C.muted)
    .text(`${formatDateDisplay(data.period.startDate)} – ${formatDateDisplay(data.period.endDate)}`, margin + 300, headerTop + 31, { width: contentWidth - 316, align: 'right' });
  doc.text(`Ledger: ${data.scope.label}`, margin + 300, headerTop + 44, { width: contentWidth - 316, align: 'right' });

  let y = headerTop + 80;

  // Active Filters Bar
  const filterParts = [
    `Section: ${data.filters.section}`,
    `Category: ${data.filters.category_label}`,
    `Spent By: ${data.filters.spent_by_name}`,
    `Payment: ${data.filters.payment_method}`,
    `Generated: ${formatDateTimeDisplay(new Date().toISOString())}`,
  ];
  doc.font(fontRegular).fontSize(8).fillColor(C.muted)
    .text(filterParts.join('   |   '), margin, y, { width: contentWidth });
  y += 18;

  // Summary Cards (Total, Home, Shop, Family)
  const cardGap = 8;
  const cardWidth = (contentWidth - cardGap * 3) / 4;
  const summaryCards = [
    { label: 'Total Expenses', value: formatINR(data.totals.total_paise), highlight: true, sub: `${data.totals.count} items` },
    { label: 'Home', value: formatINR(data.totals.Home), highlight: false, sub: `${data.totals.counts.Home || 0} items` },
    { label: 'Shop (Shared)', value: formatINR(data.totals.Shop), highlight: false, sub: `${data.totals.counts.Shop || 0} items` },
    { label: 'Family', value: formatINR(data.totals.Family), highlight: false, sub: `${data.totals.counts.Family || 0} items` },
  ];

  summaryCards.forEach((card, idx) => {
    const cx = margin + idx * (cardWidth + cardGap);
    doc.roundedRect(cx, y, cardWidth, 52, 6).fill(card.highlight ? C.accent : C.sandCard);
    if (!card.highlight) {
      doc.lineWidth(0.5).roundedRect(cx, y, cardWidth, 52, 6).stroke(C.border);
    }
    doc.font(fontRegular).fontSize(7.8).fillColor(card.highlight ? '#F1E5D2' : C.muted)
      .text(card.label, cx + 9, y + 8, { width: cardWidth - 18 });
    doc.font(fontBold).fontSize(12).fillColor(card.highlight ? '#F6EEE0' : C.text)
      .text(card.value, cx + 9, y + 21, { width: cardWidth - 18 });
    doc.font(fontRegular).fontSize(7).fillColor(card.highlight ? '#E8DDCA' : C.muted)
      .text(card.sub, cx + 9, y + 38, { width: cardWidth - 18 });
  });
  y += 66;

  // Month-over-Month Note
  const cmp = data.comparison;
  const diffSign = cmp.diff_paise > 0 ? '+' : '';
  const pctText = cmp.percent_change !== null
    ? ` (${diffSign}${cmp.percent_change}%)`
    : (cmp.current_month.total_paise > 0 ? ' (new spending)' : '');
  doc.font(fontRegular).fontSize(8).fillColor(C.muted).text(
    `Month Comparison: ${cmp.current_month.label} ${formatINR(cmp.current_month.total_paise)} vs ${cmp.previous_month.label} ${formatINR(cmp.previous_month.total_paise)}  —  Change: ${diffSign}${formatINR(cmp.diff_paise)}${pctText}`,
    margin, y, { width: contentWidth }
  );
  y += 18;

  // Section 1: Category-wise Summary
  doc.font(fontBold).fontSize(11).fillColor(C.text).text('Category-wise Summary', margin, y);
  y += 16;

  const catCols = [
    { label: 'Section', width: 72, align: 'left' },
    { label: 'Category', width: 225, align: 'left' },
    { label: 'Items', width: 52, align: 'right' },
    { label: 'Share', width: 62, align: 'right' },
    { label: 'Amount', width: 112.28, align: 'right' },
  ];

  function drawCategoryHeader() {
    doc.rect(margin, y, contentWidth, 20).fill(C.sandHeader);
    doc.lineWidth(0.5).moveTo(margin, y).lineTo(margin + contentWidth, y).stroke(C.border);
    doc.moveTo(margin, y + 20).lineTo(margin + contentWidth, y + 20).stroke(C.border);
    let x = margin;
    doc.font(fontBold).fontSize(8).fillColor(C.text);
    for (const col of catCols) {
      doc.text(col.label, x + 5, y + 6, { width: col.width - 10, align: col.align, lineBreak: false });
      x += col.width;
    }
    y += 20;
  }

  if (data.by_category.length === 0) {
    doc.font(fontRegular).fontSize(8.5).fillColor(C.muted)
      .text('No expenses recorded for the selected period and filters.', margin, y + 4);
    y += 22;
  } else {
    drawCategoryHeader();
    data.by_category.forEach((cat, idx) => {
      if (y + 18 > bottomLimit) {
        doc.addPage();
        y = margin;
        doc.font(fontBold).fontSize(10).fillColor(C.text).text('Category-wise Summary (continued)', margin, y);
        y += 15;
        drawCategoryHeader();
      }
      if (idx % 2 === 1) {
        doc.rect(margin, y, contentWidth, 18).fill(C.creamRow);
      }
      let x = margin;
      doc.font(fontRegular).fontSize(8).fillColor(C.text);
      const label = cat.is_archived ? `${cat.category_name} (archived)` : cat.category_name;
      const vals = [cat.section, label, String(cat.count), `${cat.percentage.toFixed(1)}%`, formatINR(cat.total_paise)];
      catCols.forEach((col, cIdx) => {
        doc.text(vals[cIdx], x + 5, y + 5, { width: col.width - 10, align: col.align, lineBreak: false, ellipsis: true });
        x += col.width;
      });
      y += 18;
      doc.lineWidth(0.3).moveTo(margin, y).lineTo(margin + contentWidth, y).stroke(C.border);
    });
    y += 14;
  }

  // Section 1b: Spending by Person ("Spent By")
  if (data.by_member && data.by_member.length > 0) {
    if (y + 50 > bottomLimit) {
      doc.addPage();
      y = margin;
    }
    doc.font(fontBold).fontSize(11).fillColor(C.text).text('Spending by Person', margin, y);
    y += 16;

    const memCols = [
      { label: 'Name', width: 297, align: 'left' },
      { label: 'Items', width: 52, align: 'right' },
      { label: 'Share', width: 62, align: 'right' },
      { label: 'Amount', width: 112.28, align: 'right' },
    ];

    function drawMemberHeader() {
      doc.rect(margin, y, contentWidth, 20).fill(C.sandHeader);
      doc.lineWidth(0.5).moveTo(margin, y).lineTo(margin + contentWidth, y).stroke(C.border);
      doc.moveTo(margin, y + 20).lineTo(margin + contentWidth, y + 20).stroke(C.border);
      let x = margin;
      doc.font(fontBold).fontSize(8).fillColor(C.text);
      for (const col of memCols) {
        doc.text(col.label, x + 5, y + 6, { width: col.width - 10, align: col.align, lineBreak: false });
        x += col.width;
      }
      y += 20;
    }

    drawMemberHeader();
    data.by_member.forEach((mem, idx) => {
      if (y + 18 > bottomLimit) {
        doc.addPage();
        y = margin;
        doc.font(fontBold).fontSize(10).fillColor(C.text).text('Spending by Person (continued)', margin, y);
        y += 15;
        drawMemberHeader();
      }
      if (idx % 2 === 1) {
        doc.rect(margin, y, contentWidth, 18).fill(C.creamRow);
      }
      let x = margin;
      doc.font(fontRegular).fontSize(8).fillColor(C.text);
      const vals = [mem.name, String(mem.count), `${mem.percentage.toFixed(1)}%`, formatINR(mem.total_paise)];
      memCols.forEach((col, cIdx) => {
        doc.text(vals[cIdx], x + 5, y + 5, { width: col.width - 10, align: col.align, lineBreak: false, ellipsis: true });
        x += col.width;
      });
      y += 18;
      doc.lineWidth(0.3).moveTo(margin, y).lineTo(margin + contentWidth, y).stroke(C.border);
    });
    y += 14;
  }

  // Section 2: Transactions Table (with repeated headers across pages!)
  if (y + 60 > bottomLimit) {
    doc.addPage();
    y = margin;
  }

  doc.font(fontBold).fontSize(11).fillColor(C.text).text(`Transactions (${data.transactions.length})`, margin, y);
  y += 16;

  const txCols = [
    { label: 'Date', width: 62, align: 'left' },
    { label: 'Section', width: 48, align: 'left' },
    { label: 'Category', width: 92, align: 'left' },
    { label: 'Spent By', width: 68, align: 'left' },
    { label: 'Description', width: 112, align: 'left' },
    { label: 'Payment', width: 62, align: 'left' },
    { label: 'Amount', width: 79.28, align: 'right' },
  ];

  function drawTransactionHeader() {
    doc.rect(margin, y, contentWidth, 22).fill(C.sandHeader);
    doc.lineWidth(0.6).moveTo(margin, y).lineTo(margin + contentWidth, y).stroke(C.border);
    doc.moveTo(margin, y + 22).lineTo(margin + contentWidth, y + 22).stroke(C.border);
    let x = margin;
    doc.font(fontBold).fontSize(7.6).fillColor(C.text);
    for (const col of txCols) {
      doc.text(col.label, x + 3, y + 7, { width: col.width - 6, align: col.align, lineBreak: false });
      x += col.width;
    }
    y += 22;
  }

  if (data.transactions.length === 0) {
    doc.font(fontRegular).fontSize(8.5).fillColor(C.muted)
      .text('No matching transactions.', margin, y + 4);
    y += 22;
  } else {
    drawTransactionHeader();

    data.transactions.forEach((tx, idx) => {
      const descText = tx.description || '—';
      const catText = tx.category_archived ? `${tx.category_name} (archived)` : tx.category_name;
      const byText = tx.spent_by_name || tx.created_by_name || '—';
      doc.font(fontRegular).fontSize(7.6);
      const descHeight = doc.heightOfString(descText, { width: txCols[4].width - 6 });
      const catHeight = doc.heightOfString(catText, { width: txCols[2].width - 6 });
      const rowHeight = Math.max(20, Math.min(60, Math.max(descHeight, catHeight) + 10));

      if (y + rowHeight > bottomLimit) {
        doc.addPage();
        y = margin;
        doc.font(fontBold).fontSize(9.5).fillColor(C.text).text('Transactions (continued)', margin, y);
        y += 14;
        drawTransactionHeader();
      }

      if (idx % 2 === 1) {
        doc.rect(margin, y, contentWidth, rowHeight).fill(C.creamRow);
      }

      let x = margin;
      const cells = [
        formatDateDisplay(tx.expense_date),
        tx.section,
        catText,
        byText,
        descText,
        tx.payment_method,
        formatINR(tx.amount_paise),
      ];

      txCols.forEach((col, cIdx) => {
        doc.font(cIdx === 6 ? fontBold : fontRegular).fontSize(7.5).fillColor(C.text);
        doc.text(cells[cIdx], x + 3, y + 5, {
          width: col.width - 6,
          height: rowHeight - 6,
          align: col.align,
          ellipsis: true,
        });
        x += col.width;
      });

      y += rowHeight;
      doc.lineWidth(0.3).moveTo(margin, y).lineTo(margin + contentWidth, y).stroke(C.border);
    });
  }

  // Grand Total row
  if (y + 32 > bottomLimit) {
    doc.addPage();
    y = margin;
  }
  y += 6;
  doc.roundedRect(margin, y, contentWidth, 28, 5).fill(C.sandHeader);
  doc.lineWidth(0.8).roundedRect(margin, y, contentWidth, 28, 5).stroke(C.accentDark);
  doc.font(fontBold).fontSize(10).fillColor(C.text)
    .text('GRAND TOTAL', margin + 10, y + 8, { width: 260 });
  doc.font(fontBold).fontSize(11).fillColor(C.text)
    .text(formatINR(data.totals.total_paise), margin + 270, y + 7, { width: contentWidth - 280, align: 'right' });

  // Add page numbers & footer to every page without triggering PDFKit auto-pagination
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const savedBottomMargin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font(fontRegular).fontSize(7.5).fillColor(C.muted);
    doc.text(
      `Shreeji Bava  •  ${data.scope.label}  •  Shared Shop expenses counted once`,
      margin,
      pageHeight - 28,
      { width: contentWidth - 90, align: 'left', lineBreak: false }
    );
    doc.text(
      `Page ${i + 1} of ${range.count}`,
      margin + contentWidth - 90,
      pageHeight - 28,
      { width: 90, align: 'right', lineBreak: false }
    );
    doc.page.margins.bottom = savedBottomMargin;
  }

  doc.end();
});

module.exports = router;
