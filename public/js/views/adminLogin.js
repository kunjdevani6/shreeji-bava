// Dedicated Admin Login screen — strictly enforced on backend (POST /api/auth/admin-login)

import { icons } from '../icons.js';
import { apiRequest } from '../api.js';
import { setAuthenticatedUser } from '../state.js';
import { renderTopBar } from '../ui.js';

export function renderAdminLogin(container, { navigate }) {
  container.innerHTML = `
    <div class="screen" style="max-width:440px;">
      ${renderTopBar('Admin Login')}

      <div class="login-brand" style="margin:6px 0 18px;">
        <div class="brand-mark" style="background:linear-gradient(145deg, var(--plum) 0%, var(--indigo) 100%);" aria-hidden="true">
          ${icons.lock(26)}
        </div>
        <h2 class="login-title" style="font-size:1.75rem;">Admin Access</h2>
        <p class="login-subtitle">Authorized admin credentials required.</p>
      </div>

      <section class="login-card" aria-label="Admin sign in" style="border-color:var(--plum-border);">
        <div id="admin-login-error" class="alert alert-error" role="alert" style="display:none;"></div>

        <form id="admin-login-form" novalidate autocomplete="on">
          <div class="field">
            <label class="label" for="admin-username">Admin Username</label>
            <input
              id="admin-username"
              name="username"
              type="text"
              class="input"
              placeholder="Enter admin username"
              autocomplete="username"
              autocapitalize="none"
              autocorrect="off"
              spellcheck="false"
              required
            />
          </div>

          <div class="field">
            <label class="label" for="admin-password">Admin Password</label>
            <div class="password-wrap">
              <input
                id="admin-password"
                name="password"
                type="password"
                class="input"
                placeholder="Enter admin password"
                autocomplete="current-password"
                required
              />
              <button
                type="button"
                id="admin-toggle-pw"
                class="password-toggle"
                aria-label="Show password"
                aria-pressed="false"
              >
                ${icons.eye(20)}
              </button>
            </div>
          </div>

          <div style="margin-top:22px;">
            <button
              type="submit"
              class="btn btn-block"
              id="admin-login-submit"
              style="background:var(--plum);border-color:var(--plum-dark);color:var(--on-color);"
            >
              ${icons.lock(18)} Login as Admin
            </button>
          </div>
        </form>

        <div class="auth-switch">
          Not the admin?
          <button type="button" class="link-btn" id="admin-back-user-login">Member Login</button>
        </div>
      </section>
    </div>
  `;

  container.querySelector('#btn-back').addEventListener('click', () => navigate('/login', { replace: true }));
  container.querySelector('#admin-back-user-login').addEventListener('click', () => navigate('/login', { replace: true }));

  const form = container.querySelector('#admin-login-form');
  const usernameInput = container.querySelector('#admin-username');
  const passwordInput = container.querySelector('#admin-password');
  const toggleBtn = container.querySelector('#admin-toggle-pw');
  const errorBox = container.querySelector('#admin-login-error');
  const submitBtn = container.querySelector('#admin-login-submit');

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
    errorBox.style.display = 'none';

    const username = usernameInput.value.trim();
    const password = passwordInput.value;
    if (!username || !password) {
      errorBox.textContent = 'Please enter admin username and password.';
      errorBox.style.display = 'flex';
      return;
    }

    submitBtn.disabled = true;
    submitBtn.innerHTML = `<span class="spinner spinner-sm" aria-hidden="true"></span> Verifying…`;

    try {
      const data = await apiRequest('/api/auth/admin-login', {
        method: 'POST',
        body: { username, password },
        skipAuthRedirect: true,
      });
      passwordInput.value = '';
      setAuthenticatedUser(data.user);
      navigate('/settings/admin', { replace: true });
    } catch (err) {
      errorBox.textContent = err.message || 'Admin login failed.';
      errorBox.style.display = 'flex';
      submitBtn.disabled = false;
      submitBtn.innerHTML = `${icons.lock(18)} Login as Admin`;
    }
  });
}
