// Expense detail screen: details, audit trail, receipt viewer, Edit & Delete

import { icons } from '../icons.js';
import {
  esc,
  formatINR,
  formatDate,
  formatDateTime,
  sectionBadgeClass,
} from '../format.js';
import { apiRequest } from '../api.js';
import {
  renderTopBar,
  renderLoading,
  openConfirmModal,
  openImageModal,
  showToast,
} from '../ui.js';

export async function renderExpenseDetail(container, { id, navigate, goBack }) {
  container.innerHTML = `
    <div class="screen">
      ${renderTopBar('Expense Details')}
      ${renderLoading('Loading details…')}
    </div>
  `;
  container.querySelector('#btn-back').addEventListener('click', () => goBack());

  let tx;
  try {
    const data = await apiRequest(`/api/expenses/${id}`);
    tx = data.expense;
  } catch (err) {
    container.innerHTML = `
      <div class="screen">
        ${renderTopBar('Expense Details')}
        <div class="alert alert-error">${esc(err.message || 'Could not load expense details.')}</div>
        <button type="button" class="btn btn-secondary btn-block" id="btn-back-list">Back</button>
      </div>
    `;
    container.querySelector('#btn-back').addEventListener('click', () => goBack());
    container.querySelector('#btn-back-list').addEventListener('click', () => goBack());
    return;
  }

  const isEdited = tx.updated_at && tx.created_at && tx.updated_at !== tx.created_at;

  container.innerHTML = `
    <div class="screen">
      ${renderTopBar('Expense Details')}

      <div class="detail-amount-box">
        <span class="${sectionBadgeClass(tx.section)}">${esc(tx.section)}</span>
        <div class="detail-amount" style="margin-top:8px;">${formatINR(tx.amount_paise)}</div>
        <div class="text-sm muted" style="margin-top:2px;">${esc(tx.category_name)}${tx.category_archived ? ' (archived)' : ''}</div>
      </div>

      <section class="card">
        <div class="detail-row">
          <span class="detail-key">Date</span>
          <span class="detail-val">${formatDate(tx.expense_date)}</span>
        </div>
        <div class="detail-row">
          <span class="detail-key">Section</span>
          <span class="detail-val">${esc(tx.section)}${tx.section === 'Shop' ? ' (Shared)' : ''}</span>
        </div>
        <div class="detail-row">
          <span class="detail-key">Category</span>
          <span class="detail-val">${esc(tx.category_name)}${tx.category_archived ? ' (archived)' : ''}</span>
        </div>
        <div class="detail-row">
          <span class="detail-key">Spent By</span>
          <span class="detail-val">${esc(tx.spent_by_name || tx.created_by_name)}${tx.spent_by_member_archived ? ' (archived)' : ''}</span>
        </div>
        <div class="detail-row">
          <span class="detail-key">Payment Method</span>
          <span class="detail-val">${esc(tx.payment_method)}</span>
        </div>
        <div class="detail-row">
          <span class="detail-key">Description</span>
          <span class="detail-val">${tx.description ? esc(tx.description) : '—'}</span>
        </div>
        ${tx.owner_name ? `
          <div class="detail-row">
            <span class="detail-key">Ledger Owner</span>
            <span class="detail-val">${esc(tx.owner_name)}</span>
          </div>
        ` : ''}
        <div class="detail-row">
          <span class="detail-key">Added By</span>
          <span class="detail-val">${esc(tx.created_by_name)}<br /><span class="text-sm muted" style="font-weight:400;">${formatDateTime(tx.created_at)}</span></span>
        </div>
        ${isEdited ? `
          <div class="detail-row">
            <span class="detail-key">Last Edited By</span>
            <span class="detail-val">${esc(tx.updated_by_name)}<br /><span class="text-sm muted" style="font-weight:400;">${formatDateTime(tx.updated_at)}</span></span>
          </div>
        ` : ''}
      </section>

      ${tx.has_receipt ? `
        <section class="card">
          <h2 class="card-title">Receipt Photo</h2>
          <div class="receipt-preview-box" style="margin-top:0;">
            <img
              id="detail-receipt-img"
              class="receipt-preview-img"
              src="${esc(tx.receipt_url)}"
              alt="Receipt photo"
              style="cursor:zoom-in;"
            />
          </div>
          <p class="text-sm muted" style="margin:8px 0 0;text-align:center;">Tap photo to enlarge</p>
        </section>
      ` : ''}

      <div class="btn-row" style="margin-top:6px;">
        <button type="button" class="btn btn-secondary" id="btn-edit">
          ${icons.edit(18)} Edit
        </button>
        <button type="button" class="btn btn-danger" id="btn-delete">
          ${icons.trash(18)} Delete
        </button>
      </div>
    </div>
  `;

  container.querySelector('#btn-back').addEventListener('click', () => goBack());
  container.querySelector('#btn-edit').addEventListener('click', () => navigate(`/edit/${tx.id}`));

  const receiptImg = container.querySelector('#detail-receipt-img');
  if (receiptImg) {
    receiptImg.addEventListener('click', () => openImageModal(tx.receipt_url, 'Receipt photo'));
  }

  container.querySelector('#btn-delete').addEventListener('click', async () => {
    const confirmed = await openConfirmModal({
      title: 'Delete Expense?',
      message: `Are you sure you want to permanently delete ${formatINR(tx.amount_paise)} (${tx.category_name}) on ${formatDate(tx.expense_date)}?`,
      confirmText: 'Delete',
      cancelText: 'Cancel',
      confirmVariant: 'danger',
    });
    if (!confirmed) return;

    const btn = container.querySelector('#btn-delete');
    btn.disabled = true;
    try {
      await apiRequest(`/api/expenses/${tx.id}`, { method: 'DELETE' });
      showToast('Expense deleted.', 'success');
      goBack();
    } catch (err) {
      btn.disabled = false;
      showToast(err.message || 'Could not delete expense.', 'error');
    }
  });
}
