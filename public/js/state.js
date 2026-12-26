// Centralized in-memory state — wiped completely on logout

export const state = {
  user: null,
  // Admin ledger viewing scope: { scope: 'mine'|'user'|'all', user_id: null|number, label: string }
  ledgerScope: {
    scope: 'mine',
    user_id: null,
    label: '',
  },
  // Cached categories for current user session only (cleared on logout)
  categories: [],
  // Optional guard function returning Promise<boolean> (true = allow leave, false = stay)
  beforeLeaveGuard: null,
  // Navigation history depth marker for reliable back navigation
  authEpoch: 0,
  // Deferred Android Chrome PWA install prompt (cleared after use)
  installPrompt: null,
};

export function setAuthenticatedUser(user) {
  state.user = user;
  state.ledgerScope = {
    scope: 'mine',
    user_id: null,
    label: user?.display_name || '',
  };
  state.categories = [];
  state.beforeLeaveGuard = null;
  state.authEpoch += 1;
}

export function setLedgerScope({ scope = 'mine', user_id = null, label = '' }) {
  state.ledgerScope = { scope, user_id, label };
}

export function getScopeParams() {
  if (!state.user || state.user.role !== 'admin') return {};
  if (state.ledgerScope.scope === 'all') {
    return { scope: 'all' };
  }
  if (state.ledgerScope.scope === 'user' && state.ledgerScope.user_id) {
    return { scope: 'user', user_id: state.ledgerScope.user_id };
  }
  return {};
}

export function isViewingOtherLedger() {
  return Boolean(
    state.user &&
    state.user.role === 'admin' &&
    state.ledgerScope.scope !== 'mine'
  );
}

export function clearPrivateState() {
  state.user = null;
  state.ledgerScope = { scope: 'mine', user_id: null, label: '' };
  state.categories = [];
  state.beforeLeaveGuard = null;
  state.authEpoch += 1;

  // Clear any browser storage keys just in case
  try { sessionStorage.clear(); } catch { /* ignore */ }
  try { localStorage.clear(); } catch { /* ignore */ }

  // Tell Service Worker to purge any non-shell caches
  if (navigator.serviceWorker && navigator.serviceWorker.controller) {
    navigator.serviceWorker.controller.postMessage({ type: 'CLEAR_PRIVATE_STATE' });
  }
}
