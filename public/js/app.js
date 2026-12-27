// Shreeji Bava — Main SPA Router, Auth Gate, History API Back-Button Guard & SW Registration

import { apiRequest, setUnauthorizedHandler } from './api.js';
import { state, setAuthenticatedUser, clearPrivateState } from './state.js';
import { closeModal, showToast } from './ui.js';
import { renderLogin } from './views/login.js';
import { renderAdminLogin } from './views/adminLogin.js';
import { renderRegister } from './views/register.js';
import { renderDashboard } from './views/dashboard.js';
import { renderAddExpense } from './views/addExpense.js';
import { renderExpenses } from './views/expenses.js';
import { renderExpenseDetail } from './views/expenseDetail.js';
import { renderReports } from './views/reports.js';
import {
  renderSettingsMenu,
  renderAccountSettings,
  renderChangePassword,
  renderManageCategories,
  renderManageMembers,
  renderAdminUsers,
} from './views/settings.js';

const appEl = document.getElementById('app');

let currentPath = '/login';
let ignoreNextPop = false;
let pendingNotice = '';
let internalDepth = 0;

function normalizePath(path) {
  if (!path || path === '/') return '/dashboard';
  return path.replace(/\/+$/, '') || '/dashboard';
}

function parentPathFor(path) {
  if (path === '/dashboard' || path === '/login') return '/dashboard';
  if (path.startsWith('/expenses/')) return '/expenses';
  if (path.startsWith('/edit/')) return `/expenses/${path.split('/')[2]}`;
  if (path.startsWith('/settings/')) return '/settings';
  return '/dashboard';
}

async function confirmCanLeave() {
  if (typeof state.beforeLeaveGuard === 'function') {
    const allowed = await state.beforeLeaveGuard();
    if (allowed) {
      state.beforeLeaveGuard = null;
    }
    return allowed;
  }
  return true;
}

async function navigate(targetPath, { replace = false, skipGuard = false } = {}) {
  const path = normalizePath(targetPath);

  if (!skipGuard && path !== currentPath) {
    const ok = await confirmCanLeave();
    if (!ok) return;
  }

  closeModal();

  // Strictly block protected screens when logged out (allow /login, /register, /admin-login)
  if (!state.user && path !== '/login' && path !== '/register' && path !== '/admin-login') {
    currentPath = '/login';
    history.replaceState({ path: '/login', epoch: state.authEpoch }, '', '/login');
    renderRoute('/login');
    return;
  }

  currentPath = path;
  const histState = { path, epoch: state.authEpoch };
  if (replace) {
    history.replaceState(histState, '', path);
  } else {
    history.pushState(histState, '', path);
    internalDepth += 1;
  }
  renderRoute(path);
}

async function goBack() {
  const ok = await confirmCanLeave();
  if (!ok) return;

  const fallback = parentPathFor(currentPath);
  if (internalDepth > 0) {
    internalDepth -= 1;
    history.back();
  } else {
    navigate(fallback, { replace: true, skipGuard: true });
  }
}

async function performLogout(notice = 'You have been logged out.') {
  try {
    await apiRequest('/api/auth/logout', { method: 'POST', skipAuthRedirect: true });
  } catch {
    // Still clear local private state immediately even if connection dropped
  }
  clearPrivateState();
  pendingNotice = notice;
  currentPath = '/login';
  internalDepth = 0;
  // Overwrite current history entry so Back button cannot reopen protected screens
  history.replaceState({ path: '/login', epoch: state.authEpoch }, '', '/login');
  // Push a fresh login entry to trap Android Back on login screen
  history.pushState({ path: '/login', epoch: state.authEpoch }, '', '/login');
  renderRoute('/login');
}

function renderRoute(path) {
  window.scrollTo({ top: 0, behavior: 'instant' });

  if (!state.user) {
    if (path === '/register') {
      renderRegister(appEl, { navigate });
      return;
    }
    if (path === '/admin-login') {
      renderAdminLogin(appEl, { navigate });
      return;
    }
    const notice = pendingNotice;
    pendingNotice = '';
    renderLogin(appEl, { navigate, notice });
    return;
  }

  if (path === '/login' || path === '/register' || path === '/admin-login') {
    renderDashboard(appEl, { navigate, goBack, performLogout });
    return;
  }

  const ctx = { navigate, goBack, performLogout };

  if (path === '/dashboard' || path === '/') {
    renderDashboard(appEl, ctx);
    return;
  }
  if (path === '/add') {
    renderAddExpense(appEl, ctx);
    return;
  }
  const editMatch = path.match(/^\/edit\/(\d+)$/);
  if (editMatch) {
    renderAddExpense(appEl, { ...ctx, editId: Number(editMatch[1]) });
    return;
  }
  if (path === '/expenses') {
    renderExpenses(appEl, ctx);
    return;
  }
  const detailMatch = path.match(/^\/expenses\/(\d+)$/);
  if (detailMatch) {
    renderExpenseDetail(appEl, { ...ctx, id: Number(detailMatch[1]) });
    return;
  }
  if (path === '/reports') {
    renderReports(appEl, ctx);
    return;
  }
  if (path === '/settings') {
    renderSettingsMenu(appEl, ctx);
    return;
  }
  if (path === '/settings/account') {
    renderAccountSettings(appEl, ctx);
    return;
  }
  if (path === '/settings/password') {
    renderChangePassword(appEl, ctx);
    return;
  }
  if (path === '/settings/categories') {
    renderManageCategories(appEl, ctx);
    return;
  }
  if (path === '/settings/members') {
    renderManageMembers(appEl, ctx);
    return;
  }
  if (path === '/settings/admin') {
    renderAdminUsers(appEl, ctx);
    return;
  }

  // Fallback to Dashboard
  currentPath = '/dashboard';
  history.replaceState({ path: '/dashboard', epoch: state.authEpoch }, '', '/dashboard');
  renderDashboard(appEl, ctx);
}

// Android system Back / browser Back interception
window.addEventListener('popstate', async (event) => {
  if (ignoreNextPop) {
    ignoreNextPop = false;
    return;
  }

  // If logged out, NEVER allow Back to reopen a protected screen (allow /login, /register, /admin-login)
  if (!state.user) {
    const dest = (window.location.pathname === '/register' || window.location.pathname === '/admin-login')
      ? window.location.pathname
      : '/login';
    if (window.location.pathname !== dest) {
      history.replaceState({ path: dest, epoch: state.authEpoch }, '', dest);
    }
    currentPath = dest;
    renderRoute(dest);
    return;
  }

  // If previous history entry belongs to an older logged-out epoch, force dashboard/login check
  if (event.state && event.state.epoch !== undefined && event.state.epoch !== state.authEpoch) {
    history.replaceState({ path: '/dashboard', epoch: state.authEpoch }, '', '/dashboard');
    currentPath = '/dashboard';
    renderRoute('/dashboard');
    return;
  }

  // Protect unsaved changes on Add/Edit Expense when Android Back is pressed
  if (typeof state.beforeLeaveGuard === 'function') {
    const returnTo = currentPath;
    // Stay visually on current URL while confirmation modal is open
    ignoreNextPop = true;
    history.pushState({ path: returnTo, epoch: state.authEpoch }, '', returnTo);
    const allowed = await confirmCanLeave();
    if (allowed) {
      const target = parentPathFor(returnTo);
      navigate(target, { replace: true, skipGuard: true });
    }
    return;
  }

  const nextPath = normalizePath(window.location.pathname);
  if (nextPath === '/login' && state.user) {
    // Authenticated user pressing Back shouldn't dump onto login form
    history.replaceState({ path: '/dashboard', epoch: state.authEpoch }, '', '/dashboard');
    currentPath = '/dashboard';
    renderRoute('/dashboard');
    return;
  }

  closeModal();
  currentPath = nextPath;
  renderRoute(nextPath);
});

// Defend against bfcache restoring a protected screen after logout
window.addEventListener('pageshow', (event) => {
  if (event.persisted && !state.user) {
    currentPath = '/login';
    history.replaceState({ path: '/login', epoch: state.authEpoch }, '', '/login');
    renderRoute('/login');
  }
});

// Global 401 handler (e.g. session revoked / disabled by admin)
setUnauthorizedHandler((msg) => {
  if (state.user) {
    clearPrivateState();
    pendingNotice = msg || 'Session expired. Please log in again.';
    currentPath = '/login';
    history.replaceState({ path: '/login', epoch: state.authEpoch }, '', '/login');
    renderRoute('/login');
    showToast(pendingNotice, 'error');
  }
});

// Capture Android Chrome PWA install prompt so users can install with one tap
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  state.installPrompt = event;
  window.dispatchEvent(new CustomEvent('sb:install-available'));
});

window.addEventListener('appinstalled', () => {
  state.installPrompt = null;
  window.dispatchEvent(new CustomEvent('sb:install-available'));
});

async function bootstrap() {
  // Register Service Worker (caches static shell ONLY, never private API data)
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      // Ignore SW registration error on unsupported environments
    });
  }

  const requestedPath = normalizePath(window.location.pathname);

  try {
    const data = await apiRequest('/api/auth/me', { skipAuthRedirect: true });
    setAuthenticatedUser(data.user);
    const landing = (requestedPath === '/login' || requestedPath === '/register' || requestedPath === '/admin-login') ? '/dashboard' : requestedPath;
    currentPath = landing;
    history.replaceState({ path: landing, epoch: state.authEpoch }, '', landing);
    renderRoute(landing);
  } catch (err) {
    clearPrivateState();
    if (err.isNetworkError) {
      pendingNotice = 'Unable to reach server. Please check your connection and try again.';
    }
    const fallback = (requestedPath === '/register' || requestedPath === '/admin-login') ? requestedPath : '/login';
    currentPath = fallback;
    history.replaceState({ path: fallback, epoch: state.authEpoch }, '', fallback);
    renderRoute(fallback);
  }
}

bootstrap();
