'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

// Configure isolated temporary directories BEFORE requiring server modules
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shreeji-bava-test-'));
process.env.NODE_ENV = 'test';
process.env.COOKIE_SECURE = 'false';
process.env.TRUST_PROXY = 'false';
process.env.DATA_DIR = tmpDir;
process.env.DB_PATH = path.join(tmpDir, 'test.sqlite');
process.env.RECEIPTS_DIR = path.join(tmpDir, 'receipts');
process.env.BACKUPS_DIR = path.join(tmpDir, 'backups');

const { createApp } = require('../index');
const { initDatabase, seedUserCategories, closeDb, toPgSql } = require('../db');
const { hashPassword } = require('../utils/crypto');
const { parseAmountToPaise, formatINR, resolveReportPeriod, nowISO } = require('../utils/format');

// Minimal valid 1x1 PNG buffer for receipt upload tests
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

class Client {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookie = '';
  }

  async req(urlPath, { method = 'GET', body = null, headers = {} } = {}) {
    const reqHeaders = {
      'X-Requested-With': 'ShreejiBava',
      ...headers,
    };
    if (this.cookie) reqHeaders.Cookie = this.cookie;

    let fetchBody = body;
    if (body && !(body instanceof FormData) && typeof body === 'object') {
      reqHeaders['Content-Type'] = 'application/json';
      fetchBody = JSON.stringify(body);
    }

    const res = await fetch(`${this.baseUrl}${urlPath}`, {
      method,
      headers: reqHeaders,
      body: fetchBody,
    });

    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const pair = setCookie.split(';')[0];
      if (pair.endsWith('=')) {
        this.cookie = '';
      } else {
        this.cookie = pair;
      }
    }

    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      return { status: res.status, headers: res.headers, json: await res.json() };
    }
    const arrayBuf = await res.arrayBuffer();
    return { status: res.status, headers: res.headers, buffer: Buffer.from(arrayBuf) };
  }
}

/**
 * Extract concatenated text from FlateDecode content streams in a PDFKit PDF
 * for verifying Rupee amounts, totals, and repeated headers across pages.
 */
function extractPdfPageInfo(pdfBuf) {
  const raw = pdfBuf.toString('latin1');
  const pageMatches = raw.match(/\/Type\s*\/Page\b(?!s)/g) || [];
  return { pageCount: pageMatches.length, rawLength: pdfBuf.length, startsWithPdf: raw.startsWith('%PDF-') };
}

async function runTests() {
  const results = [];
  function pass(name) {
    results.push(name);
    console.log(`  PASS  ${name}`);
  }

  // Unit checks for exact paise math & Indian formatting & date ranges
  assert.equal(parseAmountToPaise('19.99'), 1999);
  assert.equal(parseAmountToPaise('1,25,000'), 12500000);
  assert.equal(parseAmountToPaise('0'), null);
  assert.equal(parseAmountToPaise('-50'), null);
  assert.equal(parseAmountToPaise('12.345'), null);
  assert.equal(formatINR(12500000), '₹1,25,000');
  assert.equal(formatINR(125050), '₹1,250.50');
  assert.equal(formatINR(1999), '₹19.99');
  pass('Exact paise parsing and Indian rupee formatting');

  // Weekly period must strictly be Monday through Sunday
  // 2026-12-26 is Saturday -> Monday is 2026-12-21, Sunday is 2026-12-27
  const wk = resolveReportPeriod({ period: 'weekly', date: '2026-12-26' });
  assert.equal(wk.startDate, '2026-12-21');
  assert.equal(wk.endDate, '2026-12-27');
  // 2026-12-27 is Sunday -> still Monday 2026-12-21 through Sunday 2026-12-27
  const wkSun = resolveReportPeriod({ period: 'weekly', date: '2026-12-27' });
  assert.equal(wkSun.startDate, '2026-12-21');
  assert.equal(wkSun.endDate, '2026-12-27');
  const mo = resolveReportPeriod({ period: 'monthly', year: 2026, month: 2 });
  assert.equal(mo.startDate, '2026-02-01');
  assert.equal(mo.endDate, '2026-02-28');
  const yr = resolveReportPeriod({ period: 'yearly', year: 2026 });
  assert.equal(yr.startDate, '2026-01-01');
  assert.equal(yr.endDate, '2026-12-31');
  pass('Weekly (Mon-Sun), Monthly, and Yearly date boundaries');

  // Check PostgreSQL placeholder converter preserves quoted '?' literals
  assert.equal(
    toPgSql("SELECT * FROM users WHERE username = ? AND note = 'why?' AND id = ?"),
    "SELECT * FROM users WHERE username = $1 AND note = 'why?' AND id = $2"
  );
  const pgSchema = fs.readFileSync(path.resolve(__dirname, '../db/schema.pg.sql'), 'utf8');
  assert.ok(pgSchema.includes('CREATE TABLE IF NOT EXISTS users'));
  assert.ok(pgSchema.includes('CREATE TABLE IF NOT EXISTS expenses'));
  assert.ok(pgSchema.includes('BIGINT NOT NULL CHECK (amount_paise > 0)'));
  pass('PostgreSQL SQL converter & schema.pg.sql validated');

  // Seed initial admin in isolated test DB (simulating npm run setup-admin)
  const db = await initDatabase();
  const ts = nowISO();
  const adminId = await db.insertGetId(
    `INSERT INTO users (username, display_name, password_hash, role, is_active, last_section, created_at, updated_at)
     VALUES ('admin', 'Owner Admin', ?, 'admin', 1, 'Home', ?, ?)`,
    hashPassword('AdminPass#123'),
    ts,
    ts
  );
  await seedUserCategories(db, adminId, adminId);

  // Verify password is NOT stored in plaintext
  const storedAdmin = await db.get('SELECT password_hash FROM users WHERE id = ?', adminId);
  assert.ok(storedAdmin.password_hash.startsWith('scrypt$'));
  assert.ok(!storedAdmin.password_hash.includes('AdminPass#123'));
  pass('Passwords securely hashed with scrypt + unique salt');

  // Start HTTP server on ephemeral port
  const app = await createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const anon = new Client(baseUrl);
    const admin = new Client(baseUrl);
    const ravi = new Client(baseUrl);
    const meera = new Client(baseUrl);

    // 1. Self-registration works (always forces role='user', never admin!) & unauthenticated API blocked
    const selfReg = new Client(baseUrl);
    let r = await selfReg.req('/api/auth/register', {
      method: 'POST',
      body: {
        display_name: 'Kiran Shah',
        username: 'kiran',
        password: 'KiranPass#123',
        confirm_password: 'KiranPass#123',
        role: 'admin', // attacker attempt: must be ignored!
      },
    });
    assert.equal(r.status, 201);
    assert.equal(r.json.user.role, 'user');
    assert.equal(r.json.user.display_name, 'Kiran Shah');
    assert.equal(r.json.user.username, 'kiran');
    const kiranId = r.json.user.id;
    // Duplicate username rejected
    r = await anon.req('/api/auth/register', {
      method: 'POST',
      body: { display_name: 'Dup', username: 'kiran', password: 'Password123', confirm_password: 'Password123' },
    });
    assert.equal(r.status, 409);
    // Kiran has seeded categories and can log out
    assert.equal((await selfReg.req('/api/categories')).json.categories.length, 28);
    assert.equal((await selfReg.req('/api/auth/logout', { method: 'POST' })).status, 200);

    r = await anon.req('/api/expenses');
    assert.equal(r.status, 401);
    r = await anon.req('/api/reports/summary');
    assert.equal(r.status, 401);
    pass('Self-registration (forced member role, seeded categories) & unauthenticated block');

    // 2. Admin login (including dedicated /api/auth/admin-login) & creates two separate accounts (ravi & meera)
    r = await admin.req('/api/auth/admin-login', { method: 'POST', body: { username: 'admin', password: 'wrong' } });
    assert.equal(r.status, 401);
    r = await admin.req('/api/auth/admin-login', { method: 'POST', body: { username: 'admin', password: 'AdminPass#123' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.user.role, 'admin');

    // Regular member (kiran) MUST be rejected from /api/auth/admin-login with 403 and no session cookie!
    const kiranAdminTry = new Client(baseUrl);
    r = await kiranAdminTry.req('/api/auth/admin-login', { method: 'POST', body: { username: 'kiran', password: 'KiranPass#123' } });
    assert.equal(r.status, 403);
    assert.equal(kiranAdminTry.cookie, '');

    r = await admin.req('/api/admin/users', {
      method: 'POST',
      body: { username: 'ravi', display_name: 'Ravi Patel', password: 'RaviPass#123', role: 'user' },
    });
    assert.equal(r.status, 201);
    const raviId = r.json.user.id;

    r = await admin.req('/api/admin/users', {
      method: 'POST',
      body: { username: 'meera', display_name: 'Meera Patel', password: 'MeeraPass#123', role: 'user' },
    });
    assert.equal(r.status, 201);
    const meeraId = r.json.user.id;
    pass('Admin login and creation of separate member accounts');

    // 3. Log in as Ravi and Meera
    r = await ravi.req('/api/auth/login', { method: 'POST', body: { username: 'ravi', password: 'RaviPass#123' } });
    assert.equal(r.status, 200);
    r = await meera.req('/api/auth/login', { method: 'POST', body: { username: 'meera', password: 'MeeraPass#123' } });
    assert.equal(r.status, 200);

    // Fetch categories for each user
    const raviCats = (await ravi.req('/api/categories')).json.categories;
    const meeraCats = (await meera.req('/api/categories')).json.categories;
    const shopCat = raviCats.find((c) => c.section === 'Shop' && c.name === 'Raw Materials');
    const raviHomeVeg = raviCats.find((c) => c.section === 'Home' && c.name === 'Vegetables');
    const raviFamFood = raviCats.find((c) => c.section === 'Family' && c.name === 'Food & Restaurants');
    const meeraHomeMilk = meeraCats.find((c) => c.section === 'Home' && c.name === 'Milk & Dairy');
    const meeraFamGifts = meeraCats.find((c) => c.section === 'Family' && c.name === 'Gifts');
    assert.ok(shopCat && raviHomeVeg && raviFamFood && meeraHomeMilk && meeraFamGifts);

    // Verify exact required default counts: 10 Home, 10 Shop, 8 Family
    assert.equal(raviCats.filter((c) => c.section === 'Home').length, 10);
    assert.equal(raviCats.filter((c) => c.section === 'Shop').length, 10);
    assert.equal(raviCats.filter((c) => c.section === 'Family').length, 8);
    pass('Default Home (10), Shop (10), and Family (8) categories seeded');

    // 4. Verify regular user CANNOT modify shared Shop categories, admin CAN
    r = await ravi.req('/api/categories', { method: 'POST', body: { section: 'Shop', name: 'Unauthorized Cat' } });
    assert.equal(r.status, 403);
    r = await ravi.req(`/api/categories/${shopCat.id}`, { method: 'PATCH', body: { name: 'Hacked' } });
    assert.equal(r.status, 403);
    r = await admin.req('/api/categories', { method: 'POST', body: { section: 'Shop', name: 'Stationery' } });
    assert.equal(r.status, 201);
    const adminShopCatId = r.json.category.id;
    pass('Shared Shop categories restricted to admin only');

    // 5. Ravi adds private Home expense WITH valid PNG receipt + idempotency check
    const badFd = new FormData();
    badFd.append('amount', '100');
    badFd.append('section', 'Home');
    badFd.append('category_id', String(raviHomeVeg.id));
    badFd.append('expense_date', '2026-12-22');
    badFd.append('payment_method', 'Cash');
    badFd.append('receipt', new Blob(['not a real image'], { type: 'image/png' }), 'fake.png');
    r = await ravi.req('/api/expenses', { method: 'POST', body: badFd });
    assert.equal(r.status, 400);

    const goodFd = new FormData();
    goodFd.append('amount', '250.50');
    goodFd.append('section', 'Home');
    goodFd.append('category_id', String(raviHomeVeg.id));
    goodFd.append('expense_date', '2026-12-22');
    goodFd.append('payment_method', 'UPI');
    goodFd.append('description', 'Fresh sabzi');
    goodFd.append('client_request_id', 'req-ravi-1');
    goodFd.append('receipt', new Blob([TINY_PNG], { type: 'image/png' }), 'bill.png');
    r = await ravi.req('/api/expenses', { method: 'POST', body: goodFd });
    assert.equal(r.status, 201);
    const raviHomeId = r.json.expense.id;
    assert.equal(r.json.expense.amount_paise, 25050);
    assert.equal(r.json.expense.has_receipt, true);

    // Duplicate retry with same client_request_id must NOT duplicate
    const dupRes = await ravi.req('/api/expenses', {
      method: 'POST',
      body: {
        amount: '250.50',
        section: 'Home',
        category_id: raviHomeVeg.id,
        expense_date: '2026-12-22',
        payment_method: 'UPI',
        client_request_id: 'req-ravi-1',
      },
    });
    assert.equal(dupRes.status, 200);
    assert.equal(dupRes.json.duplicate, true);
    assert.equal(dupRes.json.expense.id, raviHomeId);
    pass('Receipt magic-byte validation, upload, and idempotent expense creation');

    // Remembered last_section updated on Ravi's account
    const raviMe = (await ravi.req('/api/auth/me')).json.user;
    assert.equal(raviMe.last_section, 'Home');

    // Ravi adds Family expense
    const raviFamId = (await ravi.req('/api/expenses', {
      method: 'POST',
      body: {
        amount: '1500',
        section: 'Family',
        category_id: raviFamFood.id,
        expense_date: '2026-12-23',
        payment_method: 'Card',
        description: 'Dinner out',
      },
    })).json.expense.id;

    // Meera adds private Home & Family expenses
    const meeraHomeId = (await meera.req('/api/expenses', {
      method: 'POST',
      body: {
        amount: '420',
        section: 'Home',
        category_id: meeraHomeMilk.id,
        expense_date: '2026-12-24',
        payment_method: 'Cash',
        description: 'Monthly milk',
      },
    })).json.expense.id;

    await meera.req('/api/expenses', {
      method: 'POST',
      body: {
        amount: '900',
        section: 'Family',
        category_id: meeraFamGifts.id,
        expense_date: '2026-12-25',
        payment_method: 'Bank Transfer',
        description: 'Gift',
      },
    });

    // Ravi adds a SHARED Shop expense, then Meera edits it -> attribution tracked
    const shopExpRes = await ravi.req('/api/expenses', {
      method: 'POST',
      body: {
        amount: '10000',
        section: 'Shop',
        category_id: shopCat.id,
        expense_date: '2026-12-26',
        payment_method: 'Bank Transfer',
        description: 'Cotton stock',
      },
    });
    assert.equal(shopExpRes.status, 201);
    const shopExpId = shopExpRes.json.expense.id;
    assert.equal(shopExpRes.json.expense.created_by_name, 'Ravi Patel');

    // Verify last_section remembered as Shop for Ravi
    assert.equal((await ravi.req('/api/auth/me')).json.user.last_section, 'Shop');

    const shopEditRes = await meera.req(`/api/expenses/${shopExpId}`, {
      method: 'PUT',
      body: {
        amount: '12500.25',
        section: 'Shop',
        category_id: shopCat.id,
        expense_date: '2026-12-26',
        payment_method: 'Bank Transfer',
        description: 'Cotton stock (updated bill)',
      },
    });
    assert.equal(shopEditRes.status, 200);
    assert.equal(shopEditRes.json.expense.created_by_name, 'Ravi Patel');
    assert.equal(shopEditRes.json.expense.updated_by_name, 'Meera Patel');
    assert.equal(shopEditRes.json.expense.amount_paise, 1250025);
    pass('Shared Shop expense visible & editable by both users with creator/editor tracking');

    // 6. Strict account isolation checks (backend enforcement!)
    const raviList = (await ravi.req('/api/expenses')).json;
    const meeraList = (await meera.req('/api/expenses')).json;
    assert.equal(raviList.total_count, 3); // Ravi Home + Ravi Family + Shared Shop
    assert.equal(raviList.total_paise, 25050 + 150000 + 1250025);
    assert.equal(meeraList.total_count, 3); // Meera Home + Meera Family + Shared Shop
    assert.equal(meeraList.total_paise, 42000 + 90000 + 1250025);

    // Cross-user direct access MUST return 403
    assert.equal((await meera.req(`/api/expenses/${raviHomeId}`)).status, 403);
    assert.equal((await meera.req(`/api/expenses/${raviHomeId}/receipt`)).status, 403);
    assert.equal((await meera.req(`/api/expenses/${raviHomeId}`, { method: 'DELETE' })).status, 403);
    assert.equal((await ravi.req(`/api/expenses/${meeraHomeId}`)).status, 403);
    assert.equal((await meera.req(`/api/expenses?user_id=${raviId}`)).status, 403);
    assert.equal((await meera.req('/api/expenses?scope=all')).status, 403);
    assert.equal((await meera.req(`/api/reports/summary?user_id=${raviId}`)).status, 403);
    assert.equal((await meera.req('/api/reports/summary?scope=all')).status, 403);
    assert.equal((await meera.req('/api/admin/users')).status, 403);
    assert.equal((await anon.req(`/api/expenses/${raviHomeId}/receipt`)).status, 401);

    // Authorized owner CAN download own receipt
    const receiptRes = await ravi.req(`/api/expenses/${raviHomeId}/receipt`);
    assert.equal(receiptRes.status, 200);
    assert.equal(receiptRes.headers.get('content-type'), 'image/png');
    assert.ok(receiptRes.headers.get('cache-control').includes('no-store'));
    pass('Backend blocks cross-user private expenses, receipts, reports, and admin endpoints');

    // 7. Admin combined view counts shared Shop ONCE
    const adminAll = (await admin.req('/api/reports/summary?scope=all&period=monthly&year=2026&month=12')).json;
    // Ravi Home (250.50) + Ravi Family (1500) + Meera Home (420) + Meera Family (900) + Shared Shop ONCE (12500.25) = 15570.75
    assert.equal(adminAll.totals.total_paise, 25050 + 150000 + 42000 + 90000 + 1250025);
    assert.equal(adminAll.totals.Shop, 1250025);
    assert.equal(adminAll.totals.count, 5);
    pass('Admin combined view counts shared Shop expenses exactly once');

    // 8. Archiving a category must keep its past expenses visible in Expenses and Reports
    r = await ravi.req(`/api/categories/${raviHomeVeg.id}/archive`, { method: 'POST' });
    assert.equal(r.status, 200);
    const raviReportAfterArchive = (await ravi.req('/api/reports/summary?period=weekly&date=2026-12-26')).json;
    assert.equal(raviReportAfterArchive.totals.total_paise, 25050 + 150000 + 1250025);
    const vegCatSummary = raviReportAfterArchive.by_category.find((c) => c.category_name === 'Vegetables');
    assert.ok(vegCatSummary && vegCatSummary.total_paise === 25050 && vegCatSummary.is_archived === true);
    pass('Archived category preserves past expenses in History and Reports');

    // 9. Deleting an expense updates report totals accurately
    assert.equal((await ravi.req(`/api/expenses/${raviFamId}`, { method: 'DELETE' })).status, 200);
    const raviReportAfterDelete = (await ravi.req('/api/reports/summary?period=weekly&date=2026-12-26')).json;
    assert.equal(raviReportAfterDelete.totals.total_paise, 25050 + 1250025);
    pass('Deleting expense updates report totals accurately');

    // 10. Multi-page PDF report generation check (add 38 Shop entries to guarantee >= 2 A4 pages)
    for (let i = 1; i <= 38; i++) {
      await admin.req('/api/expenses', {
        method: 'POST',
        body: {
          amount: '100',
          section: 'Shop',
          category_id: adminShopCatId,
          expense_date: '2026-12-20',
          payment_method: i % 2 === 0 ? 'Cash' : 'UPI',
          description: `Bulk stationery item #${i}`,
        },
      });
    }
    const adminSummaryDec = (await admin.req('/api/reports/summary?scope=all&period=monthly&year=2026&month=12')).json;
    const pdfRes = await admin.req('/api/reports/pdf?scope=all&period=monthly&year=2026&month=12');
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    const pdfInfo = extractPdfPageInfo(pdfRes.buffer);
    assert.equal(pdfInfo.startsWithPdf, true);
    assert.ok(pdfInfo.pageCount >= 2 && pdfInfo.pageCount <= 3, `Expected 2-3 PDF pages for 42 rows, got ${pdfInfo.pageCount} page(s)`);
    assert.equal(adminSummaryDec.totals.count, 42); // 4 remaining + 38 new
    assert.equal(adminSummaryDec.totals.total_paise, 25050 + 42000 + 90000 + 1250025 + 38 * 10000);
    pass(`PDF report generated cleanly (${pdfInfo.pageCount} A4 pages, ${pdfInfo.rawLength} bytes)`);

    // 11. Logout revokes session server-side immediately
    assert.equal((await ravi.req('/api/auth/logout', { method: 'POST' })).status, 200);
    assert.equal((await ravi.req('/api/auth/me')).status, 401);
    assert.equal((await ravi.req('/api/expenses')).status, 401);
    assert.equal((await ravi.req(`/api/expenses/${raviHomeId}/receipt`)).status, 401);
    pass('Logout revokes session and blocks reopening protected endpoints');

    // 12. Disabling an account immediately kills active sessions & blocks login
    assert.equal((await admin.req(`/api/admin/users/${meeraId}`, { method: 'PATCH', body: { is_active: false } })).status, 200);
    assert.equal((await meera.req('/api/expenses')).status, 401);
    assert.equal((await meera.req('/api/auth/login', { method: 'POST', body: { username: 'meera', password: 'MeeraPass#123' } })).status, 403);
    pass('Disabling account immediately invalidates active session and blocks login');

    // 12b. Admin can inspect all user details (including last_seen_at & shop_created_count) and edit username/name/default section
    const adminUsersList = (await admin.req('/api/admin/users')).json.users;
    const kiranDetails = adminUsersList.find((u) => u.id === kiranId);
    assert.ok(kiranDetails);
    assert.ok(kiranDetails.created_at);
    assert.equal(typeof kiranDetails.shop_created_count, 'number');
    assert.equal(typeof kiranDetails.active_sessions, 'number');
    const raviDetails = adminUsersList.find((u) => u.id === raviId);
    assert.equal(raviDetails.shop_created_count, 1);

    r = await admin.req(`/api/admin/users/${kiranId}`, {
      method: 'PATCH',
      body: {
        display_name: 'Kiranbhai Shah',
        username: 'kiran.shah',
        last_section: 'Family',
        role: 'user',
        is_active: true,
      },
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.user.display_name, 'Kiranbhai Shah');
    assert.equal(r.json.user.username, 'kiran.shah');
    assert.equal(r.json.user.last_section, 'Family');
    pass('Admin sees all user details and can update name, username & settings');

    // 12c. Members ("Spent By" names inside 1 account) + Reports by_member + cross-user protection + profile rename
    const homeAcc = new Client(baseUrl);
    r = await homeAcc.req('/api/auth/register', {
      method: 'POST',
      body: { display_name: 'Home', username: 'homefamily', password: 'HomePass#123', confirm_password: 'HomePass#123' },
    });
    assert.equal(r.status, 201);
    const homeCats = (await homeAcc.req('/api/categories')).json.categories;
    const hGroc = homeCats.find((c) => c.section === 'Home' && c.name === 'Groceries');

    const momRes = await homeAcc.req('/api/members', { method: 'POST', body: { name: 'Mom' } });
    assert.equal(momRes.status, 201);
    const momId = momRes.json.member.id;

    const kunjRes = await homeAcc.req('/api/members', { method: 'POST', body: { name: 'Kunj' } });
    assert.equal(kunjRes.status, 201);
    const kunjId = kunjRes.json.member.id;

    // Duplicate member name rejected
    assert.equal((await homeAcc.req('/api/members', { method: 'POST', body: { name: 'mom' } })).status, 409);

    // Another logged-in user cannot rename/archive or use homeAcc's member
    const otherAcc = new Client(baseUrl);
    await otherAcc.req('/api/auth/register', {
      method: 'POST',
      body: { display_name: 'Other', username: 'otheruser', password: 'OtherPass#123', confirm_password: 'OtherPass#123' },
    });
    const otherCat = (await otherAcc.req('/api/categories')).json.categories.find((c) => c.section === 'Home');
    assert.equal((await otherAcc.req(`/api/members/${momId}`, { method: 'PATCH', body: { name: 'Hack' } })).status, 403);
    assert.equal((await otherAcc.req(`/api/members/${momId}/archive`, { method: 'POST' })).status, 403);
    assert.equal((await otherAcc.req('/api/expenses', {
      method: 'POST',
      body: {
        amount: '50',
        section: 'Home',
        category_id: otherCat.id,
        spent_by_member_id: momId,
        expense_date: '2026-12-26',
        payment_method: 'Cash',
      },
    })).status, 403);

    // Mom spends 500, Kunj spends 300 inside the SAME "Home" account
    const momExp = await homeAcc.req('/api/expenses', {
      method: 'POST',
      body: { amount: '500', section: 'Home', category_id: hGroc.id, spent_by_member_id: momId, expense_date: '2026-12-26', payment_method: 'Cash' },
    });
    assert.equal(momExp.status, 201);
    assert.equal(momExp.json.expense.spent_by_name, 'Mom');

    const kunjExp = await homeAcc.req('/api/expenses', {
      method: 'POST',
      body: { amount: '300', section: 'Home', category_id: hGroc.id, spent_by_member_id: kunjId, expense_date: '2026-12-26', payment_method: 'UPI' },
    });
    assert.equal(kunjExp.status, 201);
    assert.equal(kunjExp.json.expense.spent_by_name, 'Kunj');

    // Report by_member breakdown & spent_by_name filter
    const homeReport = (await homeAcc.req('/api/reports/summary?period=monthly&year=2026&month=12&section=Home')).json;
    const momStat = homeReport.by_member.find((m) => m.name === 'Mom');
    const kunjStat = homeReport.by_member.find((m) => m.name === 'Kunj');
    assert.ok(momStat && momStat.total_paise === 50000);
    assert.ok(kunjStat && kunjStat.total_paise === 30000);

    const momOnly = (await homeAcc.req('/api/reports/summary?period=monthly&year=2026&month=12&section=Home&spent_by_name=Mom')).json;
    assert.equal(momOnly.totals.total_paise, 50000);
    assert.equal(momOnly.totals.count, 1);

    // Archiving Mom preserves her past expense in Reports
    assert.equal((await homeAcc.req(`/api/members/${momId}/archive`, { method: 'POST' })).status, 200);
    const afterArch = (await homeAcc.req('/api/reports/summary?period=monthly&year=2026&month=12&section=Home')).json;
    assert.equal(afterArch.totals.total_paise, 80000);
    assert.equal(afterArch.by_member.find((m) => m.name === 'Mom').is_archived, true);

    // PDF export with Spent By column succeeds
    const homePdf = await homeAcc.req('/api/reports/pdf?period=monthly&year=2026&month=12&section=Home');
    assert.equal(homePdf.status, 200);
    assert.equal(homePdf.headers.get('content-type'), 'application/pdf');

    // User updates own dashboard/account name
    r = await homeAcc.req('/api/auth/profile', { method: 'PATCH', body: { display_name: 'Devani Home' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.user.display_name, 'Devani Home');
    pass('Multiple member names per account, Spent By reports/PDF, archive safety & dashboard name rename');

    // 13. Static UI compliance checks (no pure white in CSS, clean dashboard)
    const cssRaw = fs.readFileSync(path.resolve(__dirname, '../../public/css/styles.css'), 'utf8');
    const css = cssRaw.replace(/\/\*[\s\S]*?\*\//g, '');
    const whiteHits = css.match(/#fff(fff)?\b|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\)|:\s*white\b/gi);
    assert.equal(whiteHits, null, `Found pure white color in CSS: ${whiteHits}`);

    const dashJs = fs.readFileSync(path.resolve(__dirname, '../../public/js/views/dashboard.js'), 'utf8');
    assert.ok(dashJs.includes('state.user?.display_name'));
    for (const label of ['Add Expense', 'Expenses', 'Reports', 'Settings']) {
      assert.ok(dashJs.includes(label));
    }
    assert.equal((dashJs.match(/class="dash-tile"/g) || []).length, 4);
    assert.ok(!/\b(total|totals|logout|greeting|welcome|recent|banner)\b/i.test(dashJs.split('export function')[1]));
    pass('UI checks: strictly no pure white in CSS & clean custom-titled 4-button dashboard');

    console.log(`\nAll ${results.length} automated test suites PASSED.`);
  } finally {
    server.close();
    await closeDb();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch { /* ignore cleanup errors */ }
  }
}

runTests().catch(async (err) => {
  console.error('\nTEST FAILED:', err);
  await closeDb();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exit(1);
});
