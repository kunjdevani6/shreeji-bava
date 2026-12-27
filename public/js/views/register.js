// Registration screen: user enters their name (for expenses) and creates login credentials

import { icons } from '../icons.js';
import { apiRequest } from '../api.js';
import { setAuthenticatedUser } from '../state.js';
import { renderTopBar } from '../ui.js';

export function renderRegister(container, { navigate }) {
  container.innerHTML = `
    <div class="screen" style="max-width:440px;">
      ${renderTopBar('Create Account')}

      <div class="login-brand" style="margin:6px 0 18px;">
        <h2 class="login-title" style="font-size:1.7rem;">Shreeji Bava</h2>
        <p class="login-subtitle">Enter your name for your expenses and create your login.</p>
      </div>

      <section class="login-card" aria-label="Register account">
        <div id="reg-error" class="alert alert-error" role="alert" style="display:none;"></div>

        <form id="reg-form" novalidate autocomplete="on">
          <div class="field">
            <label class="label" for="reg-name">Expense Manager Name <span class="label-hint">(Shown on your dashboard)</span></label>
            <input
              id="reg-name"
              name="display_name"
              type="text"
              class="input"
              placeholder="e.g. Kunj Devani or Home"
              maxlength="60"
              autocomplete="name"
              required
            />
          </div>

          <div class="field">
            <label class="label" for="reg-username">Username <span class="label-hint">(For login)</span></label>
            <input
              id="reg-username"
              name="username"
              type="text"
              class="input"
              placeholder="e.g. kunj"
              maxlength="32"
              autocomplete="username"
              autocapitalize="none"
              autocorrect="off"
              spellcheck="false"
              required
            />
          </div>

          <div class="field">
            <label class="label" for="reg-password">Password <span class="label-hint">(Min 6 characters)</span></label>
            <div class="password-wrap">
              <input
                id="reg-password"
                name="password"
                type="password"
                class="input"
                placeholder="Create a password"
                autocomplete="new-password"
                required
              />
              <button
                type="button"
                id="reg-toggle-pw"
                class="password-toggle"
                aria-label="Show password"
                aria-pressed="false"
              >
                ${icons.eye(20)}
              </button>
            </div>
          </div>

          <div class="field">
            <label class="label" for="reg-confirm">Confirm Password</label>
            <input
              id="reg-confirm"
              name="confirm_password"
              type="password"
              class="input"
              placeholder="Re-enter your password"
              autocomplete="new-password"
              required
            />
          </div>

          <div style="margin-top:22px;">
            <button type="submit" class="btn btn-primary btn-block" id="reg-submit">
              Create Account
            </button>
          </div>
        </form>

        <div class="auth-switch">
          Already have an account?
          <button type="button" class="link-btn" id="goto-login">Login</button>
        </div>
      </section>
    </div>
  `;

  const backBtn = container.querySelector('#btn-back');
  backBtn.addEventListener('click', () => navigate('/login', { replace: true }));
  container.querySelector('#goto-login').addEventListener('click', () => navigate('/login', { replace: true }));

  const form = container.querySelector('#reg-form');
  const nameInput = container.querySelector('#reg-name');
  const usernameInput = container.querySelector('#reg-username');
  const passwordInput = container.querySelector('#reg-password');
  const confirmInput = container.querySelector('#reg-confirm');
  const toggleBtn = container.querySelector('#reg-toggle-pw');
  const errorBox = container.querySelector('#reg-error');
  const submitBtn = container.querySelector('#reg-submit');

  let showing = false;
  toggleBtn.addEventListener('click', () => {
    showing = !showing;
    passwordInput.type = showing ? 'text' : 'password';
    confirmInput.type = showing ? 'text' : 'password';
    toggleBtn.innerHTML = showing ? icons.eyeOff(20) : icons.eye(20);
    toggleBtn.setAttribute('aria-label', showing ? 'Hide password' : 'Show password');
    toggleBtn.setAttribute('aria-pressed', String(showing));
  });

  function showErr(msg) {
    errorBox.textContent = msg;
    errorBox.style.display = 'flex';
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorBox.style.display = 'none';

    const display_name = nameInput.value.trim();
    const username = usernameInput.value.trim().toLowerCase();
    const password = passwordInput.value;
    const confirm_password = confirmInput.value;

    if (!display_name) return showErr('Please enter your name for your expenses.');
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
      return showErr('Username must be 3–32 characters (letters, numbers, dot, underscore, or hyphen).');
    }
    if (password.length < 6) return showErr('Password must be at least 6 characters long.');
    if (password !== confirm_password) return showErr('Password and confirmation do not match.');

    submitBtn.disabled = true;
    submitBtn.innerHTML = `<span class="spinner spinner-sm" aria-hidden="true"></span> Creating account…`;

    try {
      const data = await apiRequest('/api/auth/register', {
        method: 'POST',
        body: { display_name, username, password, confirm_password },
        skipAuthRedirect: true,
      });
      passwordInput.value = '';
      confirmInput.value = '';
      setAuthenticatedUser(data.user);
      navigate('/dashboard', { replace: true });
    } catch (err) {
      showErr(err.message || 'Could not create account. Please try again.');
      submitBtn.disabled = false;
      submitBtn.textContent = 'Create Account';
    }
  });
}
