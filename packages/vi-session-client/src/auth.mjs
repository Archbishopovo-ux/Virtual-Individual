/**
 * The two authentication paths an independent VI client can take, kept apart on
 * purpose because they are not two spellings of one thing.
 *
 * Measured on an isolated Host (`scripts/vi-host/probe-auth-surface.mjs`,
 * `probe-ws-auth.mjs`), all against installed DSH 44.7.0:
 *
 * | exchange | request | answer | cookie | socket reuse |
 * |---|---|---|---|---|
 * | index (browser session) | `GET /?token=<43>` | `303` `location: ./` | `dsh-auth-<sha256(authority)>`, v1 payload, 30-day Max-Age | durable; a second concurrent socket is fine |
 * | operator | `GET /connect?token=<43>&interactions=none\|answer` | `302` `location: ./api/remote.mux` | same cookie *name*, v2 payload carrying an operator id | single socket; a second concurrent upgrade answers `409`; the cookie dies when its socket closes (`401` afterwards) |
 *
 * The two cookies share a name and are **not** interchangeable: an operator
 * (v2) cookie sent to `/` answers `401`, because the index check requires the
 * browser payload version. Treating the `302` as "also a 303" or the cookie as
 * "just a session" is the mistake this module exists to prevent.
 *
 * Both paths authenticate `/api` and the `/api/remote.mux` upgrade. The
 * difference is not privilege — the Host gives both `principal: {kind:'owner'}`
 * — but three operational facts: whether the peer lives beyond one socket,
 * whether a second socket is allowed, and whether `interactions` was declared.
 * `interactions: 'none'` is the only way to say "do not forward Remote events".
 */

const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Stable, non-overlapping outcomes. Anything the Host says that is not in this
 * table is reported as `UNEXPECTED` with the raw status, never rounded into a
 * neighbour: a client that reads an unknown refusal as "authenticated" is worse
 * than one that stops.
 */
export const AUTH_OUTCOME = Object.freeze({
  BROWSER_SESSION: 'browser-session',
  BROWSER_SESSION_REUSED: 'browser-session-reused',
  OPERATOR: 'operator',
  INTERACTIONS_INVALID: 'interactions-invalid',
  AUTH_REJECTED: 'auth-rejected',
  ORIGIN_REJECTED: 'origin-rejected',
  REDIRECT_MISMATCH: 'redirect-mismatch',
  UNEXPECTED: 'unexpected',
});

const INDEX_REDIRECT = './';
const CONNECT_REDIRECT = './api/remote.mux';

/** Read every `Set-Cookie` pair the answer carried, joined the way `Cookie:` expects. */
export function cookieHeaderFromResponse(response) {
  const rows = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  const list = rows.length ? rows : [response.headers.get('set-cookie')].filter(Boolean);
  return list.map(row => row.split(';', 1)[0].trim()).filter(Boolean).join('; ');
}

function baseOf(origin) {
  const base = new URL(origin);
  if (base.protocol !== 'http:' && base.protocol !== 'https:') throw Error('AUTH_ORIGIN_INVALID');
  return base;
}

function assertLoopback(base) {
  const host = base.hostname;
  const loopback = host === 'localhost' || host === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/u.test(host);
  if (!loopback) throw Error('AUTH_LOOPBACK_REQUIRED');
}

async function request(send, url, extraHeaders, timeoutMs, signal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(Error('AUTH_TIMEOUT')), timeoutMs);
  const forward = signal === undefined ? undefined : () => controller.abort(signal.reason);
  signal?.addEventListener('abort', forward, { once: true });
  try {
    return await send(url, { method: 'GET', redirect: 'manual', headers: extraHeaders, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    if (forward) signal?.removeEventListener('abort', forward);
  }
}

/**
 * Exchange the launch token for the durable browser-session cookie.
 * This is the path a non-browser client should normally take for a long-lived
 * connection: the cookie outlives sockets, so reconnecting does not need a new
 * exchange and never races the operator's exclusive-socket rule.
 * @param {{origin:string, token:string, cookie?:string, interactionsHint?:never, fetchImpl?:Function, timeoutMs?:number, signal?:AbortSignal}} options
 */
export async function exchangeBrowserSession(options = {}) {
  const { origin, token, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS, signal } = options;
  if (typeof token !== 'string' || token.length === 0) throw Error('AUTH_TOKEN_REQUIRED');
  const base = baseOf(origin);
  assertLoopback(base);
  const send = fetchImpl ?? globalThis.fetch;
  if (typeof send !== 'function') throw Error('AUTH_FETCH_MISSING');

  const url = new URL('/', base);
  url.searchParams.set('token', token);
  const response = await request(send, url.href, {}, timeoutMs, signal);
  const cookie = cookieHeaderFromResponse(response);
  const location = response.headers.get('location');

  if (response.status === 303 && cookie !== '' && location === INDEX_REDIRECT) {
    return { outcome: AUTH_OUTCOME.BROWSER_SESSION, status: response.status, location, cookie, durable: true, socketExclusive: false };
  }
  // A client that already holds a valid cookie gets a bare 303 (no new Set-Cookie).
  // That is a real, useful answer: the credential it already has is still good.
  if (response.status === 303 && cookie === '' && location === INDEX_REDIRECT && typeof options.cookie === 'string' && options.cookie !== '') {
    return { outcome: AUTH_OUTCOME.BROWSER_SESSION_REUSED, status: response.status, location, cookie: options.cookie, durable: true, socketExclusive: false };
  }
  return classifyRefusal(response.status, { location, cookie });
}

/**
 * Exchange the launch token for an operator credential.
 * `interactions` is mandatory here even though the Host defaults it to `none`:
 * a client must not inherit a security-relevant default by omission.
 * @param {{origin:string, token:string, interactions?:'none'|'answer', fetchImpl?:Function, timeoutMs?:number, signal?:AbortSignal}} options
 */
export async function exchangeOperator(options = {}) {
  const { origin, token, interactions = 'none', fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS, signal } = options;
  if (typeof token !== 'string' || token.length === 0) throw Error('AUTH_TOKEN_REQUIRED');
  if (interactions !== 'none' && interactions !== 'answer') throw Error('AUTH_INTERACTIONS_INVALID');
  const base = baseOf(origin);
  assertLoopback(base);
  const send = fetchImpl ?? globalThis.fetch;
  if (typeof send !== 'function') throw Error('AUTH_FETCH_MISSING');

  const url = new URL('/connect', base);
  url.searchParams.set('token', token);
  url.searchParams.set('interactions', interactions);
  const response = await request(send, url.href, {}, timeoutMs, signal);
  const cookie = cookieHeaderFromResponse(response);
  const location = response.headers.get('location');

  if (response.status === 302 && cookie !== '') {
    // The redirect target is part of the answer. A 302 that carries a cookie but
    // points elsewhere is a different outcome and must not read as authenticated.
    if (location !== CONNECT_REDIRECT) {
      return { outcome: AUTH_OUTCOME.REDIRECT_MISMATCH, status: response.status, location, cookie, expectedLocation: CONNECT_REDIRECT };
    }
    return { outcome: AUTH_OUTCOME.OPERATOR, status: response.status, location, cookie, interactions, durable: false, socketExclusive: true };
  }
  return classifyRefusal(response.status, { location, cookie });
}

/**
 * Map a refusal the Host actually sends onto one outcome.
 * Observed codes: `400` malformed `interactions`, `401` token/credential refused,
 * `403` Host/Origin trust fence.
 */
export function classifyRefusal(status, context = {}) {
  const base = { status, location: context.location, cookie: context.cookie ?? '' };
  if (status === 400) return { ...base, outcome: AUTH_OUTCOME.INTERACTIONS_INVALID };
  if (status === 401) return { ...base, outcome: AUTH_OUTCOME.AUTH_REJECTED };
  if (status === 403) return { ...base, outcome: AUTH_OUTCOME.ORIGIN_REJECTED };
  return { ...base, outcome: AUTH_OUTCOME.UNEXPECTED };
}

/**
 * Classify what an admitted `/api` call answered.
 * `401`/`403` mean the fence refused *before* routing; `404` means admission passed
 * and the route or method did not match. Collapsing those two into "not found"
 * hides a credential problem behind an endpoint problem.
 */
export function classifyApiStatus(status) {
  if (status === 401) return 'api-not-admitted';
  if (status === 403) return 'api-trust-refused';
  if (status === 404) return 'api-route-missing';
  if (status >= 200 && status < 300) return 'api-ok';
  return `api-http-${String(status)}`;
}

/** Whether an outcome carries a usable credential for `/api` and the mux upgrade. */
export function isAuthenticatedOutcome(outcome) {
  return outcome === AUTH_OUTCOME.BROWSER_SESSION
    || outcome === AUTH_OUTCOME.BROWSER_SESSION_REUSED
    || outcome === AUTH_OUTCOME.OPERATOR;
}
