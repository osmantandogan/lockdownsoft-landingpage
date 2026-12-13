import http from 'node:http';
import { createReadStream } from 'node:fs';
import { extname } from 'node:path';
import { render, pickLang, queryLang, escapeHtml } from './theme.js';
import { splitUrl, errorMessage, send, track, hostOf, PAGE_HEADERS } from './http.js';

const GATE_PREFIX = '/_gate/';
const ASSET_PREFIX = '/_gate/assets/';
const LANG_COOKIE_MAX_AGE = 365 * 86400;

const CONTENT_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

/**
 * Upstream URL for this request, or null. With GATE_ROUTES set only listed
 * hosts have a target (host lower-cased, port and trailing dot ignored; an
 * entry that names a port also matches the exact host:port).
 */
export function targetFor(config, req) {
  if (config.routes.size === 0) return config.defaultUpstream ?? null;
  const exact = typeof req.headers?.host === 'string' ? req.headers.host.trim().toLowerCase() : null;
  if (exact !== null && config.routes.has(exact)) return config.routes.get(exact);
  const host = hostOf(req);
  return host === null ? null : config.routes.get(host) ?? null;
}

/**
 * Template variables of the theme contract for a page rendered for `req`.
 * `extra` overrides any computed value (form_ts, flash, login_error, ...).
 */
export function pageVars(config, theme, req, extra = {}) {
  const lang = pickLang(req);
  const texts = { ...theme.texts[lang], ...config.textOverrides[lang] };
  const vars = {};
  for (const [key, value] of Object.entries(texts)) vars[`t_${key}`] = String(value);
  const query = new URLSearchParams(splitUrl(req.url).query);
  return Object.assign(vars, {
    lang,
    other_lang: lang === 'tr' ? 'en' : 'tr',
    project_name: config.projectName,
    contact_email: config.contactEmail,
    locations_html: config.locations.map((l) => `<span>${escapeHtml(l)}</span>`).join(''),
    accent_color: config.accentColor ?? '',
    default_scheme: config.defaultScheme,
    launch_date: config.launchDate ?? '',
    show_login: targetFor(config, req) !== null && config.users.size > 0 ? '1' : '',
    form_ts: '',
    turnstile_site_key: config.turnstile?.siteKey ?? '',
    flash: query.get('sent') === '1' ? 'sent' : '',
    login_error: '',
    year: String(new Date().getFullYear()),
  }, extra);
}

/**
 * Decoded pathname for bypass matching, or null when it must never bypass:
 * a `;` anywhere (path parameters such as `..;/`), a `%` left after one
 * decoding (double encoding), a backslash, NUL or a `.`/`..` segment. Such
 * requests fall through to the normal session check.
 */
function bypassPath(rawPath) {
  if (rawPath.includes(';')) return null;
  let path;
  try {
    path = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (!path.startsWith('/') || path.includes('\0') || path.includes('\\') || path.includes('%') || path.includes(';')) {
    return null;
  }
  if (path.split('/').some((seg) => seg === '..' || seg === '.')) return null;
  return path;
}

function isBypassed(config, rawPath) {
  if (config.bypassPaths.length === 0) return false;
  const path = bypassPath(rawPath);
  if (path === null) return false;
  return config.bypassPaths.some((p) => (p.endsWith('*') ? path.startsWith(p.slice(0, -1)) : path === p));
}

function isGatePath(path) {
  return path === '/_gate' || path.startsWith(GATE_PREFIX);
}

function serveAsset(theme, req, res, rawPath) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    send(req, res, 405, 'Method Not Allowed\n', { Allow: 'GET, HEAD' });
    return;
  }
  let name;
  try {
    name = decodeURIComponent(rawPath.slice(ASSET_PREFIX.length));
  } catch {
    name = null;
  }
  const file = name === null ? null : theme.assetPath(name);
  if (file === null) {
    send(req, res, 404, 'Not Found\n');
    return;
  }
  const stream = createReadStream(file);
  stream.on('error', () => {
    if (!res.headersSent) send(req, res, 404, 'Not Found\n');
    else res.destroy();
  });
  stream.on('open', () => {
    res.writeHead(200, {
      'Content-Type': CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') {
      stream.destroy();
      res.end();
    } else {
      stream.pipe(res);
    }
  });
}

/**
 * `{'Set-Cookie': ...}` remembering a supported `?lang=` choice, or `{}`
 * when the request carries none. Used by every page the gate renders itself.
 */
export function langHeaders(config, req) {
  const l = queryLang(req.url);
  if (l === null) return {};
  let cookie = `gate_lang=${l}; Path=/; Max-Age=${LANG_COOKIE_MAX_AGE}; SameSite=Lax`;
  if (config.cookieDomain) cookie += `; Domain=${config.cookieDomain}`;
  if (config.secureCookies) cookie += '; Secure';
  return { 'Set-Cookie': cookie };
}

function sendMaintenance(config, deps, req, res) {
  const extra = {};
  const formTs = deps.form?.formTs?.();
  if (typeof formTs === 'string') extra.form_ts = formTs;
  const body = render(deps.theme.page, pageVars(config, deps.theme, req, extra));
  const status = config.maintenanceStatus;
  const headers = {
    ...PAGE_HEADERS,
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  };
  if (status === 503) {
    headers['Retry-After'] = String(config.retryAfter);
    headers['X-Robots-Tag'] = 'noindex';
  }
  Object.assign(headers, langHeaders(config, req));
  res.writeHead(status, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
  if (isPageView(req)) track(deps.umami, req);
}

/** A browser loading the page: GET that accepts HTML (not assets, probes or HEAD). */
function isPageView(req) {
  const accept = req.headers.accept;
  return req.method === 'GET' && typeof accept === 'string' && accept.toLowerCase().includes('text/html');
}

/**
 * Fail closed: only a non-empty string is a logged-in user. Errors and any
 * other value (including a Promise) mean "not logged in".
 */
function sessionUser(deps, log, req) {
  try {
    const user = deps.auth?.sessionUser?.(req);
    if (typeof user === 'string' && user !== '') return user;
    if (user !== null && user !== undefined && user !== '') {
      if (typeof user.then === 'function') user.then(null, () => {});
      log('gate: session check returned a non-string value; treated as logged out');
    }
  } catch (err) {
    log(`gate: session check failed: ${errorMessage(err)}`);
  }
  return null;
}

/**
 * Upstream to proxy this request to, or null for the maintenance page:
 * everything goes through when the gate is disabled; `/_gate/*` never does;
 * bypass paths go through without a session; anything else needs a session.
 */
function proxyTarget(config, deps, log, req, path) {
  const target = targetFor(config, req);
  if (target === null) return null;
  if (!config.gateEnabled) return target;
  if (isGatePath(path)) return null;
  if (isBypassed(config, path)) return target;
  return sessionUser(deps, log, req) !== null ? target : null;
}

/** Time the client gets to read a response before an unread-body socket is destroyed. */
const UNREAD_BODY_LINGER_MS = 1000;

/** The request declares a body that has not fully arrived yet. */
function hasUnreadBody(req) {
  if (req.complete) return false;
  const length = Number(req.headers['content-length']);
  return req.headers['transfer-encoding'] !== undefined || (Number.isFinite(length) && length > 0);
}

/**
 * Default idle limit for a response the gate serves itself: a client that
 * stops reading a page or asset is dropped once no written byte has left
 * the socket for this long (detected within one to two periods). Progress
 * is counted when the kernel accepts data, so a very slow reader of a file
 * much larger than the socket send buffer can be dropped too; theme assets
 * are meant to stay small.
 */
export const GATE_RESPONSE_IDLE_MS = 30000;

/**
 * Bounds how long a gate-served response may go without write progress.
 * It uses its own timer instead of the socket timeout, so nothing is left on
 * the connection for later (proxied) requests, and Node's keep-alive timeout
 * is never touched. A response queued behind an earlier one on the same
 * connection gets its timer only once it owns the socket; if the connection
 * closes first it never gets one. The timer stops on finish, on close and
 * when the socket closes.
 */
function limitIdle(res, idleMs, timers) {
  if (res.socket) start(res.socket);
  else res.once('socket', start);

  function start(socket) {
    let last = -1;
    const timer = timers.setInterval(() => {
      if (socket.destroyed) {
        stop();
        return;
      }
      // Bytes handed to the kernel: dispatched minus still pending.
      const sent = socket.bytesWritten - socket.writableLength;
      if (sent === last) {
        stop();
        res.destroy();
      } else {
        last = sent;
      }
    }, idleMs);
    timer.unref?.();
    function stop() {
      timers.clearInterval(timer);
      res.removeListener('finish', stop);
      res.removeListener('close', stop);
      socket.removeListener('close', stop);
    }
    res.once('finish', stop);
    res.once('close', stop);
    socket.once('close', stop);
  }
}

/**
 * For every response the gate serves itself (not proxied): an idle limit
 * (see limitIdle), and when the request body has not been fully received by
 * the time the headers go out, answer with `Connection: close` and drop the
 * socket shortly after the response is flushed, so a client cannot hold the
 * connection by trickling a large declared body. Bodyless requests keep
 * keep-alive. Proxied responses are left alone (long uploads, SSE). The
 * socket is ended first and destroyed after a short linger so the client
 * can read the answer before a reset.
 */
function guardGateResponse(req, res, proxied, idleMs, timers) {
  const writeHead = res.writeHead;
  res.writeHead = function guardedWriteHead(...args) {
    if (proxied.has(res)) return writeHead.apply(this, args);
    limitIdle(res, idleMs, timers);
    if (hasUnreadBody(req)) {
      res.setHeader('Connection', 'close');
      res.once('finish', () => {
        const { socket } = req;
        if (!socket || socket.destroyed) return;
        socket.end();
        setTimeout(() => socket.destroy(), UNREAD_BODY_LINGER_MS).unref();
      });
    }
    return writeHead.apply(this, args);
  };
}

/**
 * The gate's HTTP server. `deps = {theme, proxy, auth, form, umami, log,
 * idleTimeoutMs, timers}`; `auth`, `form` and `umami` are optional, `log` defaults to console.error and only ever
 * receives error messages, `idleTimeoutMs` to GATE_RESPONSE_IDLE_MS,
 * `timers` to the global {setInterval, clearInterval} (tests count them).
 */
export function createServer(config, deps) {
  const log = deps.log ?? console.error;
  const idleMs = deps.idleTimeoutMs ?? GATE_RESPONSE_IDLE_MS;
  const timers = deps.timers ?? { setInterval, clearInterval };
  // Responses handed to the proxy: their bodies and duration are the app's.
  const proxied = new WeakSet();
  async function handle(req, res) {
    const { path } = splitUrl(req.url);

    if (path === '/_gate/health' && (req.method === 'GET' || req.method === 'HEAD')) {
      send(req, res, 200, 'ok');
      return;
    }

    if (!config.gateEnabled) {
      const target = targetFor(config, req);
      if (target !== null) {
        proxied.add(res);
        deps.proxy.web(req, res, target);
        return;
      }
    }

    if (path.startsWith(ASSET_PREFIX)) {
      serveAsset(deps.theme, req, res, path);
      return;
    }

    if (isGatePath(path)) {
      for (const handler of [deps.auth, deps.form]) {
        if (handler?.handle && await handler.handle(req, res)) return;
      }
      send(req, res, 404, 'Not Found\n');
      return;
    }

    const target = proxyTarget(config, deps, log, req, path);
    if (target !== null) {
      proxied.add(res);
      deps.proxy.web(req, res, target);
      return;
    }

    sendMaintenance(config, deps, req, res);
  }

  const server = http.createServer((req, res) => {
    guardGateResponse(req, res, proxied, idleMs, timers);
    handle(req, res).catch((err) => {
      log(`gate: request handler failed: ${errorMessage(err)}`);
      if (!res.headersSent) send(req, res, 500, 'Internal Server Error\n');
      else res.destroy();
    });
  });

  function refuseUpgrade(socket) {
    if (socket.destroyed) return;
    socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
      () => socket.destroy());
  }

  // A throwing dependency here would otherwise be an uncaught exception.
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    try {
      const target = proxyTarget(config, deps, log, req, splitUrl(req.url).path);
      if (target !== null) {
        deps.proxy.ws(req, socket, head, target);
        return;
      }
    } catch (err) {
      log(`gate: upgrade handler failed: ${errorMessage(err)}`);
    }
    refuseUpgrade(socket);
  });

  return server;
}
