import http from 'node:http';
import { createReadStream } from 'node:fs';
import { extname } from 'node:path';
import { render, pickLang, escapeHtml } from './theme.js';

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

/** One-line message of an error, never request data. */
function errorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}

function splitUrl(url) {
  const raw = typeof url === 'string' ? url : '/';
  const q = raw.indexOf('?');
  return q === -1 ? { path: raw, query: '' } : { path: raw.slice(0, q), query: raw.slice(q + 1) };
}

function hostOf(req) {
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

/** Decoded pathname for bypass matching, or null when it must never bypass. */
function bypassPath(rawPath) {
  let path;
  try {
    path = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (!path.startsWith('/') || path.includes('\0') || path.includes('\\')) return null;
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

function sendText(req, res, status, text, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(text),
    ...headers,
  });
  res.end(req.method === 'HEAD' ? undefined : text);
}

function serveAsset(theme, req, res, rawPath) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendText(req, res, 405, 'Method Not Allowed\n', { Allow: 'GET, HEAD' });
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
    sendText(req, res, 404, 'Not Found\n');
    return;
  }
  const stream = createReadStream(file);
  stream.on('error', () => {
    if (!res.headersSent) sendText(req, res, 404, 'Not Found\n');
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

function langCookie(config, req) {
  const lang = new URLSearchParams(splitUrl(req.url).query).get('lang');
  if (lang === null) return null;
  const l = lang.trim().toLowerCase();
  if (l !== 'tr' && l !== 'en') return null;
  let cookie = `gate_lang=${l}; Path=/; Max-Age=${LANG_COOKIE_MAX_AGE}; SameSite=Lax`;
  if (config.cookieDomain) cookie += `; Domain=${config.cookieDomain}`;
  if (config.secureCookies) cookie += '; Secure';
  return cookie;
}

function sendMaintenance(config, deps, req, res) {
  const extra = {};
  const formTs = deps.form?.formTs?.();
  if (typeof formTs === 'string') extra.form_ts = formTs;
  const body = render(deps.theme.page, pageVars(config, deps.theme, req, extra));
  const status = config.maintenanceStatus;
  const headers = {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  };
  if (status === 503) {
    headers['Retry-After'] = String(config.retryAfter);
    headers['X-Robots-Tag'] = 'noindex';
  }
  const cookie = langCookie(config, req);
  if (cookie !== null) headers['Set-Cookie'] = cookie;
  res.writeHead(status, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

/**
 * Fail closed: only a non-empty string is a logged-in user. Errors and any
 * other value (including a Promise) mean "not logged in".
 */
function sessionUser(deps, log, req) {
  let user;
  try {
    user = deps.auth?.sessionUser?.(req);
  } catch (err) {
    log(`gate: session check failed: ${errorMessage(err)}`);
    return null;
  }
  if (typeof user === 'string' && user !== '') return user;
  if (user !== null && user !== undefined && user !== '') {
    if (typeof user.then === 'function') user.then(null, () => {});
    log('gate: session check returned a non-string value; treated as logged out');
  }
  return null;
}

/** Target to proxy to under rules 2, 5 and 6, or null. */
function proxyTarget(config, deps, log, req, path) {
  const target = targetFor(config, req);
  if (target === null) return null;
  if (!config.gateEnabled) return target;
  if (isGatePath(path)) return null;
  if (isBypassed(config, path)) return target;
  return sessionUser(deps, log, req) !== null ? target : null;
}

/**
 * The gate's HTTP server. `deps = {theme, proxy, auth, form, umami,
 * limiterLogin, limiterForm, log}`; `auth`, `form` and `umami` are optional,
 * `log` defaults to console.error and only ever receives error messages.
 */
export function createServer(config, deps) {
  const log = deps.log ?? console.error;
  async function handle(req, res) {
    const { path } = splitUrl(req.url);

    if (path === '/_gate/health' && (req.method === 'GET' || req.method === 'HEAD')) {
      sendText(req, res, 200, 'ok');
      return;
    }

    if (!config.gateEnabled) {
      const target = targetFor(config, req);
      if (target !== null) {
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
      sendText(req, res, 404, 'Not Found\n');
      return;
    }

    const target = proxyTarget(config, deps, log, req, path);
    if (target !== null) {
      deps.proxy.web(req, res, target);
      return;
    }

    sendMaintenance(config, deps, req, res);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      log(`gate: request handler failed: ${errorMessage(err)}`);
      if (!res.headersSent) sendText(req, res, 500, 'Internal Server Error\n');
      else res.destroy();
    });
  });

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    const target = proxyTarget(config, deps, log, req, splitUrl(req.url).path);
    if (target !== null) {
      deps.proxy.ws(req, socket, head, target);
      return;
    }
    socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
      () => socket.destroy());
  });

  return server;
}
