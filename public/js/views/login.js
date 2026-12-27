// Login screen: App name, username, password, show/hide toggle, Login button

import { icons } from '../icons.js';
import { esc } from '../format.js';
import { apiRequest } from '../api.js';
import { state, setAuthenticatedUser } from '../state.js';

export function renderLogin(container, { navigate, notice = '' }) {
  container.innerHTML = `
    <main class="login-screen">
      <div class="login-brand">
        <div class="brand-mark" aria-hidden="true">₹</div>
        <h1 class="login-title">Shreeji Bava</h1>
        <p class="login-subtitle">Home, Shop &amp; Family Expense Manager</p>
      </div>

      <section class="login-card" aria-label="Sign in">
        ${notice ? `<div class="alert alert-info" role="status">${esc(notice)}</div>` : ''}
        <div id="login-error" class="alert alert-error" role="alert" style="display:none;"></div>

        <form id="login-form" novalidate autocomplete="on">
          <div class="field">
            <label class="label" for="login-username">Username</label>
            <input
              id="login-username"
              name="username"
              type="text"
              class="input"
              placeholder="Enter username"
              autocomplete="username"
              autocapitalize="none"
              autocorrect="off"
              spellcheck="false"
              required
            />
          </div>

          <div class="field">
            <label class="label" for="login-password">Password</label>
            <div class="password-wrap">
              <input
                id="login-password"
                name="password"
                type="password"
                class="input"
                placeholder="Enter password"
                autocomplete="current-password"
                required
              />
              <button
                type="button"
                id="toggle-password"
                class="password-toggle"
                aria-label="Show password"
                aria-pressed="false"
              >
                ${icons.eye(20)}
              </button>
            </div>
          </div>

          <div style="margin-top:22px;">
            <button type="submit" class="btn btn-primary btn-block" id="login-submit">
              Login
            </button>
          </div>
        </form>

        <div class="auth-switch">
          New here?
          <button type="button" class="link-btn" id="goto-register">Create an account</button>
        </div>
      </section>

      <div id="login-install-wrap" style="display:none;">
        <button type="button" class="btn btn-secondary btn-block" id="btn-install-login">
          ${icons.download(18)} Install Shreeji Bava App
        </button>
      </div>

      <button
        type="button"
        class="btn btn-block"
        id="goto-admin-login"
        style="background:var(--plum-soft);border-color:var(--plum-border);color:var(--plum-dark);"
      >
        ${icons.lock(17)} Admin Login
      </button>
    </main>
  `;

  const installWrap = container.querySelector('#login-install-wrap');
  const installBtn = container.querySelector('#btn-install-login');
  function syncInstallBtn() {
    if (!installWrap) return;
    installWrap.style.display = state.installPrompt ? 'block' : 'none';
  }
  syncInstallBtn();
  const onInstallAvail = () => {
    if (!document.body.contains(installWrap)) {
      window.removeEventListener('sb:install-available', onInstallAvail);
      return;
    }
    syncInstallBtn();
  };
  window.addEventListener('sb:install-available', onInstallAvail);
  installBtn.addEventListener('click', async () => {
    const promptEvent = state.installPrompt;
    if (!promptEvent) return;
    promptEvent.prompt();
    try { await promptEvent.userChoice; } catch { /* ignore */ }
    state.installPrompt = null;
    syncInstallBtn();
  });

  container.querySelector('#goto-register').addEventListener('click', () => {
    window.removeEventListener('sb:install-available', onInstallAvail);
    navigate('/register');
  });

  container.querySelector('#goto-admin-login').addEventListener('click', () => {
    window.removeEventListener('sb:install-available', onInstallAvail);
    navigate('/admin-login');
  });

  const form = container.querySelector('#login-form');
  const usernameInput = container.querySelector('#login-username');
  const passwordInput = container.querySelector('#login-password');
  const toggleBtn = container.querySelector('#toggle-password');
  const errorBox = container.querySelector('#login-error');
  const submitBtn = container.querySelector('#login-submit');

  let showing = false;
  toggleBtn.addEventListener('click', () => {
    showing = !showing;
    passwordInput.type = showing ? 'text' : 'password';
    toggleBtn.innerHTML = showing ? icons.eyeOff(20) : icons.eye(20);
    toggleBtn.setAttribute('aria-label', showing ? 'Hide password' : 'Show password');
    toggleBtn.setAttribute('aria-pressed', String(showing));
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = usernameInput.value.trim();
    const password = passwordInput.value;

    errorBox.style.display = 'none';
    if (!username || !password) {
      errorBox.textContent = 'Please enter both username and password.';
      errorBox.style.display = 'flex';
      return;
    }

    submitBtn.disabled = true;
    submitBtn.innerHTML = `<span class="spinner spinner-sm" aria-hidden="true"></span> Logging in…`;

    try {
      const data = await apiRequest('/api/auth/login', {
        method: 'POST',
        body: { username, password },
        skipAuthRedirect: true,
      });
      passwordInput.value = '';
      setAuthenticatedUser(data.user);
      // Replace history entry so Back button cannot return to login screen with cached data
      navigate('/dashboard', { replace: true });
    } catch (err) {
      errorBox.textContent = err.message || 'Login failed. Please try again.';
      errorBox.style.display = 'flex';
      submitBtn.disabled = false;
      submitBtn.textContent = 'Login';
    }
  });
}
