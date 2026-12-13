const FORM_TYPE = 'application/x-www-form-urlencoded';

/** Headers for every HTML page the gate renders itself; never for proxied responses. */
export const PAGE_HEADERS = Object.freeze({
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
});

/** True when the request declares an `application/x-www-form-urlencoded` body. */
export function isFormBody(req) {
  const type = req.headers['content-type'];
  if (typeof type !== 'string') return false;
  return type.split(';')[0].trim().toLowerCase() === FORM_TYPE;
}

/**
 * Deadline for reading a gate-owned body (login, form). The server itself
 * has no request timeout so that long proxied uploads are never cut; this
 * keeps a slow client from holding a small gate request open instead.
 */
export const BODY_TIMEOUT_MS = 15000;

/**
 * Reads a body of at most `limit` bytes within `timeoutMs`. Resolves with
 * the string, or with `{tooLarge: true}`, or with null when the request
 * failed mid-stream or did not finish in time.
 */
export function readBody(req, limit, timeoutMs = BODY_TIMEOUT_MS) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) return Promise.resolve({ tooLarge: true });
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const timer = setTimeout(() => finish(null), timeoutMs);
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      req.removeListener('data', onData);
      resolve(value);
    };
    function onData(chunk) {
      size += chunk.length;
      if (size > limit) {
        req.pause();
        finish({ tooLarge: true });
        return;
      }
      chunks.push(chunk);
    }
    req.on('data', onData);
    req.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => finish(null));
    req.on('close', () => finish(null));
  });
}

/** Request host, lower-cased, without port or trailing dot; null when absent. */
export function hostOf(req) {
  const raw = req.headers?.host;
  if (typeof raw !== 'string') return null;
  let host = raw.trim().toLowerCase();
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    host = end === -1 ? host : host.slice(0, end + 1);
  } else {
    const colon = host.indexOf(':');
    if (colon !== -1) host = host.slice(0, colon);
  }
  if (host.endsWith('.')) host = host.slice(0, -1);
  return host === '' ? null : host;
}

/** Splits a request URL into path and query string (without `?`). */
export function splitUrl(url) {
  const raw = typeof url === 'string' ? url : '/';
  const q = raw.indexOf('?');
  return q === -1 ? { path: raw, query: '' } : { path: raw.slice(0, q), query: raw.slice(q + 1) };
}

/** One-line message of an error, never request data. */
export function errorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}

/** Complete response, `no-store`, plain text unless `headers` says otherwise. */
export function send(req, res, status, body, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...headers,
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

/** 303 See Other to `location`. */
export function redirect(res, location, headers = {}) {
  res.writeHead(303, { Location: location, 'Cache-Control': 'no-store', 'Content-Length': 0, ...headers });
  res.end();
}

/**
 * Calls `umami.track(req, name[, data])` when available. Analytics must never
 * affect a response: throws and rejections are swallowed.
 */
export function track(umami, req, name, data) {
  try {
    const r = data === undefined ? umami?.track?.(req, name) : umami?.track?.(req, name, data);
    if (r && typeof r.then === 'function') r.then(null, () => {});
  } catch {
    // ignored
  }
}
