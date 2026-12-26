'use strict';

const path = require('node:path');
const express = require('express');
const config = require('./config');
const { getDb, closeDb } = require('./db');
const { csrfCheck, noStore } = require('./middleware/auth');

const authRoutes = require('./routes/auth');
const categoryRoutes = require('./routes/categories');
const expenseRoutes = require('./routes/expenses');
const reportRoutes = require('./routes/reports');
const adminRoutes = require('./routes/admin');

function createApp() {
  const app = express();

  app.disable('x-powered-by');
  if (config.trustProxy) {
    app.set('trust proxy', config.trustProxy);
  }

  // Ensure DB schema is initialized
  getDb();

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
  app.get('/api/health', noStore, (req, res) => {
    const db = getDb();
    const userCount = db.prepare('SELECT COUNT(*) AS cnt FROM users WHERE is_active = 1').get();
    res.json({
      status: 'ok',
      app: config.appName,
      needs_setup: (userCount?.cnt ?? 0) === 0,
      time: new Date().toISOString(),
    });
  });

  // Protect all /api routes from caching and CSRF
  app.use('/api', noStore, csrfCheck);
  app.use('/api/auth', authRoutes);
  app.use('/api/categories', categoryRoutes);
  app.use('/api/expenses', expenseRoutes);
  app.use('/api/reports', reportRoutes);
  app.use('/api/admin', adminRoutes);

  // Unknown API routes return JSON 404
  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Service worker should not be aggressively cached by HTTP layer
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

  // Static frontend shell (no receipts are inside public/)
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

  // SPA fallback for client-side routes (History API)
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path.startsWith('/api/')) return next();
    res.setHeader('Cache-Control', 'no-store, must-revalidate');
    return res.sendFile(path.join(config.publicDir, 'index.html'));
  });

  // Global error handler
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
  const app = createApp();
  const server = app.listen(config.port, config.host, () => {
    const db = getDb();
    const activeUsers = db.prepare('SELECT COUNT(*) AS cnt FROM users WHERE is_active = 1').get();
    const displayHost = (config.host === '0.0.0.0' || config.host === '::') ? 'localhost' : config.host;
    console.log(`${config.appName} server listening on http://${displayHost}:${config.port}`);
    if (displayHost !== config.host) {
      console.log(`Bound to ${config.host}:${config.port} (open http://localhost:${config.port} in your browser)`);
    }
    console.log(`Database: ${config.dbPath}`);
    console.log(`Receipts directory: ${config.receiptsDir}`);
    if ((activeUsers?.cnt ?? 0) === 0) {
      console.log('Notice: No active accounts found yet. Run "npm run setup-admin" to create the admin account.');
    }
  });

  function shutdown() {
    console.log('Shutting down Shreeji Bava server...');
    server.close(() => {
      closeDb();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 5000).unref();
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createApp };
