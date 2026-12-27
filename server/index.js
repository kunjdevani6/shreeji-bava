'use strict';

const path = require('node:path');
const express = require('express');
const config = require('./config');
const { initDatabase, getDb, closeDb } = require('./db');
const { isSupabaseStorageEnabled } = require('./utils/storage');
const { csrfCheck, noStore } = require('./middleware/auth');

const authRoutes = require('./routes/auth');
const categoryRoutes = require('./routes/categories');
const memberRoutes = require('./routes/members');
const expenseRoutes = require('./routes/expenses');
const reportRoutes = require('./routes/reports');
const adminRoutes = require('./routes/admin');

async function createApp() {
  const app = express();

  app.disable('x-powered-by');
  if (config.trustProxy) {
    app.set('trust proxy', config.trustProxy);
  }

  // Initialize database schema (PostgreSQL if DATABASE_URL is set, otherwise local SQLite)
  await initDatabase();

  // Security headers
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Permissions-Policy',
      'camera=(self), microphone=(), geolocation=(), payment=()'
    );
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "font-src 'self'",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ].join('; ')
    );
    next();
  });

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));

  // Health check (public, no private data)
  app.get('/api/health', noStore, async (req, res, next) => {
    try {
      const db = getDb();
      const row = await db.get('SELECT COUNT(*) AS cnt FROM users WHERE is_active = 1');
      return res.json({
        status: 'ok',
        app: config.appName,
        database: db.dialect,
        storage: isSupabaseStorageEnabled() ? 'supabase' : 'local',
        needs_setup: Number(row?.cnt ?? 0) === 0,
        time: new Date().toISOString(),
      });
    } catch (err) {
      return next(err);
    }
  });

  // Protect all /api routes from caching and CSRF
  app.use('/api', noStore, csrfCheck);
  app.use('/api/auth', authRoutes);
  app.use('/api/categories', categoryRoutes);
  app.use('/api/members', memberRoutes);
  app.use('/api/expenses', expenseRoutes);
  app.use('/api/reports', reportRoutes);
  app.use('/api/admin', adminRoutes);

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.get('/sw.js', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Service-Worker-Allowed', '/');
    res.sendFile(path.join(config.publicDir, 'sw.js'));
  });

  app.get('/manifest.webmanifest', (req, res) => {
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(config.publicDir, 'manifest.webmanifest'));
  });

  app.use(express.static(config.publicDir, {
    index: false,
    etag: true,
    maxAge: config.isProd ? '1h' : 0,
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-store, must-revalidate');
      }
    },
  }));

  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path.startsWith('/api/')) return next();
    res.setHeader('Cache-Control', 'no-store, must-revalidate');
    return res.sendFile(path.join(config.publicDir, 'index.html'));
  });

  app.use((err, req, res, _next) => {
    console.error('Unhandled server error:', err);
    if (res.headersSent) return;
    if (req.path.startsWith('/api/')) {
      return res.status(500).json({ error: 'An unexpected server error occurred. Please try again.' });
    }
    return res.status(500).send('Internal Server Error');
  });

  return app;
}

if (require.main === module) {
  createApp()
    .then((app) => {
      const server = app.listen(config.port, config.host, async () => {
        const db = getDb();
        const activeUsers = await db.get('SELECT COUNT(*) AS cnt FROM users WHERE is_active = 1');
        const displayHost = (config.host === '0.0.0.0' || config.host === '::') ? 'localhost' : config.host;
        console.log(`${config.appName} server listening on http://${displayHost}:${config.port}`);
        if (displayHost !== config.host) {
          console.log(`Bound to ${config.host}:${config.port} (open http://localhost:${config.port} in your browser)`);
        }
        console.log(`Database mode: ${db.dialect}`);
        console.log(`Receipt storage: ${isSupabaseStorageEnabled() ? 'Supabase Private Bucket' : config.receiptsDir}`);
        if (Number(activeUsers?.cnt ?? 0) === 0) {
          console.log('Notice: No active accounts found yet. Run "npm run setup-admin" to create the admin account.');
        }
      });

      function shutdown() {
        console.log('Shutting down Shreeji Bava server...');
        server.close(async () => {
          await closeDb();
          process.exit(0);
        });
        setTimeout(() => process.exit(1), 5000).unref();
      }

      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('Failed to start Shreeji Bava server:', err);
      process.exit(1);
    });
}

module.exports = { createApp };
