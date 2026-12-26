// Formatting and escaping helpers for Shreeji Bava frontend

export const SECTIONS = ['Home', 'Shop', 'Family'];
export const PAYMENT_METHODS = ['Cash', 'UPI', 'Card', 'Bank Transfer'];

export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatINR(paise, { forceDecimals = false } = {}) {
  const num = Number(paise || 0);
  const negative = num < 0;
  const abs = Math.round(Math.abs(num));
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;

  const rStr = String(rupees);
  const formatted = rStr.length > 3
    ? `${rStr.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${rStr.slice(-3)}`
    : rStr;

  const decimals = forceDecimals || rem > 0 ? `.${String(rem).padStart(2, '0')}` : '';
  return `${negative ? '-' : ''}₹${formatted}${decimals}`;
}

export function paiseToInput(paise) {
  const num = Number(paise || 0);
  if (num <= 0) return '';
  const rupees = (num / 100).toFixed(2);
  return rupees.endsWith('.00') ? rupees.slice(0, -3) : rupees.replace(/0$/, '');
}

export function getTodayISO() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function addDaysISO(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function formatDate(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return String(iso || '');
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function formatDateTime(ts) {
  if (!ts) return '';
  const dt = new Date(ts);
  if (Number.isNaN(dt.getTime())) return String(ts);
  return dt.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

export function sectionBadgeClass(section) {
  if (section === 'Home') return 'badge badge-home';
  if (section === 'Shop') return 'badge badge-shop';
  if (section === 'Family') return 'badge badge-family';
  return 'badge';
}

export function createClientRequestId() {
  if (window.crypto && typeof window.crypto.randomUUID === 'function') {
    return window.crypto.randomUUID();
  }
  return `sb-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function validateAmountInput(raw) {
  const cleaned = String(raw ?? '').trim().replace(/,/g, '');
  if (!cleaned) return { error: 'Please enter an amount.' };
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    return { error: 'Enter a valid amount (up to 2 decimal places).' };
  }
  const value = Number(cleaned);
  if (!Number.isFinite(value) || value <= 0) {
    return { error: 'Amount must be greater than ₹0.' };
  }
  return { value: cleaned };
}
