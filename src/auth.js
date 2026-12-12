import { randomBytes } from 'node:crypto';
import { hashPassword, verifyPassword } from './passwords.js';
import { sign, verify } from './tokens.js';
import { clientIp } from './clientip.js';
import { createLimiter } from './ratelimit.js';
import { render } from './theme.js';
import { pageVars, targetFor } from './server.js';

const COOKIE_NAME = 'gate_session';
const BODY_LIMIT = 8 * 1024;
const FORM_TYPE = 'application/x-www-form-urlencoded';

/** Login lockout: 5 failures per IP within 15 minutes. */
export const LOGIN_LIMIT = Object.freeze({ max: 5, windowMs: 15 * 60 * 1000 });

function pathOf(url) {
  const raw = typeof url === 'string' ? url : '/';
  const q = raw.indexOf('?');
  return q === -1 ? raw : raw.slice(0, q);
}

/** Raw value of the first `gate_session` cookie, or null. */
function readCookie(header) {
  if (typeof header !== 'string') return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === COOKIE_NAME) return part.slice(eq + 1).trim();
  }
  return null;
}

function isFormBody(req) {
  const type = req.headers['content-type'];
  if (typeof type !== 'string') return false;
  return type.split(';')[0].trim().toLowerCase() === FORM_TYPE;
}

/**
 * Reads a body of at most `limit` bytes. Resolves with the string, or with
 * `{tooLarge: true}`, or with null when the request failed mid-stream.
 */
function readBody(req, limit) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) return Promise.resolve({ tooLarge: true });
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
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

function send(req, res, status, body, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...headers,
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

function redirect(res, location, headers = {}) {
  res.writeHead(303, { Location: location, 'Cache-Control': 'no-store', 'Content-Length': 0, ...headers });
  res.end();
}

/**
 * Login, logout and session reading. `deps = {theme, limiter, umami, now}`;
 * `limiter` defaults to LOGIN_LIMIT on `now`, `umami` to a no-op, `now` to
 * Date.now. Usernames and passwords are never logged or tracked.
 */
export function createAuth(config, { theme, limiter, umami, now = Date.now } = {}) {
  const attempts = limiter ?? createLimiter({ ...LOGIN_LIMIT, now });
  const enabled = config.users.size > 0 && typeof config.sessionSecret === 'string';
  let dummyHash = null;

  function track(req, name) {
    try {
      const r = umami?.track?.(req, name);
      if (r && typeof r.then === 'function') r.then(null, () => {});
    } catch {
      // Analytics must never affect login.
    }
  }

  function cookie(value, maxAgeSeconds) {
    let c = `${COOKIE_NAME}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`;
    if (config.cookieDomain) c += `; Domain=${config.cookieDomain}`;
    if (config.secureCookies) c += '; Secure';
    return c;
  }

  /** Synchronous: the logged-in username, or null. Never throws. */
  function sessionUser(req) {
    try {
      if (!enabled) return null;
      const token = readCookie(req?.headers?.cookie);
      if (token === null || token === '') return null;
      const payload = verify(token, config.sessionSecret);
      if (payload === null) return null;
      const { u, exp } = payload;
      if (typeof u !== 'string' || !config.users.has(u)) return null;
      if (typeof exp !== 'number' || !Number.isFinite(exp) || exp <= now()) return null;
      return u;
    } catch {
      return null;
    }
  }

  function renderLogin(req, res, status, loginError) {
    const body = render(theme.login, pageVars(config, theme, req, { login_error: loginError }));
    send(req, res, status, body, { 'Content-Type': 'text/html; charset=utf-8' });
  }

  /** Same cost as a real check for unknown users: a valid scrypt hash. */
  function dummy() {
    dummyHash ??= hashPassword(randomBytes(16).toString('base64url'));
    return dummyHash;
  }

  async function checkCredentials(username, password) {
    const hash = config.users.get(username);
    if (typeof hash !== 'string') {
      await verifyPassword(password, await dummy());
      return false;
    }
    return verifyPassword(password, hash);
  }

  async function postLogin(req, res) {
    if (!isFormBody(req)) {
      send(req, res, 400, 'Bad Request\n', { Connection: 'close' });
      return;
    }
    const body = await readBody(req, BODY_LIMIT);
    if (body === null) {
      res.destroy();
      return;
    }
    if (typeof body !== 'string') {
      send(req, res, 413, 'Payload Too Large\n', { Connection: 'close' });
      return;
    }
    const ip = clientIp(req, config.trustProxyHops);
    // Record the attempt before checking so parallel guesses cannot exceed
    // the limit; a success clears the count, so only failures remain.
    if (!attempts.hit(ip).allowed) {
      track(req, 'login_locked');
      renderLogin(req, res, 429, 'locked');
      return;
    }
    const fields = new URLSearchParams(body);
    const username = fields.get('username') ?? '';
    const password = fields.get('password') ?? '';
    if (!(await checkCredentials(username, password))) {
      track(req, 'login_failed');
      renderLogin(req, res, 401, 'invalid');
      return;
    }
    attempts.reset(ip);
    track(req, 'login_ok');
    const token = sign({ u: username, exp: now() + config.sessionMs }, config.sessionSecret);
    const location = targetFor(config, req) !== null ? '/' : '/_gate/submissions';
    redirect(res, location, { 'Set-Cookie': cookie(token, Math.floor(config.sessionMs / 1000)) });
  }

  /** Handles /_gate/login and /_gate/logout; resolves false for other paths. */
  async function handle(req, res) {
    const path = pathOf(req.url);
    if (path === '/_gate/logout') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        send(req, res, 405, 'Method Not Allowed\n', { Allow: 'GET, HEAD' });
        return true;
      }
      redirect(res, '/', { 'Set-Cookie': cookie('', 0) });
      return true;
    }
    if (path !== '/_gate/login') return false;
    if (!enabled) {
      send(req, res, 404, 'Not Found\n');
      return true;
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (sessionUser(req) !== null) redirect(res, '/');
      else renderLogin(req, res, 200, '');
      return true;
    }
    if (req.method === 'POST') {
      await postLogin(req, res);
      return true;
    }
    send(req, res, 405, 'Method Not Allowed\n', { Allow: 'GET, HEAD, POST' });
    return true;
  }

  return { sessionUser, handle };
}
