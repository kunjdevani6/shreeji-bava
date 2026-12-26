// API client with CSRF header, uniform error handling, and 401 session hook

let onUnauthorizedHandler = null;

export function setUnauthorizedHandler(fn) {
  onUnauthorizedHandler = fn;
}

export class ApiError extends Error {
  constructor(message, status = 0, isNetworkError = false) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.isNetworkError = isNetworkError;
  }
}

export async function apiRequest(path, options = {}) {
  const { method = 'GET', body = null, headers = {}, skipAuthRedirect = false } = options;
  const reqHeaders = {
    'X-Requested-With': 'ShreejiBava',
    ...headers,
  };

  let fetchBody = body;
  if (body && !(body instanceof FormData) && typeof body === 'object') {
    reqHeaders['Content-Type'] = 'application/json';
    fetchBody = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetch(path, {
      method,
      headers: reqHeaders,
      body: fetchBody,
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch {
    throw new ApiError(
      'Connection failed. Please check your internet connection and try again.',
      0,
      true
    );
  }

  let data = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    if (res.status === 401 && !skipAuthRedirect && typeof onUnauthorizedHandler === 'function') {
      onUnauthorizedHandler(data?.error || 'Session expired. Please log in again.');
    }
    const msg = data?.error || `Request failed (${res.status}).`;
    throw new ApiError(msg, res.status, false);
  }

  return data;
}

export function buildQuery(params = {}) {
  const qs = new URLSearchParams();
  for (const [key, val] of Object.entries(params)) {
    if (val === undefined || val === null || val === '') continue;
    qs.set(key, String(val));
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}
