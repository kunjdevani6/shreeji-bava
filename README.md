# Shreeji Bava — Private Expense Manager PWA

**Shreeji Bava** is a complete, private, installable Progressive Web App (PWA) built for 4–5 Android phones to track **Home**, **Shop (shared)**, and **Family** expenses with separate login accounts, a warm beige & brown interface, real backend persistence, strict permission enforcement, spending reports, and printable A4 PDF exports.

---

## Features & Architecture

- **Backend:** Node.js (v22.13+ / v24+ with built-in `node:sqlite`), Express 5, Multer (magic-byte image validation), PDFKit with open-licensed **DejaVu Sans** font (renders `₹` crisply across platforms).
- **Database:** SQLite in WAL mode (`server/db/schema.sql`), exact integer **paise** storage (`1 INR = 100 paise`), foreign keys enabled, atomic transactions, idempotent expense creation (`client_request_id`).
- **Authentication & Security:**
  - `scrypt` password hashing with unique 16-byte random salt per user and timing-safe comparison (`crypto.timingSafeEqual`).
  - No hardcoded credentials and no public registration.
  - Opaque session tokens hashed with SHA-256 in the database, sent via `HttpOnly; SameSite=Lax; Secure` cookies.
  - CSRF protection (`Origin` validation + `X-Requested-With: ShreejiBava` header).
  - Private receipts stored outside `public/` in `data/receipts/` and served exclusively through authenticated `/api/expenses/:id/receipt`.
  - Strict backend authorization check on every expense, category, report, PDF, receipt, and admin endpoint.
- **Data Separation:**
  - Each user sees and manages only their own private **Home** and **Family** expenses.
  - All authorized accounts share one single **Shop** ledger (each shared Shop expense is counted **once**).
  - Every expense records who created and last edited it.
- **Frontend PWA:**
  - Vanilla ES modules (`public/`) with zero build step and fast Android cold start.
  - Warm beige & brown palette (`#E8DDCA`, `#DCCBB2`, `#F1E5D2`, `#B5A18B`, `#403329`, `#967451`) with **no pure white surfaces**.
  - Ultra-clean Dashboard: **Shreeji Bava** + 4 large 2×2 buttons (`Add Expense`, `Expenses`, `Reports`, `Settings`).
  - Top-left back arrow & Android system Back button support, with unsaved-changes confirmation on expense forms.
  - Service Worker caches **only** static shell files — never `/api/*`, receipts, or private authenticated data.

---

## Project Structure

```
shreeji-bava/
├── package.json
├── .env.example
├── Dockerfile
├── Caddyfile.example
├── server/
│   ├── index.js                  # Express app, security headers, static serving
│   ├── config.js                 # .env loader & configuration
│   ├── db/
│   │   ├── schema.sql            # Complete SQLite schema
│   │   └── index.js              # DB init, seeding, permission helpers
│   ├── middleware/
│   │   └── auth.js               # Cookie sessions, CSRF, requireAuth, requireAdmin
│   ├── routes/
│   │   ├── auth.js               # Login, logout, me, change password
│   │   ├── categories.js         # Private & shared Shop category CRUD/archive
│   │   ├── expenses.js           # Expense CRUD, idempotency, protected receipts
│   │   ├── reports.js            # Weekly/Monthly/Yearly/Custom summary & A4 PDF
│   │   └── admin.js              # User management & ledger summaries
│   ├── utils/
│   │   ├── crypto.js             # scrypt hashing & token helpers
│   │   └── format.js             # Exact paise parser, INR formatter, IST date ranges
│   ├── scripts/
│   │   ├── setup-admin.js        # Create/reset initial admin account
│   │   ├── backup.js             # Atomic DB snapshot + receipts backup
│   │   ├── restore.js            # Safe DB + receipts restore
│   │   └── generate-icons.js     # Generates PWA PNG icons
│   └── tests/
│       └── e2e.test.js           # Comprehensive automated test suite
└── public/
    ├── index.html
    ├── manifest.webmanifest
    ├── sw.js
    ├── icons/                    # 180, 192, 512, maskable-512 PNG icons
    ├── css/styles.css
    └── js/
        ├── app.js                # Router, History API back-button & logout lock
        ├── api.js
        ├── format.js
        ├── icons.js
        ├── state.js
        ├── ui.js
        └── views/                # login, dashboard, addExpense, expenses, detail, reports, settings
```

---

## Quick Local Setup & Admin Creation

1. **Requirements:** Node.js **v22.13+** (v24 recommended).
2. **Install dependencies:**
   ```bash
   npm install
   ```
3. **Create `.env`:**
   Copy `.env.example` to `.env`. For local plain HTTP testing set `COOKIE_SECURE=false` and `TRUST_PROXY=false`.
4. **Create the Admin account (interactive, never hardcoded):**
   ```bash
   npm run setup-admin
   ```
   Or non-interactively using environment variables:
   ```bash
   ADMIN_USERNAME=admin ADMIN_NAME="Owner" ADMIN_PASSWORD="YourStrongPassword" npm run setup-admin
   ```
5. **Start the server:**
   ```bash
   npm start
   ```
   Open `http://localhost:3000`.
6. **Create the 4–5 family/staff accounts:**
   Log in as Admin → **Settings** → **Admin User Management** → **Create New Account**.

---

## HTTPS Deployment Options

Because Android PWA installation (`Add to Home screen` / standalone app) and camera access require **HTTPS**, deploy behind HTTPS using any of these options:

### Option A: VPS (Ubuntu/Debian) + Caddy (Automatic Let's Encrypt HTTPS)
1. Clone/copy the project to `/opt/shreeji-bava` and run `npm ci --omit=dev`.
2. Copy `.env.example` to `.env` with `NODE_ENV=production`, `COOKIE_SECURE=true`, `TRUST_PROXY=true`.
3. Run `npm run setup-admin`.
4. Run Node with `systemd` or `pm2` (`pm2 start server/index.js --name shreeji-bava && pm2 save`).
5. Install Caddy, copy `Caddyfile.example` to `/etc/caddy/Caddyfile`, replace `expenses.yourdomain.com` with your domain, and reload Caddy (`sudo systemctl reload caddy`).

### Option B: Docker (Railway / Render / Fly.io / self-hosted)
1. Build and run with a **persistent volume** mounted at `/data` (so SQLite DB and receipts survive redeploys):
   ```bash
   docker build -t shreeji-bava .
   docker run -d --name shreeji-bava -p 3000:3000 -v shreeji_data:/data --restart unless-stopped shreeji-bava
   docker exec -it shreeji-bava node server/scripts/setup-admin.js
   ```
2. Put HTTPS in front (Railway/Render/Fly.io provide HTTPS automatically).

### Option C: Local PC/Raspberry Pi + Cloudflare Tunnel
If hosting at home or in the shop without opening router ports, run `npm start` locally and expose `http://localhost:3000` over HTTPS using `cloudflared` (Cloudflare Tunnel). Keep `TRUST_PROXY=true` and `COOKIE_SECURE=true`.

---

## Android Phone Installation (No Play Store Needed)

Repeat on each of the 4–5 Android phones:
1. Open **Google Chrome** on the Android phone.
2. Navigate to your HTTPS URL (e.g., `https://expenses.yourdomain.com`).
3. Log in with that person's unique username and password.
4. Tap Chrome's menu (`⋮` in the top-right corner) → **Install app** (or **Add to Home screen**).
5. Confirm **Install**. The **Shreeji Bava** icon appears on the home screen and launches full-screen in standalone mode with a matching warm beige splash screen.

---

## Backup & Restore

### Backup (safe while server is running)
```bash
npm run backup
```
Creates a timestamped folder inside `data/backups/backup-YYYY-MM-DDTHH-MM-SS/` containing:
- `shreeji-bava.sqlite` (atomic `VACUUM INTO` snapshot)
- `receipts/` (all uploaded receipt photos)
- `manifest.json`

Schedule a daily cron job (Linux) or Task Scheduler job (Windows) and copy `data/backups/` to an off-device drive or private cloud folder.

### Restore
1. **Stop** the running Shreeji Bava server first.
2. Run:
   ```bash
   node server/scripts/restore.js data/backups/backup-YYYY-MM-DDTHH-MM-SS
   ```
   A safety copy of the existing database (`*.pre-restore-*`) is automatically saved before overwriting.
3. Restart the server (`npm start` / `pm2 restart shreeji-bava`).

---

## Automated Tests

Run the full end-to-end verification suite covering authentication, private data separation, shared Shop syncing, cross-user backend authorization blocks, category archiving, exact paise math, report date ranges (Mon–Sun weekly, monthly, yearly, custom), PDF export validity and exact total matching, and logout session revocation:

```bash
npm test
```
