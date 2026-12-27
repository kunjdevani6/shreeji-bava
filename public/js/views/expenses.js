// Expenses history screen — newest first, refreshes shared Shop records on every open

import { icons } from '../icons.js';
import {
  PAYMENT_METHODS,
  esc,
  formatINR,
  formatDate,
  sectionBadgeClass,
} from '../format.js';
import { apiRequest, buildQuery } from '../api.js';
import { state, getScopeParams, setLedgerScope } from '../state.js';
import { renderTopBar, renderLedgerBanner, renderLoading } from '../ui.js';

export function renderExpenses(container, { navigate, goBack }) {
  const filters = {
    section: 'All',
    start_date: '',
    end_date: '',
    category_name: '',
    spent_by_name: '',
    payment_method: 'All',
    q: '',
  };
  let filtersOpen = false;
  let categories = [];
  let members = [];
  let searchTimer = null;

  container.innerHTML = `
    <div class="screen">
      ${renderTopBar('Expenses', {
        rightHtml: `<button type="button" class="icon-btn" id="btn-refresh" aria-label="Refresh expenses">${icons.refresh(18)}</button>`,
      })}
      <div id="ledger-banner-slot"></div>

      <div class="pill-group-4" style="margin-bottom:10px;">
        ${['All', 'Home', 'Shop', 'Family'].map((sec) => `
          <button type="button" class="pill-btn sec-filter ${sec === 'All' ? 'active' : ''}" data-section="${sec}">
            ${sec === 'All' ? 'All' : sec}
          </button>
        `).join('')}
      </div>

      <div class="filter-toggle-row">
        <div class="search-wrap">
          <span class="search-icon">${icons.search(18)}</span>
          <input type="search" id="exp-search" class="input search-input" placeholder="Search description or category" />
        </div>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-toggle-filters" aria-expanded="false">
          ${icons.filter(16)} Filters
        </button>
      </div>

      <div id="filter-panel" class="filter-panel" style="display:none;">
        <div class="grid-2" style="margin-bottom:10px;">
          <div>
            <label class="label text-sm" for="f-start">From Date</label>
            <input type="date" id="f-start" class="input" style="min-height:42px;" />
          </div>
          <div>
            <label class="label text-sm" for="f-end">To Date</label>
            <input type="date" id="f-end" class="input" style="min-height:42px;" />
          </div>
        </div>
        <div class="grid-2" style="margin-bottom:10px;">
          <div>
            <label class="label text-sm" for="f-category">Category</label>
            <select id="f-category" class="select" style="min-height:42px;">
              <option value="">All Categories</option>
            </select>
          </div>
          <div>
            <label class="label text-sm" for="f-payment">Payment</label>
            <select id="f-payment" class="select" style="min-height:42px;">
              <option value="All">All Methods</option>
              ${PAYMENT_METHODS.map((pm) => `<option value="${pm}">${pm}</option>`).join('')}
            </select>
          </div>
        </div>
        <div style="margin-bottom:12px;">
          <label class="label text-sm" for="f-member">Spent By</label>
          <select id="f-member" class="select" style="min-height:42px;">
            <option value="">All People</option>
          </select>
        </div>
        <div class="btn-row">
          <button type="button" class="btn btn-ghost btn-sm" id="btn-clear-filters">Clear Filters</button>
          <button type="button" class="btn btn-primary btn-sm" id="btn-apply-filters">Apply</button>
        </div>
      </div>

      <div id="expenses-content">${renderLoading('Loading expenses…')}</div>
    </div>
  `;

  function updateBanner() {
    const slot = container.querySelector('#ledger-banner-slot');
    if (!slot) return;
    slot.innerHTML = renderLedgerBanner({ onReset: true });
    const resetBtn = slot.querySelector('#btn-reset-ledger');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        setLedgerScope({ scope: 'mine', user_id: null, label: state.user?.display_name || '' });
        updateBanner();
        loadCategories();
        loadExpenses();
      });
    }
  }

  function populateCategoryOptions() {
    const sel = container.querySelector('#f-category');
    if (!sel) return;
    const names = new Set();
    for (const c of categories) {
      if (filters.section === 'All' || c.section === filters.section) {
        names.add(c.name);
      }
    }
    const sorted = Array.from(names).sort((a, b) => a.localeCompare(b));
    sel.innerHTML = `<option value="">All Categories</option>` + sorted.map((name) => `
      <option value="${esc(name)}" ${filters.category_name === name ? 'selected' : ''}>${esc(name)}</option>
    `).join('');
  }

  function populateMemberOptions() {
    const sel = container.querySelector('#f-member');
    if (!sel) return;
    const names = new Set();
    if (state.user?.display_name) names.add(state.user.display_name);
    for (const m of members) names.add(m.name);
    const sorted = Array.from(names).sort((a, b) => a.localeCompare(b));
    sel.innerHTML = `<option value="">All People</option>` + sorted.map((name) => `
      <option value="${esc(name)}" ${filters.spent_by_name === name ? 'selected' : ''}>${esc(name)}</option>
    `).join('');
  }

  async function loadCategories() {
    try {
      const qs = buildQuery({ ...getScopeParams(), include_archived: 1 });
      const [catData, memData] = await Promise.all([
        apiRequest(`/api/categories${qs}`),
        apiRequest(`/api/members${qs}`),
      ]);
      categories = catData.categories || [];
      members = memData.members || [];
      populateCategoryOptions();
      populateMemberOptions();
    } catch {
      // ignore non-fatal dropdown failure
    }
  }

  async function loadExpenses() {
    const content = container.querySelector('#expenses-content');
    if (!content) return;
    content.innerHTML = renderLoading('Refreshing expenses…');

    try {
      const qs = buildQuery({
        ...getScopeParams(),
        section: filters.section,
        start_date: filters.start_date,
        end_date: filters.end_date,
        category_name: filters.category_name,
        spent_by_name: filters.spent_by_name,
        payment_method: filters.payment_method,
        q: filters.q,
        limit: 300,
      });
      const data = await apiRequest(`/api/expenses${qs}`);
      renderList(data);
    } catch (err) {
      content.innerHTML = `
        <div class="alert alert-error">${esc(err.message || 'Could not load expenses.')}</div>
        <button type="button" class="btn btn-secondary btn-block" id="btn-retry-list">${icons.refresh(18)} Retry</button>
      `;
      const retryBtn = content.querySelector('#btn-retry-list');
      if (retryBtn) retryBtn.addEventListener('click', loadExpenses);
    }
  }

  function renderList(data) {
    const content = container.querySelector('#expenses-content');
    if (!content) return;

    const rows = data.expenses || [];
    if (rows.length === 0) {
      content.innerHTML = `
        <div class="empty-state">
          <div style="color:var(--accent-dark);">${icons.receipt(36)}</div>
          <div class="empty-state-title">No expenses found</div>
          <p class="empty-state-sub">No matching records for the current filters.</p>
          <button type="button" class="btn btn-primary" id="btn-empty-add">
            ${icons.plusCircle(18)} Add Expense
          </button>
        </div>
      `;
      content.querySelector('#btn-empty-add').addEventListener('click', () => navigate('/add'));
      return;
    }

    const showOwnerOnPrivate = state.user?.role === 'admin' && state.ledgerScope.scope === 'all';

    content.innerHTML = `
      <div class="summary-strip">
        <span>${data.total_count} transaction${data.total_count === 1 ? '' : 's'}</span>
        <strong>${formatINR(data.total_paise)}</strong>
      </div>
      <div class="tx-list">
        ${rows.map((tx) => {
          const isEdited = tx.updated_at && tx.created_at && tx.updated_at !== tx.created_at;
          const shopAudit = tx.section === 'Shop'
            ? `<div class="tx-audit">Added by ${esc(tx.created_by_name)}${isEdited ? ` · Edited by ${esc(tx.updated_by_name)}` : ''}</div>`
            : (showOwnerOnPrivate && tx.owner_name
              ? `<div class="tx-audit">Account: ${esc(tx.owner_name)}</div>`
              : '');

          return `
            <button type="button" class="tx-item" data-id="${tx.id}">
              <div class="tx-top">
                <div class="tx-cat">${esc(tx.category_name)}${tx.category_archived ? ' <span class="badge badge-archived">archived</span>' : ''}</div>
                <div class="tx-amount">${formatINR(tx.amount_paise)}</div>
              </div>
              <div class="tx-meta">
                <span>${formatDate(tx.expense_date)}</span>
                <span class="${sectionBadgeClass(tx.section)}">${esc(tx.section)}</span>
                <span class="badge">${icons.user(12)} ${esc(tx.spent_by_name || tx.created_by_name)}</span>
                <span>${esc(tx.payment_method)}</span>
                ${tx.has_receipt ? `<span title="Receipt attached" style="display:inline-flex;align-items:center;gap:2px;">${icons.paperclip(13)} Receipt</span>` : ''}
              </div>
              ${tx.description ? `<div class="tx-desc">${esc(tx.description)}</div>` : ''}
              ${shopAudit}
            </button>
          `;
        }).join('')}
      </div>
      ${data.total_count > rows.length ? `<p class="text-sm muted" style="text-align:center;margin-top:12px;">Showing newest ${rows.length} of ${data.total_count} expenses. Use date filters to narrow results.</p>` : ''}
    `;

    content.querySelectorAll('.tx-item').forEach((btn) => {
      btn.addEventListener('click', () => navigate(`/expenses/${btn.dataset.id}`));
    });
  }

  // Bind controls
  container.querySelector('#btn-back').addEventListener('click', () => goBack());
  container.querySelector('#btn-refresh').addEventListener('click', () => loadExpenses());

  container.querySelectorAll('.sec-filter').forEach((btn) => {
    btn.addEventListener('click', () => {
      filters.section = btn.dataset.section;
      filters.category_name = '';
      container.querySelectorAll('.sec-filter').forEach((b) => {
        b.classList.toggle('active', b.dataset.section === filters.section);
      });
      populateCategoryOptions();
      loadExpenses();
    });
  });

  const filterPanel = container.querySelector('#filter-panel');
  const toggleFiltersBtn = container.querySelector('#btn-toggle-filters');
  toggleFiltersBtn.addEventListener('click', () => {
    filtersOpen = !filtersOpen;
    filterPanel.style.display = filtersOpen ? 'block' : 'none';
    toggleFiltersBtn.setAttribute('aria-expanded', String(filtersOpen));
  });

  container.querySelector('#exp-search').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      filters.q = e.target.value.trim();
      loadExpenses();
    }, 280);
  });

  container.querySelector('#btn-apply-filters').addEventListener('click', () => {
    filters.start_date = container.querySelector('#f-start').value;
    filters.end_date = container.querySelector('#f-end').value;
    filters.category_name = container.querySelector('#f-category').value;
    filters.spent_by_name = container.querySelector('#f-member').value;
    filters.payment_method = container.querySelector('#f-payment').value;
    if (filters.start_date && filters.end_date && filters.start_date > filters.end_date) {
      return;
    }
    filtersOpen = false;
    filterPanel.style.display = 'none';
    toggleFiltersBtn.setAttribute('aria-expanded', 'false');
    loadExpenses();
  });

  container.querySelector('#btn-clear-filters').addEventListener('click', () => {
    filters.start_date = '';
    filters.end_date = '';
    filters.category_name = '';
    filters.spent_by_name = '';
    filters.payment_method = 'All';
    filters.q = '';
    container.querySelector('#f-start').value = '';
    container.querySelector('#f-end').value = '';
    container.querySelector('#f-category').value = '';
    container.querySelector('#f-member').value = '';
    container.querySelector('#f-payment').value = 'All';
    container.querySelector('#exp-search').value = '';
    loadExpenses();
  });

  updateBanner();
  loadCategories();
  // Always refresh from backend on open so shared Shop records are up to date
  loadExpenses();
}
