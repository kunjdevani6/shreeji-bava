'use strict';

/**
 * Shreeji Bava Service Worker
 * Security rule: ONLY static app-shell assets are cached.
 * NEVER cache /api/*, receipts, PDFs, or any authenticated user data.
 */

const SHELL_CACHE = 'shreeji-bava-shell-v5';

const STATIC_SHELL_FILES = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/css/styles.css',
  '/js/app.js',
  '/js/api.js',
  '/js/format.js',
  '/js/icons.js',
  '/js/state.js',
  '/js/ui.js',
  '/js/views/login.js',
  '/js/views/adminLogin.js',
  '/js/views/register.js',
  '/js/views/dashboard.js',
  '/js/views/addExpense.js',
  '/js/views/expenses.js',
  '/js/views/expenseDetail.js',
  '/js/views/reports.js',
  '/js/views/settings.js',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(STATIC_SHELL_FILES)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'CLEAR_PRIVATE_STATE') {
    // Defense in depth: ensure no stray non-shell caches exist after logout.
    event.waitUntil(
      caches.keys().then((keys) =>
        Promise.all(keys.filter((k) => k !== SHELL_CACHE).map((k) => caches.delete(k)))
      )
    );
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // NEVER intercept or cache API calls, receipts, or PDF exports
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/receipts/')) {
    return;
  }

  // SPA navigation requests: always try network first, fall back to cached shell HTML
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(() => caches.match('/index.html'))
    );
    return;
  }

  // Static shell files only: network-first with cache fallback so updates apply quickly
  if (STATIC_SHELL_FILES.includes(url.pathname)) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
  }
});
