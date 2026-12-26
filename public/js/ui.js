// Shared UI helpers: Topbar, Toast, Confirm/Alert/Image Modals, Loading states

import { icons } from './icons.js';
import { esc } from './format.js';
import { state, isViewingOtherLedger } from './state.js';

export function showToast(message, type = 'info', durationMs = 3000) {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast ${type === 'success' ? 'toast-success' : type === 'error' ? 'toast-error' : ''}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, durationMs);
}

export function renderTopBar(title, { rightHtml = '' } = {}) {
  return `
    <header class="topbar">
      <button type="button" class="back-btn" id="btn-back" aria-label="Go back">
        ${icons.arrowLeft(22)}
      </button>
      <h1 class="topbar-title">${esc(title)}</h1>
      ${rightHtml ? `<div class="topbar-action">${rightHtml}</div>` : ''}
    </header>
  `;
}

export function renderLedgerBanner({ onReset } = {}) {
  if (!isViewingOtherLedger()) return '';
  return `
    <div class="ledger-banner" role="status">
      <div>Viewing: <strong>${esc(state.ledgerScope.label)}</strong></div>
      ${onReset ? `<button type="button" class="btn btn-sm btn-secondary" id="btn-reset-ledger">My Ledger</button>` : ''}
    </div>
  `;
}

export function renderLoading(text = 'Loading…') {
  return `
    <div class="loading-state" role="status">
      <div class="spinner" aria-hidden="true"></div>
      <div>${esc(text)}</div>
    </div>
  `;
}

export function closeModal() {
  const root = document.getElementById('modal-root');
  if (root) root.innerHTML = '';
}

export function openConfirmModal({
  title,
  message,
  confirmText = 'Confirm',
  cancelText = 'Cancel',
  confirmVariant = 'primary',
}) {
  return new Promise((resolve) => {
    const root = document.getElementById('modal-root');
    if (!root) return resolve(false);

    const btnClass = confirmVariant === 'danger' ? 'btn-danger' : 'btn-primary';
    root.innerHTML = `
      <div class="modal-backdrop" id="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div class="modal-card">
          <h2 class="modal-title" id="modal-title">${esc(title)}</h2>
          <p class="modal-text">${esc(message)}</p>
          <div class="btn-row">
            <button type="button" class="btn btn-secondary" id="modal-cancel">${esc(cancelText)}</button>
            <button type="button" class="btn ${btnClass}" id="modal-confirm">${esc(confirmText)}</button>
          </div>
        </div>
      </div>
    `;

    const done = (result) => {
      closeModal();
      resolve(result);
    };

    root.querySelector('#modal-cancel').addEventListener('click', () => done(false));
    root.querySelector('#modal-confirm').addEventListener('click', () => done(true));
    root.querySelector('#modal-backdrop').addEventListener('click', (e) => {
      if (e.target.id === 'modal-backdrop') done(false);
    });
  });
}

export function openFormModal({ title, contentHtml, onMount, onClose }) {
  const root = document.getElementById('modal-root');
  if (!root) return;
  root.innerHTML = `
    <div class="modal-backdrop" id="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="modal-title">
      <div class="modal-card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px;">
          <h2 class="modal-title" id="modal-title" style="margin:0;">${esc(title)}</h2>
          <button type="button" class="icon-btn" id="modal-close-x" aria-label="Close">${icons.x(18)}</button>
        </div>
        <div id="modal-body">${contentHtml}</div>
      </div>
    </div>
  `;

  const close = () => {
    closeModal();
    if (typeof onClose === 'function') onClose();
  };

  root.querySelector('#modal-close-x').addEventListener('click', close);
  root.querySelector('#modal-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') close();
  });

  if (typeof onMount === 'function') {
    onMount(root.querySelector('#modal-body'), close);
  }
}

export function openImageModal(src, alt = 'Receipt photo') {
  const root = document.getElementById('modal-root');
  if (!root) return;
  root.innerHTML = `
    <div class="modal-backdrop" id="modal-backdrop" role="dialog" aria-modal="true" aria-label="Receipt preview">
      <div class="modal-card modal-image-card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <strong style="font-size:0.95rem;">Receipt Photo</strong>
          <button type="button" class="icon-btn" id="modal-close-x" aria-label="Close">${icons.x(18)}</button>
        </div>
        <img src="${esc(src)}" alt="${esc(alt)}" />
      </div>
    </div>
  `;
  const close = () => closeModal();
  root.querySelector('#modal-close-x').addEventListener('click', close);
  root.querySelector('#modal-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') close();
  });
}
