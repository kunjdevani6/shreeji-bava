// Dashboard screen — ONLY the account's custom name (entered on signup/profile)
// and 4 large buttons in a centered 2×2 grid.

import { icons } from '../icons.js';
import { esc } from '../format.js';
import { state } from '../state.js';

export function renderDashboard(container, { navigate }) {
  const heading = (state.user?.display_name || '').trim() || 'Shreeji Bava';

  container.innerHTML = `
    <main class="dashboard-screen" aria-label="Dashboard">
      <h1 class="dashboard-title">${esc(heading)}</h1>
      <nav class="dashboard-grid" aria-label="Main actions">
        <button type="button" class="dash-tile" data-route="/add">
          <span class="dash-tile-icon">${icons.plusCircle(28)}</span>
          <span class="dash-tile-label">Add Expense</span>
        </button>
        <button type="button" class="dash-tile" data-route="/expenses">
          <span class="dash-tile-icon">${icons.receipt(28)}</span>
          <span class="dash-tile-label">Expenses</span>
        </button>
        <button type="button" class="dash-tile" data-route="/reports">
          <span class="dash-tile-icon">${icons.barChart(28)}</span>
          <span class="dash-tile-label">Reports</span>
        </button>
        <button type="button" class="dash-tile" data-route="/settings">
          <span class="dash-tile-icon">${icons.settings(28)}</span>
          <span class="dash-tile-label">Settings</span>
        </button>
      </nav>
    </main>
  `;

  container.querySelectorAll('.dash-tile').forEach((btn) => {
    btn.addEventListener('click', () => {
      navigate(btn.dataset.route);
    });
  });
}
