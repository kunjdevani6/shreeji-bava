// Settings screen + sub-screens:
// My Account, Change Password, Manage Categories, Admin User Management (admin-only), Logout

import { icons } from '../icons.js';
import { SECTIONS, esc, formatINR, formatDateTime } from '../format.js';
import { apiRequest, buildQuery } from '../api.js';
import { state, setLedgerScope } from '../state.js';
import {
  renderTopBar,
  renderLoading,
  openConfirmModal,
  openFormModal,
  showToast,
} from '../ui.js';

export function renderSettingsMenu(container, { navigate, goBack, performLogout }) {
  const isAdmin = state.user?.role === 'admin';

  container.innerHTML = `
    <div class="screen">
      ${renderTopBar('Settings')}
      <div class="menu-list">
        <button type="button" class="menu-item" data-route="/settings/account">
          <span class="menu-item-icon">${icons.user(20)}</span>
          <div class="menu-item-body">
            <div class="menu-item-title">My Account</div>
            <div class="menu-item-sub">${esc(state.user?.display_name || '')} (@${esc(state.user?.username || '')})</div>
          </div>
          ${icons.chevronRight(18)}
        </button>

        <button type="button" class="menu-item" data-route="/settings/password">
          <span class="menu-item-icon">${icons.lock(20)}</span>
          <div class="menu-item-body">
            <div class="menu-item-title">Change Password</div>
            <div class="menu-item-sub">Update your login password</div>
          </div>
          ${icons.chevronRight(18)}
        </button>

        <button type="button" class="menu-item" data-route="/settings/members">
          <span class="menu-item-icon">${icons.users(20)}</span>
          <div class="menu-item-body">
            <div class="menu-item-title">Manage Names (Spent By)</div>
            <div class="menu-item-sub">Add family or staff names sharing this account</div>
          </div>
          ${icons.chevronRight(18)}
        </button>

        <button type="button" class="menu-item" data-route="/settings/categories">
          <span class="menu-item-icon">${icons.tag(20)}</span>
          <div class="menu-item-body">
            <div class="menu-item-title">Manage Categories</div>
            <div class="menu-item-sub">${isAdmin ? 'Home, Shop & Family categories' : 'Manage Home & Family categories'}</div>
          </div>
          ${icons.chevronRight(18)}
        </button>

        ${isAdmin ? `
          <button type="button" class="menu-item" data-route="/settings/admin">
            <span class="menu-item-icon">${icons.users(20)}</span>
            <div class="menu-item-body">
              <div class="menu-item-title">Admin User Management</div>
              <div class="menu-item-sub">Create accounts, reset passwords &amp; view all ledgers</div>
            </div>
            ${icons.chevronRight(18)}
          </button>
        ` : ''}

        <button type="button" class="menu-item" id="btn-install-settings" style="display:none;">
          <span class="menu-item-icon">${icons.download(20)}</span>
          <div class="menu-item-body">
            <div class="menu-item-title">Install App</div>
            <div class="menu-item-sub">Add Shreeji Bava to your phone home screen</div>
          </div>
          ${icons.chevronRight(18)}
        </button>

        <button type="button" class="menu-item menu-item-danger" id="btn-logout">
          <span class="menu-item-icon">${icons.logOut(20)}</span>
          <div class="menu-item-body">
            <div class="menu-item-title">Logout</div>
            <div class="menu-item-sub">Sign out and clear private data from this phone</div>
          </div>
        </button>
      </div>
    </div>
  `;

  container.querySelector('#btn-back').addEventListener('click', () => goBack());
  container.querySelectorAll('[data-route]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.route));
  });

  const installSettingsBtn = container.querySelector('#btn-install-settings');
  if (installSettingsBtn) {
    const syncInstall = () => {
      if (!document.body.contains(installSettingsBtn)) {
        window.removeEventListener('sb:install-available', syncInstall);
        return;
      }
      installSettingsBtn.style.display = state.installPrompt ? 'flex' : 'none';
    };
    syncInstall();
    window.addEventListener('sb:install-available', syncInstall);
    installSettingsBtn.addEventListener('click', async () => {
      const promptEvent = state.installPrompt;
      if (!promptEvent) return;
      promptEvent.prompt();
      try { await promptEvent.userChoice; } catch { /* ignore */ }
      state.installPrompt = null;
      syncInstall();
    });
  }

  container.querySelector('#btn-logout').addEventListener('click', async () => {
    const confirmed = await openConfirmModal({
      title: 'Logout of Shreeji Bava?',
      message: 'Your session will end and your private Home and Family data will be cleared from this device.',
      confirmText: 'Logout',
      cancelText: 'Cancel',
      confirmVariant: 'danger',
    });
    if (confirmed) {
      await performLogout();
    }
  });
}

export function renderAccountSettings(container, { goBack }) {
  const u = state.user;
  container.innerHTML = `
    <div class="screen">
      ${renderTopBar('My Account')}
      <section class="card">
        <h2 class="card-title">Expense Manager / Dashboard Name</h2>
        <form id="profile-name-form" style="display:flex;gap:8px;align-items:center;">
          <input
            id="profile-display-name"
            type="text"
            class="input"
            value="${esc(u.display_name)}"
            maxlength="60"
            style="min-height:44px;flex:1;"
            required
          />
          <button type="submit" class="btn btn-primary btn-sm" style="min-height:44px;" id="profile-save-btn">Save</button>
        </form>
        <p class="text-sm muted" style="margin:8px 0 0;">This name appears as the main title on your dashboard.</p>
      </section>
      <section class="card">
        <div class="detail-row">
          <span class="detail-key">Username</span>
          <span class="detail-val">${esc(u.username)}</span>
        </div>
        <div class="detail-row">
          <span class="detail-key">Role</span>
          <span class="detail-val">${u.role === 'admin' ? 'Admin' : 'Member'}</span>
        </div>
        <div class="detail-row">
          <span class="detail-key">Default Section</span>
          <span class="detail-val">${esc(u.last_section)}</span>
        </div>
        <div class="detail-row">
          <span class="detail-key">Account Created</span>
          <span class="detail-val">${formatDateTime(u.created_at)}</span>
        </div>
      </section>
      <div class="alert alert-info">
        Your Home and Family expenses are private to this account. Multiple people can share this ID using <strong>Manage Names (Spent By)</strong>. Shop expenses are shared across all authorized accounts.
      </div>
    </div>
  `;
  container.querySelector('#btn-back').addEventListener('click', () => goBack());
  container.querySelector('#profile-name-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = container.querySelector('#profile-display-name');
    const btn = container.querySelector('#profile-save-btn');
    const display_name = input.value.trim();
    if (!display_name) return;
    btn.disabled = true;
    try {
      const data = await apiRequest('/api/auth/profile', {
        method: 'PATCH',
        body: { display_name },
      });
      if (data?.user) {
        state.user.display_name = data.user.display_name;
        if (state.ledgerScope.scope === 'mine') {
          state.ledgerScope.label = data.user.display_name;
        }
      }
      showToast('Dashboard name updated.', 'success');
    } catch (err) {
      showToast(err.message || 'Could not update name.', 'error');
    } finally {
      btn.disabled = false;
    }
  });
}

export function renderChangePassword(container, { goBack }) {
  container.innerHTML = `
    <div class="screen">
      ${renderTopBar('Change Password')}
      <section class="card">
        <div id="cp-error" class="alert alert-error" style="display:none;"></div>
        <div id="cp-success" class="alert alert-success" style="display:none;"></div>

        <form id="cp-form" novalidate>
          <div class="field">
            <label class="label" for="cp-current">Current Password</label>
            <input id="cp-current" type="password" class="input" autocomplete="current-password" required />
          </div>
          <div class="field">
            <label class="label" for="cp-new">New Password <span class="label-hint">(Min 6 characters)</span></label>
            <input id="cp-new" type="password" class="input" autocomplete="new-password" required />
          </div>
          <div class="field">
            <label class="label" for="cp-confirm">Confirm New Password</label>
            <input id="cp-confirm" type="password" class="input" autocomplete="new-password" required />
          </div>
          <button type="submit" class="btn btn-primary btn-block" id="cp-submit">Update Password</button>
        </form>
      </section>
    </div>
  `;

  container.querySelector('#btn-back').addEventListener('click', () => goBack());

  const form = container.querySelector('#cp-form');
  const errBox = container.querySelector('#cp-error');
  const okBox = container.querySelector('#cp-success');
  const submitBtn = container.querySelector('#cp-submit');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errBox.style.display = 'none';
    okBox.style.display = 'none';

    const currentPassword = container.querySelector('#cp-current').value;
    const newPassword = container.querySelector('#cp-new').value;
    const confirmPassword = container.querySelector('#cp-confirm').value;

    if (!currentPassword || !newPassword) {
      errBox.textContent = 'Please fill in all fields.';
      errBox.style.display = 'flex';
      return;
    }
    if (newPassword.length < 6) {
      errBox.textContent = 'New password must be at least 6 characters long.';
      errBox.style.display = 'flex';
      return;
    }
    if (newPassword !== confirmPassword) {
      errBox.textContent = 'New password and confirmation do not match.';
      errBox.style.display = 'flex';
      return;
    }

    submitBtn.disabled = true;
    try {
      await apiRequest('/api/auth/change-password', {
        method: 'POST',
        body: {
          current_password: currentPassword,
          new_password: newPassword,
          confirm_password: confirmPassword,
        },
      });
      form.reset();
      okBox.textContent = 'Password updated successfully. Other active sessions were signed out.';
      okBox.style.display = 'flex';
      showToast('Password updated.', 'success');
    } catch (err) {
      errBox.textContent = err.message || 'Could not update password.';
      errBox.style.display = 'flex';
    } finally {
      submitBtn.disabled = false;
    }
  });
}

export function renderManageCategories(container, { goBack }) {
  let activeSection = 'Home';
  let categories = [];

  container.innerHTML = `
    <div class="screen">
      ${renderTopBar('Manage Categories')}
      <div class="pill-group" style="margin-bottom:14px;">
        ${SECTIONS.map((s) => `
          <button type="button" class="pill-btn cat-sec-btn ${s === activeSection ? 'active' : ''}" data-sec="${s}">${s}</button>
        `).join('')}
      </div>
      <div id="cat-manager-body">${renderLoading('Loading categories…')}</div>
    </div>
  `;

  container.querySelector('#btn-back').addEventListener('click', () => goBack());
  container.querySelectorAll('.cat-sec-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeSection = btn.dataset.sec;
      container.querySelectorAll('.cat-sec-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.sec === activeSection);
      });
      renderList();
    });
  });

  async function loadCategories() {
    try {
      const data = await apiRequest(`/api/categories${buildQuery({ include_archived: 1 })}`);
      categories = data.categories || [];
      renderList();
    } catch (err) {
      const body = container.querySelector('#cat-manager-body');
      body.innerHTML = `<div class="alert alert-error">${esc(err.message || 'Could not load categories.')}</div>`;
    }
  }

  function renderList() {
    const body = container.querySelector('#cat-manager-body');
    if (!body) return;

    const canEditShop = state.user?.role === 'admin';
    const canManageSection = activeSection !== 'Shop' || canEditShop;
    const rows = categories.filter((c) => c.section === activeSection);
    const activeRows = rows.filter((c) => !c.is_archived);
    const archivedRows = rows.filter((c) => c.is_archived);

    body.innerHTML = `
      ${!canManageSection ? `
        <div class="alert alert-info">Shared Shop categories can only be changed by the admin.</div>
      ` : `
        <section class="card">
          <form id="add-cat-form" style="display:flex;gap:8px;align-items:center;">
            <input
              type="text"
              id="new-cat-name"
              class="input"
              placeholder="New ${esc(activeSection)} category name"
              maxlength="60"
              style="min-height:44px;flex:1;"
              required
            />
            <button type="submit" class="btn btn-primary btn-sm" style="min-height:44px;">
              ${icons.plus(16)} Add
            </button>
          </form>
        </section>
      `}

      <section class="card">
        <h2 class="card-title">Active ${esc(activeSection)} Categories (${activeRows.length})</h2>
        ${activeRows.length === 0 ? '<p class="text-sm muted mb-0">No active categories.</p>' : activeRows.map((c) => `
          <div class="cat-manage-row">
            <div style="min-width:0;">
              <div style="font-weight:600;word-break:break-word;">${esc(c.name)}</div>
              <div class="text-sm muted">${c.expense_count} expense${c.expense_count === 1 ? '' : 's'}</div>
            </div>
            ${c.can_manage ? `
              <div class="cat-manage-actions">
                <button type="button" class="btn btn-sm btn-secondary" data-rename="${c.id}" data-name="${esc(c.name)}" aria-label="Rename ${esc(c.name)}">${icons.edit(15)}</button>
                <button type="button" class="btn btn-sm btn-taupe" data-archive="${c.id}" data-name="${esc(c.name)}" aria-label="Archive ${esc(c.name)}">${icons.archive(15)}</button>
              </div>
            ` : ''}
          </div>
        `).join('')}
      </section>

      ${archivedRows.length > 0 ? `
        <section class="card-sand">
          <h2 class="card-title">Archived (${archivedRows.length})</h2>
          <p class="text-sm muted" style="margin-top:-6px;margin-bottom:10px;">Past expenses under archived categories remain visible in Expenses and Reports.</p>
          ${archivedRows.map((c) => `
            <div class="cat-manage-row">
              <div style="min-width:0;">
                <div style="font-weight:600;color:var(--text-muted);">${esc(c.name)}</div>
                <div class="text-sm muted">${c.expense_count} past expense${c.expense_count === 1 ? '' : 's'}</div>
              </div>
              ${c.can_manage ? `
                <button type="button" class="btn btn-sm btn-secondary" data-unarchive="${c.id}">Restore</button>
              ` : ''}
            </div>
          `).join('')}
        </section>
      ` : ''}
    `;

    const addForm = body.querySelector('#add-cat-form');
    if (addForm) {
      addForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const input = body.querySelector('#new-cat-name');
        const name = input.value.trim();
        if (!name) return;
        try {
          await apiRequest('/api/categories', {
            method: 'POST',
            body: { section: activeSection, name },
          });
          input.value = '';
          showToast('Category added.', 'success');
          await loadCategories();
        } catch (err) {
          showToast(err.message || 'Could not add category.', 'error');
        }
      });
    }

    body.querySelectorAll('[data-rename]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.rename;
        const oldName = btn.dataset.name;
        openFormModal({
          title: 'Rename Category',
          contentHtml: `
            <form id="rename-cat-form">
              <div class="field">
                <label class="label" for="rename-input">Category Name</label>
                <input id="rename-input" type="text" class="input" value="${esc(oldName)}" maxlength="60" required />
              </div>
              <div class="btn-row">
                <button type="button" class="btn btn-secondary" id="rename-cancel">Cancel</button>
                <button type="submit" class="btn btn-primary">Save</button>
              </div>
            </form>
          `,
          onMount: (root, close) => {
            root.querySelector('#rename-cancel').addEventListener('click', close);
            root.querySelector('#rename-cat-form').addEventListener('submit', async (e) => {
              e.preventDefault();
              const name = root.querySelector('#rename-input').value.trim();
              if (!name) return;
              try {
                await apiRequest(`/api/categories/${id}`, {
                  method: 'PATCH',
                  body: { name },
                });
                close();
                showToast('Category renamed.', 'success');
                await loadCategories();
              } catch (err) {
                showToast(err.message || 'Rename failed.', 'error');
              }
            });
          },
        });
      });
    });

    body.querySelectorAll('[data-archive]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.archive;
        const name = btn.dataset.name;
        const ok = await openConfirmModal({
          title: 'Archive Category?',
          message: `"${name}" will be hidden from new expense entry, but all past expenses will remain in History and Reports.`,
          confirmText: 'Archive',
          cancelText: 'Cancel',
        });
        if (!ok) return;
        try {
          await apiRequest(`/api/categories/${id}/archive`, { method: 'POST' });
          showToast('Category archived.', 'success');
          await loadCategories();
        } catch (err) {
          showToast(err.message || 'Could not archive category.', 'error');
        }
      });
    });

    body.querySelectorAll('[data-unarchive]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiRequest(`/api/categories/${btn.dataset.unarchive}/unarchive`, { method: 'POST' });
          showToast('Category restored.', 'success');
          await loadCategories();
        } catch (err) {
          showToast(err.message || 'Could not restore category.', 'error');
        }
      });
    });
  }

  loadCategories();
}

export function renderManageMembers(container, { goBack }) {
  let members = [];

  container.innerHTML = `
    <div class="screen">
      ${renderTopBar('Manage Names')}
      <div class="alert alert-info">
        Add people who share this login ID (e.g., <strong>Kunj</strong>, <strong>Mom</strong>, <strong>Dad</strong>). Choose their name when adding an expense to track who spent how much in Reports &amp; PDF.
      </div>
      <div id="members-body">${renderLoading('Loading names…')}</div>
    </div>
  `;

  container.querySelector('#btn-back').addEventListener('click', () => goBack());

  async function loadMembers() {
    const body = container.querySelector('#members-body');
    try {
      const data = await apiRequest(`/api/members${buildQuery({ include_archived: 1 })}`);
      members = data.members || [];
      renderList();
    } catch (err) {
      body.innerHTML = `<div class="alert alert-error">${esc(err.message || 'Could not load names.')}</div>`;
    }
  }

  function renderList() {
    const body = container.querySelector('#members-body');
    if (!body) return;

    const activeRows = members.filter((m) => !m.is_archived);
    const archivedRows = members.filter((m) => m.is_archived);

    body.innerHTML = `
      <section class="card">
        <form id="add-member-form" style="display:flex;gap:8px;align-items:center;">
          <input
            type="text"
            id="new-member-name"
            class="input"
            placeholder="Add name (e.g. Mom, Dad, Kunj)"
            maxlength="50"
            style="min-height:44px;flex:1;"
            required
          />
          <button type="submit" class="btn btn-primary btn-sm" style="min-height:44px;">
            ${icons.plus(16)} Add
          </button>
        </form>
      </section>

      <section class="card">
        <h2 class="card-title">Active Names (${activeRows.length})</h2>
        ${activeRows.length === 0 ? `<p class="text-sm muted mb-0">No extra names added yet. Expenses currently default to <strong>${esc(state.user?.display_name || '')}</strong>.</p>` : activeRows.map((m) => `
          <div class="cat-manage-row">
            <div style="min-width:0;">
              <div style="font-weight:650;word-break:break-word;">${esc(m.name)}</div>
              <div class="text-sm muted">${m.expense_count} expense${m.expense_count === 1 ? '' : 's'} · ${formatINR(m.total_paise)}</div>
            </div>
            <div class="cat-manage-actions">
              <button type="button" class="btn btn-sm btn-secondary" data-rename-mem="${m.id}" data-name="${esc(m.name)}" aria-label="Rename ${esc(m.name)}">${icons.edit(15)}</button>
              <button type="button" class="btn btn-sm btn-taupe" data-archive-mem="${m.id}" data-name="${esc(m.name)}" aria-label="Archive ${esc(m.name)}">${icons.archive(15)}</button>
            </div>
          </div>
        `).join('')}
      </section>

      ${archivedRows.length > 0 ? `
        <section class="card-sand">
          <h2 class="card-title">Archived Names (${archivedRows.length})</h2>
          <p class="text-sm muted" style="margin-top:-6px;margin-bottom:10px;">Past expenses under archived names remain visible in History and Reports.</p>
          ${archivedRows.map((m) => `
            <div class="cat-manage-row">
              <div style="min-width:0;">
                <div style="font-weight:600;color:var(--text-muted);">${esc(m.name)}</div>
                <div class="text-sm muted">${m.expense_count} past expense${m.expense_count === 1 ? '' : 's'} · ${formatINR(m.total_paise)}</div>
              </div>
              <button type="button" class="btn btn-sm btn-secondary" data-unarchive-mem="${m.id}">Restore</button>
            </div>
          `).join('')}
        </section>
      ` : ''}
    `;

    body.querySelector('#add-member-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = body.querySelector('#new-member-name');
      const name = input.value.trim();
      if (!name) return;
      try {
        await apiRequest('/api/members', { method: 'POST', body: { name } });
        input.value = '';
        showToast(`Added "${name}".`, 'success');
        await loadMembers();
      } catch (err) {
        showToast(err.message || 'Could not add name.', 'error');
      }
    });

    body.querySelectorAll('[data-rename-mem]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.renameMem;
        const oldName = btn.dataset.name;
        openFormModal({
          title: 'Rename Person',
          contentHtml: `
            <form id="rename-mem-form">
              <div class="field">
                <label class="label" for="rm-input">Name</label>
                <input id="rm-input" type="text" class="input" value="${esc(oldName)}" maxlength="50" required />
              </div>
              <div class="btn-row">
                <button type="button" class="btn btn-secondary" id="rm-cancel">Cancel</button>
                <button type="submit" class="btn btn-primary">Save</button>
              </div>
            </form>
          `,
          onMount: (root, close) => {
            root.querySelector('#rm-cancel').addEventListener('click', close);
            root.querySelector('#rename-mem-form').addEventListener('submit', async (e) => {
              e.preventDefault();
              const name = root.querySelector('#rm-input').value.trim();
              if (!name) return;
              try {
                await apiRequest(`/api/members/${id}`, { method: 'PATCH', body: { name } });
                close();
                showToast('Name updated.', 'success');
                await loadMembers();
              } catch (err) {
                showToast(err.message || 'Rename failed.', 'error');
              }
            });
          },
        });
      });
    });

    body.querySelectorAll('[data-archive-mem]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.archiveMem;
        const name = btn.dataset.name;
        const ok = await openConfirmModal({
          title: 'Archive Name?',
          message: `"${name}" will be hidden from new expense entry, but all past expenses will remain visible in History and Reports.`,
          confirmText: 'Archive',
          cancelText: 'Cancel',
        });
        if (!ok) return;
        try {
          await apiRequest(`/api/members/${id}/archive`, { method: 'POST' });
          showToast('Name archived.', 'success');
          await loadMembers();
        } catch (err) {
          showToast(err.message || 'Could not archive name.', 'error');
        }
      });
    });

    body.querySelectorAll('[data-unarchive-mem]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiRequest(`/api/members/${btn.dataset.unarchiveMem}/unarchive`, { method: 'POST' });
          showToast('Name restored.', 'success');
          await loadMembers();
        } catch (err) {
          showToast(err.message || 'Could not restore name.', 'error');
        }
      });
    });
  }

  loadMembers();
}

export function renderAdminUsers(container, { navigate, goBack }) {
  if (state.user?.role !== 'admin') {
    container.innerHTML = `
      <div class="screen">
        ${renderTopBar('Access Denied')}
        <div class="alert alert-error">Only admins can access User Management.</div>
      </div>
    `;
    container.querySelector('#btn-back').addEventListener('click', () => goBack());
    return;
  }

  container.innerHTML = `
    <div class="screen">
      ${renderTopBar('Admin Users')}
      <div id="admin-body">${renderLoading('Loading accounts…')}</div>
    </div>
  `;
  container.querySelector('#btn-back').addEventListener('click', () => goBack());

  async function loadUsers() {
    const body = container.querySelector('#admin-body');
    try {
      const [usersData, summaryData] = await Promise.all([
        apiRequest('/api/admin/users'),
        apiRequest('/api/admin/ledgers/summary'),
      ]);
      renderBody(usersData, summaryData);
    } catch (err) {
      body.innerHTML = `<div class="alert alert-error">${esc(err.message || 'Could not load accounts.')}</div>`;
    }
  }

  function renderBody(usersData, summaryData) {
    const body = container.querySelector('#admin-body');
    const users = usersData.users || [];
    const shop = usersData.shop || { count: 0, total_paise: 0 };

    body.innerHTML = `
      <section class="card">
        <h2 class="card-title">View Ledgers</h2>
        <p class="text-sm muted" style="margin-top:-6px;margin-bottom:10px;">
          Current ledger: <strong>${esc(state.ledgerScope.label || state.user.display_name)}</strong>.
          The dashboard stays unchanged; Expenses and Reports will show a banner when viewing another ledger.
        </p>
        <div class="btn-row" style="margin-bottom:8px;">
          <button type="button" class="btn btn-secondary btn-sm" id="scope-mine">My Ledger</button>
          <button type="button" class="btn btn-primary btn-sm" id="scope-all">All Users (Combined)</button>
        </div>
        <div class="text-sm muted">
          Shared Shop total (all time): <strong>${formatINR(shop.total_paise)}</strong> (${shop.count} items) ·
          This month: <strong>${formatINR(summaryData.shop_month.total_paise)}</strong>
        </div>
      </section>

      <div style="margin-bottom:14px;">
        <button type="button" class="btn btn-primary btn-block" id="btn-create-user">
          ${icons.plus(18)} Create New Account
        </button>
      </div>

      <section class="card">
        <h2 class="card-title">Accounts (${users.length})</h2>
        ${users.map((u) => `
          <div class="user-card">
            <div class="user-card-header">
              <div>
                <strong style="font-size:1.05rem;">${esc(u.display_name)}</strong>
                <div class="text-sm muted">@${esc(u.username)}</div>
              </div>
              <div style="display:flex;gap:5px;flex-wrap:wrap;justify-content:flex-end;">
                ${u.role === 'admin' ? '<span class="badge badge-admin">Admin</span>' : '<span class="badge">Member</span>'}
                ${!u.is_active ? '<span class="badge badge-disabled">Disabled</span>' : '<span class="badge badge-active">Active</span>'}
              </div>
            </div>
            <div class="user-detail-grid">
              <div>
                <span class="user-detail-label">Home Expenses</span>
                <span class="user-detail-val">${formatINR(u.home_total_paise)} (${u.home_count})</span>
              </div>
              <div>
                <span class="user-detail-label">Family Expenses</span>
                <span class="user-detail-val">${formatINR(u.family_total_paise)} (${u.family_count})</span>
              </div>
              <div>
                <span class="user-detail-label">Shop Entries Added</span>
                <span class="user-detail-val">${formatINR(u.shop_created_total_paise || 0)} (${u.shop_created_count || 0})</span>
              </div>
              <div>
                <span class="user-detail-label">Default Section</span>
                <span class="user-detail-val">${esc(u.last_section)}</span>
              </div>
              <div>
                <span class="user-detail-label">Joined</span>
                <span class="user-detail-val">${formatDateTime(u.created_at)}</span>
              </div>
              <div>
                <span class="user-detail-label">Last Active (${u.active_sessions || 0} device${u.active_sessions === 1 ? '' : 's'})</span>
                <span class="user-detail-val">${u.last_seen_at ? formatDateTime(u.last_seen_at) : 'Never'}</span>
              </div>
            </div>
            <div class="user-actions">
              <button type="button" class="btn btn-sm btn-primary" data-edit-user="${u.id}">
                ${icons.edit(14)} Edit Details
              </button>
              <button type="button" class="btn btn-sm btn-secondary" data-view-user="${u.id}" data-name="${esc(u.display_name)}">
                View Ledger
              </button>
              <button type="button" class="btn btn-sm btn-taupe" data-reset-pw="${u.id}" data-name="${esc(u.display_name)}">
                Reset Password
              </button>
              ${u.id !== state.user.id ? `
                <button type="button" class="btn btn-sm ${u.is_active ? 'btn-danger' : 'btn-secondary'}" data-toggle-active="${u.id}" data-active="${u.is_active ? '1' : '0'}" data-name="${esc(u.display_name)}">
                  ${u.is_active ? 'Disable' : 'Enable'}
                </button>
              ` : ''}
            </div>
          </div>
        `).join('')}
      </section>
    `;

    body.querySelector('#scope-mine').addEventListener('click', () => {
      setLedgerScope({ scope: 'mine', user_id: null, label: state.user.display_name });
      showToast('Switched to your own ledger.', 'success');
      navigate('/expenses');
    });

    body.querySelector('#scope-all').addEventListener('click', () => {
      setLedgerScope({ scope: 'all', user_id: null, label: 'All Users (Combined)' });
      showToast('Viewing all users combined (Shop counted once).', 'info');
      navigate('/reports');
    });

    body.querySelectorAll('[data-edit-user]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const uid = Number(btn.dataset.editUser);
        const target = users.find((x) => x.id === uid);
        if (!target) return;
        const isSelf = target.id === state.user.id;

        openFormModal({
          title: `Edit User — ${target.display_name}`,
          contentHtml: `
            <form id="edit-user-form">
              <div class="field">
                <label class="label" for="eu-name">Display Name</label>
                <input id="eu-name" type="text" class="input" value="${esc(target.display_name)}" maxlength="60" required />
              </div>
              <div class="field">
                <label class="label" for="eu-username">Username</label>
                <input id="eu-username" type="text" class="input" value="${esc(target.username)}" maxlength="32" autocapitalize="none" required />
              </div>
              <div class="field">
                <label class="label" for="eu-section">Default Section</label>
                <select id="eu-section" class="select">
                  ${SECTIONS.map((s) => `<option value="${s}" ${target.last_section === s ? 'selected' : ''}>${s}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label class="label" for="eu-role">Role</label>
                <select id="eu-role" class="select" ${isSelf ? 'disabled' : ''}>
                  <option value="user" ${target.role === 'user' ? 'selected' : ''}>Member (Private Home/Family + Shared Shop)</option>
                  <option value="admin" ${target.role === 'admin' ? 'selected' : ''}>Admin (Full access + Manage accounts)</option>
                </select>
                ${isSelf ? '<div class="text-sm muted" style="margin-top:4px;">You cannot change your own admin role.</div>' : ''}
              </div>
              <div class="field">
                <label class="label" for="eu-status">Account Status</label>
                <select id="eu-status" class="select" ${isSelf ? 'disabled' : ''}>
                  <option value="1" ${target.is_active ? 'selected' : ''}>Active</option>
                  <option value="0" ${!target.is_active ? 'selected' : ''}>Disabled</option>
                </select>
              </div>
              <div class="btn-row">
                <button type="button" class="btn btn-secondary" id="eu-cancel">Cancel</button>
                <button type="submit" class="btn btn-primary">Save Changes</button>
              </div>
            </form>
          `,
          onMount: (root, close) => {
            root.querySelector('#eu-cancel').addEventListener('click', close);
            root.querySelector('#edit-user-form').addEventListener('submit', async (e) => {
              e.preventDefault();
              const payload = {
                display_name: root.querySelector('#eu-name').value.trim(),
                username: root.querySelector('#eu-username').value.trim().toLowerCase(),
                last_section: root.querySelector('#eu-section').value,
              };
              if (!isSelf) {
                payload.role = root.querySelector('#eu-role').value;
                payload.is_active = root.querySelector('#eu-status').value === '1';
              }
              try {
                const updatedRes = await apiRequest(`/api/admin/users/${uid}`, {
                  method: 'PATCH',
                  body: payload,
                });
                if (isSelf && updatedRes?.user) {
                  state.user.display_name = updatedRes.user.display_name;
                  state.user.username = updatedRes.user.username;
                  state.user.last_section = updatedRes.user.last_section;
                }
                close();
                showToast('User details updated.', 'success');
                await loadUsers();
              } catch (err) {
                showToast(err.message || 'Could not update user details.', 'error');
              }
            });
          },
        });
      });
    });

    body.querySelectorAll('[data-view-user]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const uid = Number(btn.dataset.viewUser);
        const name = btn.dataset.name;
        if (uid === state.user.id) {
          setLedgerScope({ scope: 'mine', user_id: null, label: state.user.display_name });
        } else {
          setLedgerScope({ scope: 'user', user_id: uid, label: `${name}'s Ledger` });
        }
        showToast(`Viewing ${name}'s ledger.`, 'info');
        navigate('/expenses');
      });
    });

    body.querySelector('#btn-create-user').addEventListener('click', () => {
      openFormModal({
        title: 'Create Account',
        contentHtml: `
          <form id="new-user-form">
            <div class="field">
              <label class="label" for="nu-username">Username</label>
              <input id="nu-username" type="text" class="input" placeholder="e.g. ravi" autocapitalize="none" required />
            </div>
            <div class="field">
              <label class="label" for="nu-name">Display Name</label>
              <input id="nu-name" type="text" class="input" placeholder="e.g. Ravi Patel" required />
            </div>
            <div class="field">
              <label class="label" for="nu-password">Temporary Password <span class="label-hint">(Min 6 chars)</span></label>
              <input id="nu-password" type="text" class="input" placeholder="Set initial password" required />
            </div>
            <div class="field">
              <label class="label" for="nu-role">Role</label>
              <select id="nu-role" class="select">
                <option value="user">Member (Private Home/Family + Shared Shop)</option>
                <option value="admin">Admin (Full access + Manage accounts)</option>
              </select>
            </div>
            <div class="btn-row">
              <button type="button" class="btn btn-secondary" id="nu-cancel">Cancel</button>
              <button type="submit" class="btn btn-primary">Create</button>
            </div>
          </form>
        `,
        onMount: (root, close) => {
          root.querySelector('#nu-cancel').addEventListener('click', close);
          root.querySelector('#new-user-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            const username = root.querySelector('#nu-username').value.trim().toLowerCase();
            const display_name = root.querySelector('#nu-name').value.trim();
            const password = root.querySelector('#nu-password').value;
            const role = root.querySelector('#nu-role').value;
            try {
              await apiRequest('/api/admin/users', {
                method: 'POST',
                body: { username, display_name, password, role },
              });
              close();
              showToast(`Account "${username}" created.`, 'success');
              await loadUsers();
            } catch (err) {
              showToast(err.message || 'Could not create account.', 'error');
            }
          });
        },
      });
    });

    body.querySelectorAll('[data-reset-pw]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const uid = btn.dataset.resetPw;
        const name = btn.dataset.name;
        openFormModal({
          title: `Reset Password — ${name}`,
          contentHtml: `
            <form id="rp-form">
              <div class="field">
                <label class="label" for="rp-pw">New Password <span class="label-hint">(Min 6 chars)</span></label>
                <input id="rp-pw" type="text" class="input" placeholder="Enter new password" required />
              </div>
              <p class="text-sm muted">This user will be logged out of all devices and must sign in with the new password.</p>
              <div class="btn-row">
                <button type="button" class="btn btn-secondary" id="rp-cancel">Cancel</button>
                <button type="submit" class="btn btn-primary">Reset Password</button>
              </div>
            </form>
          `,
          onMount: (root, close) => {
            root.querySelector('#rp-cancel').addEventListener('click', close);
            root.querySelector('#rp-form').addEventListener('submit', async (e) => {
              e.preventDefault();
              const new_password = root.querySelector('#rp-pw').value;
              try {
                await apiRequest(`/api/admin/users/${uid}/reset-password`, {
                  method: 'POST',
                  body: { new_password },
                });
                close();
                showToast('Password reset successfully.', 'success');
              } catch (err) {
                showToast(err.message || 'Could not reset password.', 'error');
              }
            });
          },
        });
      });
    });

    body.querySelectorAll('[data-toggle-active]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const uid = btn.dataset.toggleActive;
        const currentlyActive = btn.dataset.active === '1';
        const name = btn.dataset.name;
        const ok = await openConfirmModal({
          title: currentlyActive ? `Disable ${name}?` : `Enable ${name}?`,
          message: currentlyActive
            ? `${name} will be immediately logged out and unable to log in until re-enabled. Past expenses are preserved.`
            : `${name} will be able to log in again.`,
          confirmText: currentlyActive ? 'Disable' : 'Enable',
          cancelText: 'Cancel',
          confirmVariant: currentlyActive ? 'danger' : 'primary',
        });
        if (!ok) return;
        try {
          await apiRequest(`/api/admin/users/${uid}`, {
            method: 'PATCH',
            body: { is_active: !currentlyActive },
          });
          showToast(currentlyActive ? 'Account disabled.' : 'Account enabled.', 'success');
          await loadUsers();
        } catch (err) {
          showToast(err.message || 'Action failed.', 'error');
        }
      });
    });
  }

  loadUsers();
}
