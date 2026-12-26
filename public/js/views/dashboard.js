// Dashboard screen — STRICTLY only the app name and 4 buttons in a 2×2 grid.
// No totals, charts, recent transactions, banners, greetings, or other content.

import { icons } from '../icons.js';

export function renderDashboard(container, { navigate }) {
  container.innerHTML = `
    <main class="dashboard-screen" aria-label="Dashboard">
      <h1 class="dashboard-title">Shreeji Bava</h1>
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
