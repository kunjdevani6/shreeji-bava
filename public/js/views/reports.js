// Reports & PDF Download screen
// Weekly (Mon-Sun), Monthly, Yearly, Custom + Filters + Month-over-Month + Charts + PDF

import { icons } from '../icons.js';
import {
  PAYMENT_METHODS,
  esc,
  formatINR,
  formatDate,
  getTodayISO,
  addDaysISO,
  sectionBadgeClass,
} from '../format.js';
import { apiRequest, buildQuery } from '../api.js';
import { state, getScopeParams, setLedgerScope } from '../state.js';
import { renderTopBar, renderLedgerBanner, renderLoading, showToast } from '../ui.js';

function renderDonutSVG(totals) {
  const parts = [
    { label: 'Home', value: totals.Home || 0, color: '#1D6F6A' },
    { label: 'Shop', value: totals.Shop || 0, color: '#C26D2D' },
    { label: 'Family', value: totals.Family || 0, color: '#3B5B92' },
  ];
  const sum = parts.reduce((acc, p) => acc + p.value, 0);
  if (sum <= 0) return '';

  const size = 136;
  const r = 47;
  const cx = size / 2;
  const cy = size / 2;
  const circ = 2 * Math.PI * r;
  let offset = 0;

  const circles = parts
    .filter((p) => p.value > 0)
    .map((p) => {
      const frac = p.value / sum;
      const dash = frac * circ;
      const el = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${p.color}" stroke-width="20" stroke-dasharray="${dash.toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})" />`;
      offset += dash;
      return el;
    })
    .join('');

  return `
    <div class="donut-wrap">
      <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-label="Section spending chart">
        <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#E4DFD4" stroke-width="20" />
        ${circles}
        <text x="${cx}" y="${cy + 4}" text-anchor="middle" font-size="11" font-weight="700" fill="#1F2624">Sections</text>
      </svg>
      <div class="donut-legend">
        ${parts.map((p) => {
          const pct = sum > 0 ? ((p.value / sum) * 100).toFixed(1) : '0.0';
          return `
            <div class="legend-item">
              <span class="legend-swatch" style="background:${p.color};"></span>
              <span><strong>${p.label}</strong>: ${formatINR(p.value)} (${pct}%)</span>
            </div>
          `;
        }).join('')}
      </div>
    </div>
  `;
}

function renderTrendSVG(trend) {
  if (!trend || trend.length === 0) return '<p class="text-sm muted mb-0">No trend data.</p>';

  const maxVal = Math.max(...trend.map((b) => b.total_paise), 1);
  const count = trend.length;
  const barSlot = count <= 12 ? 36 : 18;
  const width = Math.max(320, count * barSlot + 36);
  const height = 170;
  const padTop = 18;
  const padBottom = 34;
  const padLeft = 18;
  const chartH = height - padTop - padBottom;
  const barW = Math.max(8, Math.min(26, barSlot - 8));

  const labelStep = count <= 12 ? 1 : count <= 20 ? 2 : 3;

  const bars = trend.map((b, i) => {
    const x = padLeft + i * barSlot + (barSlot - barW) / 2;
    const h = b.total_paise > 0 ? Math.max(4, Math.round((b.total_paise / maxVal) * chartH)) : 0;
    const y = padTop + chartH - h;
    const showLabel = i % labelStep === 0 || i === count - 1;
    return `
      <g>
        <title>${esc(b.label)}: ${esc(formatINR(b.total_paise))} (${b.count} item${b.count === 1 ? '' : 's'})</title>
        <rect x="${x}" y="${padTop}" width="${barW}" height="${chartH}" rx="5" fill="#E4DFD4" />
        ${h > 0 ? `<rect x="${x}" y="${y}" width="${barW}" height="${h}" rx="5" fill="#1D6F6A" />` : ''}
        ${showLabel ? `<text x="${x + barW / 2}" y="${height - 14}" text-anchor="middle" font-size="9.5" fill="#55605B">${esc(b.label)}</text>` : ''}
      </g>
    `;
  }).join('');

  return `
    <div class="chart-scroll">
      <svg class="trend-svg" viewBox="0 0 ${width} ${height}" aria-label="Spending trend chart">
        <line x1="${padLeft}" y1="${padTop + chartH}" x2="${width - 10}" y2="${padTop + chartH}" stroke="#B9B2A4" stroke-width="1" />
        ${bars}
      </svg>
    </div>
    <div class="text-sm muted" style="text-align:right;margin-top:4px;">Peak: ${formatINR(maxVal)}</div>
  `;
}

export function renderReports(container, { navigate, goBack }) {
  const today = getTodayISO();
  const [curY, curM] = today.split('-').map(Number);

  const opts = {
    period: 'monthly',
    date: today,
    year: curY,
    month: curM,
    start_date: `${curY}-${String(curM).padStart(2, '0')}-01`,
    end_date: today,
    section: 'All',
    category_id: '',
    spent_by_name: 'All',
    payment_method: 'All',
  };

  let categories = [];
  let members = [];

  container.innerHTML = `
    <div class="screen screen-wide">
      ${renderTopBar('Reports', {
        rightHtml: `<button type="button" class="icon-btn" id="btn-refresh-report" aria-label="Refresh report">${icons.refresh(18)}</button>`,
      })}
      <div id="ledger-banner-slot"></div>

      <section class="card">
        <div class="pill-group-4" role="tablist" aria-label="Report period">
          ${[
            ['weekly', 'Weekly'],
            ['monthly', 'Monthly'],
            ['yearly', 'Yearly'],
            ['custom', 'Custom'],
          ].map(([key, label]) => `
            <button type="button" class="pill-btn period-btn ${opts.period === key ? 'active' : ''}" data-period="${key}">${label}</button>
          `).join('')}
        </div>

        <div id="period-controls"></div>

        <hr class="divider" />

        <div class="grid-2" style="margin-bottom:10px;">
          <div>
            <label class="label text-sm" for="r-section">Section</label>
            <select id="r-section" class="select" style="min-height:42px;">
              <option value="All">All Accessible</option>
              <option value="Home">Home</option>
              <option value="Shop">Shop (Shared)</option>
              <option value="Family">Family</option>
            </select>
          </div>
          <div>
            <label class="label text-sm" for="r-payment">Payment</label>
            <select id="r-payment" class="select" style="min-height:42px;">
              <option value="All">All Methods</option>
              ${PAYMENT_METHODS.map((pm) => `<option value="${pm}">${pm}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="grid-2">
          <div>
            <label class="label text-sm" for="r-category">Category</label>
            <select id="r-category" class="select" style="min-height:42px;">
              <option value="">All Categories</option>
            </select>
          </div>
          <div>
            <label class="label text-sm" for="r-member">Spent By</label>
            <select id="r-member" class="select" style="min-height:42px;">
              <option value="All">All People</option>
            </select>
          </div>
        </div>
      </section>

      <div style="margin-bottom:14px;">
        <button type="button" class="btn btn-primary btn-block" id="btn-download-pdf">
          ${icons.download(18)} Download PDF Report
        </button>
      </div>

      <div id="report-content">${renderLoading('Calculating report…')}</div>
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
        loadReport();
      });
    }
  }

  function buildReportParams() {
    return {
      ...getScopeParams(),
      period: opts.period,
      date: opts.period === 'weekly' ? opts.date : '',
      year: (opts.period === 'monthly' || opts.period === 'yearly') ? opts.year : '',
      month: opts.period === 'monthly' ? opts.month : '',
      start_date: opts.period === 'custom' ? opts.start_date : '',
      end_date: opts.period === 'custom' ? opts.end_date : '',
      section: opts.section,
      category_id: opts.category_id,
      spent_by_name: opts.spent_by_name,
      payment_method: opts.payment_method,
    };
  }

  function renderPeriodControls(resolvedLabel = '') {
    const slot = container.querySelector('#period-controls');
    if (!slot) return;

    if (opts.period === 'custom') {
      slot.innerHTML = `
        <div class="grid-2" style="margin-top:12px;">
          <div>
            <label class="label text-sm" for="r-start">Start Date</label>
            <input type="date" id="r-start" class="input" style="min-height:42px;" value="${esc(opts.start_date)}" />
          </div>
          <div>
            <label class="label text-sm" for="r-end">End Date</label>
            <input type="date" id="r-end" class="input" style="min-height:42px;" value="${esc(opts.end_date)}" />
          </div>
        </div>
        <button type="button" class="btn btn-secondary btn-sm btn-block" id="btn-apply-custom" style="margin-top:10px;">
          Update Date Range
        </button>
      `;
      slot.querySelector('#btn-apply-custom').addEventListener('click', () => {
        const s = slot.querySelector('#r-start').value;
        const e = slot.querySelector('#r-end').value;
        if (!s || !e || s > e) {
          showToast('Start date must be on or before end date.', 'error');
          return;
        }
        opts.start_date = s;
        opts.end_date = e;
        loadReport();
      });
      return;
    }

    slot.innerHTML = `
      <div class="period-nav">
        <button type="button" class="icon-btn" id="btn-prev-period" aria-label="Previous period">${icons.chevronLeft(20)}</button>
        <div class="period-label" id="period-label-text">${esc(resolvedLabel || 'Loading…')}</div>
        <button type="button" class="icon-btn" id="btn-next-period" aria-label="Next period">${icons.chevronRight(20)}</button>
      </div>
    `;

    slot.querySelector('#btn-prev-period').addEventListener('click', () => shiftPeriod(-1));
    slot.querySelector('#btn-next-period').addEventListener('click', () => shiftPeriod(1));
  }

  function shiftPeriod(dir) {
    if (opts.period === 'weekly') {
      opts.date = addDaysISO(opts.date, dir * 7);
    } else if (opts.period === 'monthly') {
      let m = opts.month + dir;
      let y = opts.year;
      if (m < 1) { m = 12; y -= 1; }
      if (m > 12) { m = 1; y += 1; }
      opts.month = m;
      opts.year = y;
    } else if (opts.period === 'yearly') {
      opts.year += dir;
    }
    loadReport();
  }

  function populateCategories() {
    const sel = container.querySelector('#r-category');
    if (!sel) return;
    const filtered = categories.filter((c) => opts.section === 'All' || c.section === opts.section);
    sel.innerHTML = `<option value="">All Categories</option>` + filtered.map((c) => `
      <option value="${c.id}" ${String(opts.category_id) === String(c.id) ? 'selected' : ''}>
        ${esc(c.name)} (${esc(c.section)})${c.is_archived ? ' [archived]' : ''}
      </option>
    `).join('');
  }

  function populateMembers() {
    const sel = container.querySelector('#r-member');
    if (!sel) return;
    const names = new Set();
    if (state.user?.display_name) names.add(state.user.display_name);
    for (const m of members) names.add(m.name);
    const sorted = Array.from(names).sort((a, b) => a.localeCompare(b));
    sel.innerHTML = `<option value="All">All People</option>` + sorted.map((name) => `
      <option value="${esc(name)}" ${opts.spent_by_name === name ? 'selected' : ''}>${esc(name)}</option>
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
      populateCategories();
      populateMembers();
    } catch {
      // non-fatal
    }
  }

  async function loadReport() {
    const content = container.querySelector('#report-content');
    if (!content) return;
    content.innerHTML = renderLoading('Calculating report…');

    try {
      const qs = buildQuery(buildReportParams());
      const data = await apiRequest(`/api/reports/summary${qs}`);
      if (opts.period !== 'custom') {
        const lbl = container.querySelector('#period-label-text');
        if (lbl) lbl.textContent = data.period.label;
      }
      renderReportBody(data);
    } catch (err) {
      content.innerHTML = `
        <div class="alert alert-error">${esc(err.message || 'Could not load report.')}</div>
        <button type="button" class="btn btn-secondary btn-block" id="btn-retry-report">${icons.refresh(18)} Retry</button>
      `;
      const retry = content.querySelector('#btn-retry-report');
      if (retry) retry.addEventListener('click', loadReport);
    }
  }

  function renderReportBody(data) {
    const content = container.querySelector('#report-content');
    if (!content) return;

    const t = data.totals;
    const cmp = data.comparison;
    const diffSign = cmp.diff_paise > 0 ? '+' : '';
    const cmpChangeText = cmp.percent_change !== null
      ? `${diffSign}${formatINR(cmp.diff_paise)} (${diffSign}${cmp.percent_change}%)`
      : (cmp.current_month.total_paise > 0 ? `${diffSign}${formatINR(cmp.diff_paise)} (new)` : 'No change');

    const catBarsHtml = data.by_category.length === 0
      ? '<p class="text-sm muted mb-0">No spending recorded for the selected filters.</p>'
      : `
        <div class="cat-bar-list">
          ${data.by_category.map((cat) => `
            <div>
              <div class="cat-bar-top">
                <span class="cat-bar-name">${esc(cat.category_name)} <span class="${sectionBadgeClass(cat.section)}" style="margin-left:4px;">${esc(cat.section)}</span>${cat.is_archived ? ' <span class="badge badge-archived">archived</span>' : ''}</span>
                <span class="cat-bar-val">${formatINR(cat.total_paise)} <span class="text-sm muted" style="font-weight:400;">(${cat.percentage.toFixed(1)}%)</span></span>
              </div>
              <div class="cat-bar-track">
                <div class="cat-bar-fill ${cat.section === 'Shop' ? 'cat-bar-fill-shop' : cat.section === 'Family' ? 'cat-bar-fill-family' : ''}" style="width:${Math.max(2, cat.percentage)}%;"></div>
              </div>
            </div>
          `).join('')}
        </div>
      `;

    const memBarsHtml = !data.by_member || data.by_member.length === 0
      ? '<p class="text-sm muted mb-0">No spending recorded for the selected filters.</p>'
      : `
        <div class="cat-bar-list">
          ${data.by_member.map((m) => `
            <div>
              <div class="cat-bar-top">
                <span class="cat-bar-name">${icons.user(14)} ${esc(m.name)}${m.is_archived ? ' <span class="badge badge-archived">archived</span>' : ''} <span class="text-sm muted" style="font-weight:400;">(${m.count} item${m.count === 1 ? '' : 's'})</span></span>
                <span class="cat-bar-val">${formatINR(m.total_paise)} <span class="text-sm muted" style="font-weight:400;">(${m.percentage.toFixed(1)}%)</span></span>
              </div>
              <div class="cat-bar-track">
                <div class="cat-bar-fill cat-bar-fill-family" style="width:${Math.max(2, m.percentage)}%;"></div>
              </div>
            </div>
          `).join('')}
        </div>
      `;

    const txHtml = data.transactions.length === 0
      ? '<p class="text-sm muted mb-0">No matching transactions.</p>'
      : `
        <div class="tx-list">
          ${data.transactions.map((tx) => `
            <button type="button" class="tx-item" data-tx-id="${tx.id}" style="box-shadow:none;background:var(--cream);">
              <div class="tx-top">
                <div class="tx-cat">${esc(tx.category_name)}${tx.category_archived ? ' <span class="badge badge-archived">archived</span>' : ''}</div>
                <div class="tx-amount">${formatINR(tx.amount_paise)}</div>
              </div>
              <div class="tx-meta">
                <span>${formatDate(tx.expense_date)}</span>
                <span class="${sectionBadgeClass(tx.section)}">${esc(tx.section)}</span>
                <span class="badge">${icons.user(12)} ${esc(tx.spent_by_name || tx.created_by_name)}</span>
                <span>${esc(tx.payment_method)}</span>
              </div>
              ${tx.description ? `<div class="tx-desc">${esc(tx.description)}</div>` : ''}
            </button>
          `).join('')}
        </div>
      `;

    content.innerHTML = `
      <div class="stat-grid">
        <div class="stat-card stat-card-primary">
          <div class="stat-label">Total Expenses (${esc(data.period.label)})</div>
          <div class="stat-value">${formatINR(t.total_paise)}</div>
          <div class="stat-sub">${t.count} transaction${t.count === 1 ? '' : 's'} · Shared Shop counted once</div>
        </div>
        <div class="stat-card stat-card-home">
          <div class="stat-label">Home</div>
          <div class="stat-value">${formatINR(t.Home)}</div>
          <div class="stat-sub">${t.counts.Home || 0} items</div>
        </div>
        <div class="stat-card stat-card-shop">
          <div class="stat-label">Shop (Shared)</div>
          <div class="stat-value">${formatINR(t.Shop)}</div>
          <div class="stat-sub">${t.counts.Shop || 0} items</div>
        </div>
        <div class="stat-card stat-card-family">
          <div class="stat-label">Family</div>
          <div class="stat-value">${formatINR(t.Family)}</div>
          <div class="stat-sub">${t.counts.Family || 0} items</div>
        </div>
      </div>

      <section class="card">
        <h2 class="card-title">Month Comparison</h2>
        <div class="compare-grid">
          <div class="compare-box">
            <div class="text-sm muted">${esc(cmp.current_month.label)}</div>
            <div style="font-size:1.2rem;font-weight:700;margin-top:2px;">${formatINR(cmp.current_month.total_paise)}</div>
            <div class="text-sm muted" style="margin-top:4px;">H: ${formatINR(cmp.current_month.Home)} · S: ${formatINR(cmp.current_month.Shop)} · F: ${formatINR(cmp.current_month.Family)}</div>
          </div>
          <div class="compare-box">
            <div class="text-sm muted">${esc(cmp.previous_month.label)}</div>
            <div style="font-size:1.2rem;font-weight:700;margin-top:2px;">${formatINR(cmp.previous_month.total_paise)}</div>
            <div class="text-sm muted" style="margin-top:4px;">H: ${formatINR(cmp.previous_month.Home)} · S: ${formatINR(cmp.previous_month.Shop)} · F: ${formatINR(cmp.previous_month.Family)}</div>
          </div>
        </div>
        <div class="compare-pill">vs Previous Month: ${esc(cmpChangeText)}</div>
      </section>

      <section class="card">
        <h2 class="card-title">Spending Trend</h2>
        ${renderTrendSVG(data.trend)}
      </section>

      <section class="card">
        <h2 class="card-title">Spending by Person</h2>
        ${memBarsHtml}
      </section>

      <section class="card">
        <h2 class="card-title">Category-wise Spending</h2>
        ${t.total_paise > 0 ? renderDonutSVG(t) : ''}
        ${catBarsHtml}
      </section>

      <section class="card">
        <h2 class="card-title">Transactions (${data.transactions.length})</h2>
        ${txHtml}
      </section>
    `;

    content.querySelectorAll('[data-tx-id]').forEach((btn) => {
      btn.addEventListener('click', () => navigate(`/expenses/${btn.dataset.txId}`));
    });
  }

  // Bind controls
  container.querySelector('#btn-back').addEventListener('click', () => goBack());
  container.querySelector('#btn-refresh-report').addEventListener('click', loadReport);

  container.querySelectorAll('.period-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      opts.period = btn.dataset.period;
      container.querySelectorAll('.period-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.period === opts.period);
      });
      renderPeriodControls();
      loadReport();
    });
  });

  container.querySelector('#r-section').addEventListener('change', (e) => {
    opts.section = e.target.value;
    opts.category_id = '';
    populateCategories();
    loadReport();
  });

  container.querySelector('#r-payment').addEventListener('change', (e) => {
    opts.payment_method = e.target.value;
    loadReport();
  });

  container.querySelector('#r-category').addEventListener('change', (e) => {
    opts.category_id = e.target.value;
    loadReport();
  });

  container.querySelector('#r-member').addEventListener('change', (e) => {
    opts.spent_by_name = e.target.value;
    loadReport();
  });

  container.querySelector('#btn-download-pdf').addEventListener('click', async () => {
    const btn = container.querySelector('#btn-download-pdf');
    btn.disabled = true;
    const orig = btn.innerHTML;
    btn.innerHTML = `<span class="spinner spinner-sm" aria-hidden="true"></span> Generating PDF…`;

    try {
      const qs = buildQuery(buildReportParams());
      const res = await fetch(`/api/reports/pdf${qs}`, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'X-Requested-With': 'ShreejiBava' },
      });
      if (!res.ok) {
        let msg = 'Could not generate PDF report.';
        try {
          const j = await res.json();
          if (j.error) msg = j.error;
        } catch { /* ignore */ }
        throw new Error(msg);
      }

      const blob = await res.blob();
      const cd = res.headers.get('content-disposition') || '';
      const match = cd.match(/filename="([^"]+)"/);
      const filename = match ? match[1] : `Shreeji-Bava-Report-${opts.period}.pdf`;

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      showToast('PDF report downloaded.', 'success');
    } catch (err) {
      showToast(err.message || 'PDF download failed.', 'error');
    } finally {
      btn.disabled = false;
      btn.innerHTML = orig;
    }
  });

  updateBanner();
  renderPeriodControls();
  loadCategories();
  // Always refresh shared Shop records from server when opening Reports
  loadReport();
}
