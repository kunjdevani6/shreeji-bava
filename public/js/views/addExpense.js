// Add / Edit Expense screen
// Features: numeric keypad, remembered section per account, section-specific categories,
// camera & gallery receipt picker, idempotency, retry on network error, unsaved-changes guard,
// and Save Expense / Save & Add Another flows.

import { icons } from '../icons.js';
import {
  SECTIONS,
  PAYMENT_METHODS,
  esc,
  formatINR,
  formatDate,
  getTodayISO,
  paiseToInput,
  validateAmountInput,
  createClientRequestId,
} from '../format.js';
import { apiRequest, buildQuery } from '../api.js';
import { state } from '../state.js';
import { renderTopBar, renderLoading, showToast, openConfirmModal, openFormModal } from '../ui.js';

function getLastMemberKey() {
  return state.user ? `sb_last_member_${state.user.id}` : null;
}

function getSavedLastMemberId() {
  const key = getLastMemberKey();
  if (!key) return '';
  try { return localStorage.getItem(key) || ''; } catch { return ''; }
}

function saveLastMemberId(memberId) {
  const key = getLastMemberKey();
  if (!key) return;
  try {
    if (memberId) localStorage.setItem(key, String(memberId));
    else localStorage.removeItem(key);
  } catch { /* ignore */ }
}

export async function renderAddExpense(container, { navigate, goBack, editId = null }) {
  const isEdit = Boolean(editId);
  const title = isEdit ? 'Edit Expense' : 'Add Expense';

  container.innerHTML = `
    <div class="screen">
      ${renderTopBar(title)}
      ${renderLoading(isEdit ? 'Loading expense…' : 'Loading categories…')}
    </div>
  `;
  container.querySelector('#btn-back').addEventListener('click', () => goBack());

  let categories = [];
  let members = [];
  let existing = null;

  try {
    const reqs = [
      apiRequest(`/api/categories${buildQuery({ include_archived: isEdit ? 1 : 0 })}`),
      apiRequest(`/api/members${buildQuery({ include_archived: isEdit ? 1 : 0 })}`),
    ];
    if (isEdit) {
      reqs.push(apiRequest(`/api/expenses/${editId}`));
    }
    const [catRes, memRes, expRes] = await Promise.all(reqs);
    categories = catRes.categories || [];
    members = memRes.members || [];
    if (isEdit) {
      existing = expRes.expense;
      // If editing another user's private expense as admin, load their private categories & members too
      if (
        existing &&
        existing.section !== 'Shop' &&
        existing.owner_user_id &&
        existing.owner_user_id !== state.user.id &&
        state.user.role === 'admin'
      ) {
        const [ownerCats, ownerMems] = await Promise.all([
          apiRequest(`/api/categories${buildQuery({ scope: 'user', user_id: existing.owner_user_id, include_archived: 1 })}`),
          apiRequest(`/api/members${buildQuery({ scope: 'user', user_id: existing.owner_user_id, include_archived: 1 })}`),
        ]);
        categories = ownerCats.categories || categories;
        members = ownerMems.members || members;
      }
    }
    state.categories = categories;
  } catch (err) {
    container.innerHTML = `
      <div class="screen">
        ${renderTopBar(title)}
        <div class="alert alert-error">${esc(err.message || 'Could not load form data.')}</div>
        <button type="button" class="btn btn-secondary btn-block" id="retry-load">${icons.refresh(18)} Retry</button>
      </div>
    `;
    container.querySelector('#btn-back').addEventListener('click', () => goBack());
    container.querySelector('#retry-load').addEventListener('click', () => {
      renderAddExpense(container, { navigate, goBack, editId });
    });
    return;
  }

  let selectedSection = isEdit
    ? existing.section
    : (SECTIONS.includes(state.user?.last_section) ? state.user.last_section : 'Home');
  let selectedPayment = isEdit ? existing.payment_method : 'Cash';
  let selectedFile = null;
  let previewObjectUrl = null;
  let removeExistingReceipt = false;
  let clientRequestId = createClientRequestId();
  let isSubmitting = false;

  // Baseline snapshot for unsaved-changes detection
  let initialSnapshot = '';

  function getFormSnapshot() {
    const amountEl = container.querySelector('#exp-amount');
    const catEl = container.querySelector('#exp-category');
    const memEl = container.querySelector('#exp-member');
    const dateEl = container.querySelector('#exp-date');
    const descEl = container.querySelector('#exp-desc');
    return JSON.stringify({
      amount: amountEl ? amountEl.value.trim() : '',
      section: selectedSection,
      category_id: catEl ? catEl.value : '',
      spent_by_member_id: memEl ? memEl.value : '',
      expense_date: dateEl ? dateEl.value : '',
      payment: selectedPayment,
      description: descEl ? descEl.value.trim() : '',
      hasNewFile: Boolean(selectedFile),
      removeExistingReceipt,
    });
  }

  function getSelectableMembers() {
    return members.filter((m) => {
      if (isEdit && existing && existing.spent_by_member_id && m.id === existing.spent_by_member_id) {
        return true;
      }
      return !m.is_archived;
    });
  }

  function defaultMemberValue() {
    if (isEdit) {
      return existing.spent_by_member_id ? String(existing.spent_by_member_id) : '';
    }
    const saved = getSavedLastMemberId();
    if (saved && getSelectableMembers().some((m) => String(m.id) === String(saved))) {
      return String(saved);
    }
    return '';
  }

  function isDirty() {
    if (!initialSnapshot) return false;
    return getFormSnapshot() !== initialSnapshot;
  }

  // Register guard so both top-left back arrow and Android system Back respect unsaved changes
  state.beforeLeaveGuard = async () => {
    if (isSubmitting) return false;
    if (!isDirty()) return true;
    const discard = await openConfirmModal({
      title: 'Unsaved Changes',
      message: 'You have unsaved changes on this expense. Do you want to keep editing or discard them?',
      confirmText: 'Discard',
      cancelText: 'Keep Editing',
      confirmVariant: 'danger',
    });
    return discard;
  };

  function getCategoriesForSection(section) {
    return categories.filter((c) => {
      if (c.section !== section) return false;
      if (isEdit && existing && c.id === existing.category_id) return true;
      if (isEdit && existing && existing.section !== 'Shop' && c.section !== 'Shop') {
        if (c.owner_user_id !== existing.owner_user_id) return false;
      } else if (c.section !== 'Shop' && c.owner_user_id !== state.user.id) {
        return false;
      }
      return !c.is_archived;
    });
  }

  function cleanupPreviewUrl() {
    if (previewObjectUrl) {
      URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = null;
    }
  }

  function renderForm() {
    const sectionCats = getCategoriesForSection(selectedSection);
    const defaultDate = isEdit ? existing.expense_date : getTodayISO();
    const defaultAmount = isEdit ? paiseToInput(existing.amount_paise) : '';
    const defaultDesc = isEdit ? (existing.description || '') : '';
    const defaultCatId = isEdit && existing.section === selectedSection
      ? String(existing.category_id)
      : '';

    const hasExistingReceipt = Boolean(isEdit && existing.has_receipt && !removeExistingReceipt);

    container.innerHTML = `
      <div class="screen">
        ${renderTopBar(title)}

        <div id="form-error" class="alert alert-error" role="alert" style="display:none;"></div>
        <div id="form-success" class="alert alert-success" role="status" style="display:none;"></div>

        <form id="expense-form" class="card" novalidate>
          <div class="field">
            <label class="label" for="exp-amount">Amount <span class="label-hint">(Required, ₹)</span></label>
            <div class="input-amount-wrap">
              <span class="input-currency" aria-hidden="true">₹</span>
              <input
                id="exp-amount"
                type="text"
                inputmode="decimal"
                pattern="[0-9]*[.]?[0-9]*"
                class="input input-amount"
                placeholder="0.00"
                value="${esc(defaultAmount)}"
                autocomplete="off"
                required
              />
            </div>
          </div>

          <div class="field">
            <span class="label">Section</span>
            <div class="pill-group" role="radiogroup" aria-label="Expense section">
              ${SECTIONS.map((s) => `
                <button
                  type="button"
                  class="pill-btn section-pill ${selectedSection === s ? 'active' : ''}"
                  data-section="${s}"
                  aria-pressed="${selectedSection === s}"
                >${s}</button>
              `).join('')}
            </div>
          </div>

          <div class="field">
            <label class="label" for="exp-category">Category</label>
            <select id="exp-category" class="select" required>
              <option value="">Select category</option>
              ${sectionCats.map((c) => `
                <option value="${c.id}" ${String(c.id) === defaultCatId ? 'selected' : ''}>
                  ${esc(c.name)}${c.is_archived ? ' (archived)' : ''}
                </option>
              `).join('')}
            </select>
          </div>

          <div class="field">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:7px;">
              <label class="label" for="exp-member" style="margin:0;">Spent By <span class="label-hint">(Who made this expense)</span></label>
              <button type="button" class="btn btn-sm btn-secondary" id="btn-quick-add-member" style="min-height:32px;padding:4px 10px;font-size:0.8rem;">
                ${icons.plus(14)} Add Name
              </button>
            </div>
            <select id="exp-member" class="select">
              <option value="">${esc(state.user?.display_name || 'Account Holder')} (Default)</option>
              ${getSelectableMembers().map((m) => `
                <option value="${m.id}" ${String(m.id) === defaultMemberValue() ? 'selected' : ''}>
                  ${esc(m.name)}${m.is_archived ? ' (archived)' : ''}
                </option>
              `).join('')}
            </select>
          </div>

          <div class="field">
            <label class="label" for="exp-date">Date</label>
            <input
              id="exp-date"
              type="date"
              class="input"
              value="${esc(defaultDate)}"
              required
            />
          </div>

          <div class="field">
            <span class="label">Payment Method</span>
            <div class="pill-group-wrap" role="radiogroup" aria-label="Payment method">
              ${PAYMENT_METHODS.map((pm) => `
                <button
                  type="button"
                  class="pill-btn payment-pill ${selectedPayment === pm ? 'active' : ''}"
                  data-payment="${pm}"
                  aria-pressed="${selectedPayment === pm}"
                >${pm}</button>
              `).join('')}
            </div>
          </div>

          <div class="field">
            <label class="label" for="exp-desc">Description <span class="label-hint">(Optional)</span></label>
            <textarea
              id="exp-desc"
              class="textarea"
              placeholder="Add a note about this expense"
              maxlength="500"
            >${esc(defaultDesc)}</textarea>
          </div>

          <div class="field">
            <span class="label">Receipt Photo <span class="label-hint">(Optional)</span></span>
            <input type="file" id="receipt-camera" accept="image/*" capture="environment" class="sr-only" />
            <input type="file" id="receipt-gallery" accept="image/*" class="sr-only" />
            <div class="receipt-actions">
              <button type="button" class="btn btn-secondary btn-sm" id="btn-camera">
                ${icons.camera(18)} Camera
              </button>
              <button type="button" class="btn btn-secondary btn-sm" id="btn-gallery">
                ${icons.image(18)} Gallery
              </button>
            </div>
            <div id="receipt-preview-area">
              ${hasExistingReceipt ? `
                <div class="receipt-preview-box">
                  <img class="receipt-preview-img" src="${esc(existing.receipt_url)}" alt="Attached receipt" />
                  <div style="padding:8px;display:flex;justify-content:flex-end;">
                    <button type="button" class="btn btn-sm btn-danger" id="btn-remove-receipt">
                      ${icons.trash(16)} Remove Receipt
                    </button>
                  </div>
                </div>
              ` : ''}
            </div>
          </div>

          <div class="btn-stack" style="margin-top:22px;">
            <button type="submit" class="btn btn-primary btn-block" id="btn-save">
              ${isEdit ? 'Save Changes' : 'Save Expense'}
            </button>
            ${!isEdit ? `
              <button type="button" class="btn btn-secondary btn-block" id="btn-save-another">
                Save &amp; Add Another
              </button>
            ` : ''}
          </div>
        </form>
      </div>
    `;

    bindFormEvents();
    initialSnapshot = getFormSnapshot();
  }

  function populateCategoryDropdown(keepSelectedId = '') {
    const select = container.querySelector('#exp-category');
    if (!select) return;
    const sectionCats = getCategoriesForSection(selectedSection);
    select.innerHTML = `<option value="">Select category</option>` + sectionCats.map((c) => `
      <option value="${c.id}" ${String(c.id) === String(keepSelectedId) ? 'selected' : ''}>
        ${esc(c.name)}${c.is_archived ? ' (archived)' : ''}
      </option>
    `).join('');
  }

  function updateReceiptPreview() {
    const area = container.querySelector('#receipt-preview-area');
    if (!area) return;
    cleanupPreviewUrl();

    if (selectedFile) {
      previewObjectUrl = URL.createObjectURL(selectedFile);
      area.innerHTML = `
        <div class="receipt-preview-box">
          <img class="receipt-preview-img" src="${previewObjectUrl}" alt="Selected receipt preview" />
          <div style="padding:8px 10px;display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <span class="text-sm muted" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(selectedFile.name)}</span>
            <button type="button" class="btn btn-sm btn-danger" id="btn-remove-receipt">
              ${icons.trash(16)} Remove
            </button>
          </div>
        </div>
      `;
    } else if (isEdit && existing.has_receipt && !removeExistingReceipt) {
      area.innerHTML = `
        <div class="receipt-preview-box">
          <img class="receipt-preview-img" src="${esc(existing.receipt_url)}" alt="Attached receipt" />
          <div style="padding:8px;display:flex;justify-content:flex-end;">
            <button type="button" class="btn btn-sm btn-danger" id="btn-remove-receipt">
              ${icons.trash(16)} Remove Receipt
            </button>
          </div>
        </div>
      `;
    } else {
      area.innerHTML = '';
    }

    const removeBtn = area.querySelector('#btn-remove-receipt');
    if (removeBtn) {
      removeBtn.addEventListener('click', () => {
        if (selectedFile) {
          selectedFile = null;
        } else {
          removeExistingReceipt = true;
        }
        const cam = container.querySelector('#receipt-camera');
        const gal = container.querySelector('#receipt-gallery');
        if (cam) cam.value = '';
        if (gal) gal.value = '';
        updateReceiptPreview();
      });
    }
  }

  function populateMemberDropdown(keepSelectedId = '') {
    const select = container.querySelector('#exp-member');
    if (!select) return;
    const list = getSelectableMembers();
    select.innerHTML = `<option value="">${esc(state.user?.display_name || 'Account Holder')} (Default)</option>` + list.map((m) => `
      <option value="${m.id}" ${String(m.id) === String(keepSelectedId) ? 'selected' : ''}>
        ${esc(m.name)}${m.is_archived ? ' (archived)' : ''}
      </option>
    `).join('');
  }

  function bindFormEvents() {
    container.querySelector('#btn-back').addEventListener('click', () => goBack());

    const quickAddMemBtn = container.querySelector('#btn-quick-add-member');
    if (quickAddMemBtn) {
      quickAddMemBtn.addEventListener('click', () => {
        openFormModal({
          title: 'Add Person Name',
          contentHtml: `
            <form id="quick-member-form">
              <div class="field">
                <label class="label" for="qm-name">Name <span class="label-hint">(e.g. Mom, Dad, Kunj)</span></label>
                <input id="qm-name" type="text" class="input" placeholder="Enter name" maxlength="50" required />
              </div>
              <div class="btn-row">
                <button type="button" class="btn btn-secondary" id="qm-cancel">Cancel</button>
                <button type="submit" class="btn btn-primary">Add Name</button>
              </div>
            </form>
          `,
          onMount: (root, close) => {
            root.querySelector('#qm-cancel').addEventListener('click', close);
            root.querySelector('#qm-name').focus();
            root.querySelector('#quick-member-form').addEventListener('submit', async (e) => {
              e.preventDefault();
              const name = root.querySelector('#qm-name').value.trim();
              if (!name) return;
              const body = { name };
              if (
                isEdit &&
                existing &&
                existing.section !== 'Shop' &&
                existing.owner_user_id &&
                state.user.role === 'admin'
              ) {
                body.owner_user_id = existing.owner_user_id;
              }
              try {
                const res = await apiRequest('/api/members', { method: 'POST', body });
                if (res?.member) {
                  members.push(res.member);
                  populateMemberDropdown(res.member.id);
                  saveLastMemberId(res.member.id);
                  showToast(`Added "${res.member.name}".`, 'success');
                }
                close();
              } catch (err) {
                showToast(err.message || 'Could not add name.', 'error');
              }
            });
          },
        });
      });
    }

    container.querySelectorAll('.section-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextSection = btn.dataset.section;
        if (nextSection === selectedSection) return;
        selectedSection = nextSection;
        container.querySelectorAll('.section-pill').forEach((b) => {
          const active = b.dataset.section === selectedSection;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        const keepId = isEdit && existing && existing.section === selectedSection
          ? String(existing.category_id)
          : '';
        populateCategoryDropdown(keepId);
      });
    });

    container.querySelectorAll('.payment-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedPayment = btn.dataset.payment;
        container.querySelectorAll('.payment-pill').forEach((b) => {
          const active = b.dataset.payment === selectedPayment;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
      });
    });

    const camInput = container.querySelector('#receipt-camera');
    const galInput = container.querySelector('#receipt-gallery');
    container.querySelector('#btn-camera').addEventListener('click', () => camInput.click());
    container.querySelector('#btn-gallery').addEventListener('click', () => galInput.click());

    const handleFilePick = (inputEl) => {
      const file = inputEl.files && inputEl.files[0];
      if (!file) return;
      if (!file.type.startsWith('image/')) {
        showFormError('Please select a valid image file for the receipt.');
        inputEl.value = '';
        return;
      }
      if (file.size > 8 * 1024 * 1024) {
        showFormError('Receipt photo must be smaller than 8 MB.');
        inputEl.value = '';
        return;
      }
      selectedFile = file;
      removeExistingReceipt = false;
      updateReceiptPreview();
    };
    camInput.addEventListener('change', () => handleFilePick(camInput));
    galInput.addEventListener('change', () => handleFilePick(galInput));

    const removeBtn = container.querySelector('#btn-remove-receipt');
    if (removeBtn) {
      removeBtn.addEventListener('click', () => {
        removeExistingReceipt = true;
        selectedFile = null;
        updateReceiptPreview();
      });
    }

    const form = container.querySelector('#expense-form');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      handleSubmit({ addAnother: false });
    });

    const saveAnotherBtn = container.querySelector('#btn-save-another');
    if (saveAnotherBtn) {
      saveAnotherBtn.addEventListener('click', () => handleSubmit({ addAnother: true }));
    }
  }

  function showFormError(msg) {
    const box = container.querySelector('#form-error');
    const ok = container.querySelector('#form-success');
    if (ok) ok.style.display = 'none';
    if (box) {
      box.innerHTML = `${icons.alert(18)} <span>${esc(msg)}</span>`;
      box.style.display = 'flex';
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  function showFormSuccess(msg) {
    const ok = container.querySelector('#form-success');
    const err = container.querySelector('#form-error');
    if (err) err.style.display = 'none';
    if (ok) {
      ok.innerHTML = `${icons.check(18)} <span>${esc(msg)}</span>`;
      ok.style.display = 'flex';
    }
  }

  function renderSavedConfirmation(savedExpense) {
    state.beforeLeaveGuard = null;
    cleanupPreviewUrl();
    container.innerHTML = `
      <div class="screen">
        ${renderTopBar('Expense Saved')}
        <div class="card saved-card">
          <div class="saved-icon">${icons.check(30)}</div>
          <h2 style="margin:0 0 4px;font-size:1.2rem;">Saved Successfully</h2>
          <div class="saved-amount">${formatINR(savedExpense.amount_paise)}</div>
          <div class="saved-meta">
            ${esc(savedExpense.section)} · ${esc(savedExpense.category_name)}<br />
            Spent by <strong>${esc(savedExpense.spent_by_name || savedExpense.created_by_name)}</strong><br />
            ${formatDate(savedExpense.expense_date)} · ${esc(savedExpense.payment_method)}
          </div>
          <div class="btn-stack">
            <button type="button" class="btn btn-primary btn-block" id="btn-add-another">
              ${icons.plusCircle(20)} Add Another Expense
            </button>
            <button type="button" class="btn btn-secondary btn-block" id="btn-back-dashboard">
              Back to Dashboard
            </button>
          </div>
        </div>
      </div>
    `;
    container.querySelector('#btn-back').addEventListener('click', () => navigate('/dashboard'));
    container.querySelector('#btn-add-another').addEventListener('click', () => {
      renderAddExpense(container, { navigate, goBack, editId: null });
    });
    container.querySelector('#btn-back-dashboard').addEventListener('click', () => {
      navigate('/dashboard', { replace: true });
    });
  }

  async function handleSubmit({ addAnother }) {
    if (isSubmitting) return;

    const amountInput = container.querySelector('#exp-amount');
    const catSelect = container.querySelector('#exp-category');
    const memSelect = container.querySelector('#exp-member');
    const dateInput = container.querySelector('#exp-date');
    const descInput = container.querySelector('#exp-desc');
    const saveBtn = container.querySelector('#btn-save');
    const saveAnotherBtn = container.querySelector('#btn-save-another');

    const amtCheck = validateAmountInput(amountInput.value);
    if (amtCheck.error) {
      showFormError(amtCheck.error);
      amountInput.focus();
      return;
    }
    if (!catSelect.value) {
      showFormError('Please select a category.');
      catSelect.focus();
      return;
    }
    if (!dateInput.value) {
      showFormError('Please select a date.');
      dateInput.focus();
      return;
    }

    isSubmitting = true;
    const origSaveLabel = saveBtn.innerHTML;
    saveBtn.disabled = true;
    saveBtn.innerHTML = `<span class="spinner spinner-sm" aria-hidden="true"></span> Saving…`;
    if (saveAnotherBtn) saveAnotherBtn.disabled = true;

    // Hide previous error banner while retrying
    const errBox = container.querySelector('#form-error');
    if (errBox) errBox.style.display = 'none';

    const fd = new FormData();
    fd.append('amount', amtCheck.value);
    fd.append('section', selectedSection);
    fd.append('category_id', catSelect.value);
    if (memSelect) {
      fd.append('spent_by_member_id', memSelect.value);
    }
    fd.append('expense_date', dateInput.value);
    fd.append('payment_method', selectedPayment);
    fd.append('description', descInput.value.trim());
    if (!isEdit) {
      fd.append('client_request_id', clientRequestId);
    }
    if (selectedFile) {
      fd.append('receipt', selectedFile);
    } else if (isEdit && removeExistingReceipt) {
      fd.append('remove_receipt', '1');
    }

    try {
      const res = isEdit
        ? await apiRequest(`/api/expenses/${editId}`, { method: 'PUT', body: fd })
        : await apiRequest('/api/expenses', { method: 'POST', body: fd });

      const saved = res.expense;
      if (state.user) {
        state.user.last_section = selectedSection;
      }
      if (!isEdit && memSelect) {
        saveLastMemberId(memSelect.value);
      }

      isSubmitting = false;

      if (isEdit) {
        state.beforeLeaveGuard = null;
        cleanupPreviewUrl();
        showToast('Expense updated.', 'success');
        goBack();
        return;
      }

      if (addAnother) {
        // Reset form cleanly while keeping remembered section
        amountInput.value = '';
        catSelect.value = '';
        dateInput.value = getTodayISO();
        descInput.value = '';
        selectedFile = null;
        removeExistingReceipt = false;
        const cam = container.querySelector('#receipt-camera');
        const gal = container.querySelector('#receipt-gallery');
        if (cam) cam.value = '';
        if (gal) gal.value = '';
        updateReceiptPreview();
        clientRequestId = createClientRequestId();
        initialSnapshot = getFormSnapshot();
        saveBtn.disabled = false;
        saveBtn.innerHTML = origSaveLabel;
        if (saveAnotherBtn) saveAnotherBtn.disabled = false;
        showFormSuccess(`Saved ${formatINR(saved.amount_paise)} (${saved.category_name}). Ready for next entry.`);
        showToast('Expense saved.', 'success');
        amountInput.focus();
      } else {
        renderSavedConfirmation(saved);
      }
    } catch (err) {
      isSubmitting = false;
      saveBtn.disabled = false;
      saveBtn.innerHTML = origSaveLabel;
      if (saveAnotherBtn) saveAnotherBtn.disabled = false;

      // Preserve ALL entered form values & receipt file on failure so user can retry!
      if (err.isNetworkError) {
        showFormError('Connection failed. Your entry is still on this form — check your connection and tap Save to retry.');
      } else {
        showFormError(err.message || 'Could not save expense. Please review and try again.');
      }
    }
  }

  renderForm();
}
