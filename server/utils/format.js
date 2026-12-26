'use strict';

const config = require('../config');

const SECTIONS = ['Home', 'Shop', 'Family'];
const PAYMENT_METHODS = ['Cash', 'UPI', 'Card', 'Bank Transfer'];

/**
 * Parse a rupee amount string or number into exact integer paise without floating point drift.
 * Accepts e.g. "1250", "1250.5", "1250.50", "1,250.50".
 * Returns positive integer paise, or null if invalid.
 */
function parseAmountToPaise(raw) {
  if (raw === null || raw === undefined) return null;
  const cleaned = String(raw).trim().replace(/,/g, '').replace(/^₹\s*/, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const [rupeesPart, paisePart = ''] = cleaned.split('.');
  const rupees = BigInt(rupeesPart);
  const paise = BigInt(paisePart.padEnd(2, '0'));
  const total = rupees * 100n + paise;
  if (total <= 0n || total > 999999999999n) return null; // cap at ~1000 crore
  return Number(total);
}

/**
 * Format integer paise into Indian Rupee notation (e.g. ₹1,25,000 or ₹1,250.50).
 */
function formatINR(paise, { forceDecimals = false } = {}) {
  const num = Number(paise || 0);
  const negative = num < 0;
  const absPaise = Math.round(Math.abs(num));
  const rupees = Math.floor(absPaise / 100);
  const remPaise = absPaise % 100;

  const rupeesStr = String(rupees);
  let formattedRupees;
  if (rupeesStr.length > 3) {
    const lastThree = rupeesStr.slice(-3);
    const rest = rupeesStr.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    formattedRupees = `${rest},${lastThree}`;
  } else {
    formattedRupees = rupeesStr;
  }

  const decimalPart = forceDecimals || remPaise > 0
    ? `.${String(remPaise).padStart(2, '0')}`
    : '';
  return `${negative ? '-' : ''}₹${formattedRupees}${decimalPart}`;
}

/**
 * Get today's date string (YYYY-MM-DD) in configured app timezone (default Asia/Kolkata).
 */
function getTodayISO(date = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: config.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(date);
}

/**
 * Validate YYYY-MM-DD string represents a real calendar date.
 */
function isValidISODate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function addDaysISO(isoDate, days) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function getMondayOfWeekISO(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayOfWeek = dt.getUTCDay(); // 0=Sun, 1=Mon, ..., 6=Sat
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  dt.setUTCDate(dt.getUTCDate() + diffToMonday);
  return dt.toISOString().slice(0, 10);
}

function getMonthBoundsISO(year, month) {
  // month is 1-12
  const start = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const end = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  return { start, end };
}

function getPreviousMonthBoundsISO(refISO) {
  const [y, m] = refISO.split('-').map(Number);
  const prevYear = m === 1 ? y - 1 : y;
  const prevMonth = m === 1 ? 12 : m - 1;
  return getMonthBoundsISO(prevYear, prevMonth);
}

function getCurrentMonthBoundsISO(refISO = getTodayISO()) {
  const [y, m] = refISO.split('-').map(Number);
  return getMonthBoundsISO(y, m);
}

/**
 * Resolve report period parameters into exact { startDate, endDate, period, label }.
 */
function resolveReportPeriod({ period, date, startDate, endDate, year, month }) {
  const today = getTodayISO();
  const p = ['weekly', 'monthly', 'yearly', 'custom'].includes(period) ? period : 'monthly';

  if (p === 'weekly') {
    const anchor = isValidISODate(date) ? date : today;
    const start = getMondayOfWeekISO(anchor);
    const end = addDaysISO(start, 6);
    return {
      period: 'weekly',
      startDate: start,
      endDate: end,
      label: `${formatDateDisplay(start)} – ${formatDateDisplay(end)}`,
    };
  }

  if (p === 'monthly') {
    let y = Number.parseInt(year, 10);
    let m = Number.parseInt(month, 10);
    if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) {
      const anchor = isValidISODate(date) ? date : today;
      [y, m] = anchor.split('-').map(Number);
    }
    const bounds = getMonthBoundsISO(y, m);
    const monthName = new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-IN', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
    return {
      period: 'monthly',
      startDate: bounds.start,
      endDate: bounds.end,
      year: y,
      month: m,
      label: monthName,
    };
  }

  if (p === 'yearly') {
    let y = Number.parseInt(year, 10);
    if (!Number.isFinite(y) || y < 2000 || y > 2100) {
      const anchor = isValidISODate(date) ? date : today;
      y = Number.parseInt(anchor.slice(0, 4), 10);
    }
    return {
      period: 'yearly',
      startDate: `${y}-01-01`,
      endDate: `${y}-12-31`,
      year: y,
      label: String(y),
    };
  }

  // custom
  const start = isValidISODate(startDate) ? startDate : getCurrentMonthBoundsISO(today).start;
  const end = isValidISODate(endDate) ? endDate : today;
  if (start > end) {
    return { error: 'Start date must be on or before end date.' };
  }
  return {
    period: 'custom',
    startDate: start,
    endDate: end,
    label: `${formatDateDisplay(start)} – ${formatDateDisplay(end)}`,
  };
}

function formatDateDisplay(isoDate) {
  if (!isValidISODate(isoDate)) return String(isoDate || '');
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function formatDateTimeDisplay(isoTimestamp) {
  if (!isoTimestamp) return '';
  const dt = new Date(isoTimestamp);
  if (Number.isNaN(dt.getTime())) return String(isoTimestamp);
  return dt.toLocaleString('en-IN', {
    timeZone: config.timezone,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

function nowISO() {
  return new Date().toISOString();
}

module.exports = {
  SECTIONS,
  PAYMENT_METHODS,
  parseAmountToPaise,
  formatINR,
  getTodayISO,
  isValidISODate,
  addDaysISO,
  getMondayOfWeekISO,
  getMonthBoundsISO,
  getCurrentMonthBoundsISO,
  getPreviousMonthBoundsISO,
  resolveReportPeriod,
  formatDateDisplay,
  formatDateTimeDisplay,
  nowISO,
};
