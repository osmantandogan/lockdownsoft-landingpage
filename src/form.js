import { randomBytes } from 'node:crypto';
import { clientIp } from './clientip.js';
import { createLimiter } from './ratelimit.js';
import { render, pickLang, escapeHtml } from './theme.js';
import { isFormBody, readBody } from './body.js';
import { checkSubmission, formToken, FORM_LIMIT } from './spam.js';
import { pageVars } from './server.js';

const BODY_LIMIT = 64 * 1024;
const USER_AGENT_MAX = 512;
const CSV_COLUMNS = ['id', 'created_at', 'project', 'name', 'email', 'message', 'lang', 'ip', 'mail_status'];
const FORMULA_START = /^[=+\-@\t]/;

/** Spam layer -> public error code, flash value and status. */
const ERRORS = {
  invalid: { error: 'invalid', flash: 'error_invalid', status: 400 },
  timing: { error: 'verify', flash: 'error_verify', status: 400 },
  turnstile: { error: 'verify', flash: 'error_verify', status: 400 },
  rate: { error: 'rate', flash: 'error_rate', status: 429 },
};

const LABELS = {
  tr: {
    title: 'Form gönderimleri',
    date: 'Tarih',
    name: 'Ad',
    email: 'E-posta',
    message: 'Mesaj',
    mail: 'Posta',
    csv: 'CSV indir',
    logout: 'Çıkış',
    empty: 'Henüz gönderim yok.',
    status: { sent: 'gönderildi', failed: 'başarısız', disabled: 'kapalı', pending: 'bekliyor' },
  },
  en: {
    title: 'Form submissions',
    date: 'Date',
    name: 'Name',
    email: 'E-mail',
    message: 'Message',
    mail: 'Mail',
    csv: 'Download CSV',
    logout: 'Log out',
    empty: 'No submissions yet.',
    status: { sent: 'sent', failed: 'failed', disabled: 'disabled', pending: 'pending' },
  },
};

const PAGE_CSS = `
:root { color-scheme: light dark; --bg: #fff; --fg: #1a1a1a; --muted: #666; --line: #ddd; --head: #f4f4f4; --link: #0b57d0; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #121212; --fg: #e8e8e8; --muted: #9a9a9a; --line: #333; --head: #1e1e1e; --link: #8ab4f8; }
}
* { box-sizing: border-box; }
body { margin: 0; padding: 1rem; background: var(--bg); color: var(--fg); font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
header { display: flex; flex-wrap: wrap; gap: .5rem 1rem; align-items: baseline; margin-bottom: 1rem; }
h1 { font-size: 1.3rem; margin: 0; flex: 1 1 auto; }
a { color: var(--link); }
.wrap { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; vertical-align: top; padding: .5rem; border-bottom: 1px solid var(--line); }
th { background: var(--head); font-weight: 600; }
td.msg { white-space: pre-wrap; overflow-wrap: anywhere; min-width: 16rem; }
td.date, td.mail { white-space: nowrap; color: var(--muted); font-size: .9em; }
.failed { color: #c62828; }
@media (max-width: 640px) {
  thead { display: none; }
  table, tbody, tr, td { display: block; width: 100%; }
  tr { border-bottom: 1px solid var(--line); padding: .5rem 0; }
  td { border: 0; padding: .15rem 0; }
  td.msg { min-width: 0; }
}
`;

function pathOf(url) {
  const raw = typeof url === 'string' ? url : '/';
  const q = raw.indexOf('?');
  return q === -1 ? raw : raw.slice(0, q);
}

function errorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}

function wantsJson(req) {
  const accept = req.headers.accept;
  return typeof accept === 'string' && accept.toLowerCase().includes('application/json');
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

function redirect(res, location) {
  res.writeHead(303, { Location: location, 'Cache-Control': 'no-store', 'Content-Length': 0 });
  res.end();
}

function isoDate(ms) {
  const d = new Date(Number(ms));
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

function csvCell(value) {
  let s = value === null || value === undefined ? '' : String(value);
  if (FORMULA_START.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/** UTF-8 CSV with BOM, CRLF line ends, every cell quoted. */
export function toCsv(rows) {
  const lines = [CSV_COLUMNS.map(csvCell).join(',')];
  for (const row of rows) {
    lines.push(CSV_COLUMNS.map((c) => csvCell(c === 'created_at' ? isoDate(row[c]) : row[c])).join(','));
  }
  return `﻿${lines.join('\r\n')}\r\n`;
}

function submissionsPage(rows, lang) {
  const L = LABELS[lang];
  const body = rows.length === 0
    ? `<p>${escapeHtml(L.empty)}</p>`
    : `<div class="wrap"><table>
<thead><tr><th>${escapeHtml(L.date)}</th><th>${escapeHtml(L.name)}</th><th>${escapeHtml(L.email)}</th><th>${escapeHtml(L.message)}</th><th>${escapeHtml(L.mail)}</th></tr></thead>
<tbody>
${rows.map((r) => {
    const status = String(r.mail_status ?? '');
    const label = L.status[status] ?? status;
    return `<tr><td class="date">${escapeHtml(isoDate(r.created_at))}</td>`
      + `<td>${escapeHtml(r.name)}</td>`
      + `<td><a href="mailto:${escapeHtml(r.email)}">${escapeHtml(r.email)}</a></td>`
      + `<td class="msg">${escapeHtml(r.message)}</td>`
      + `<td class="mail${status === 'failed' ? ' failed' : ''}">${escapeHtml(label)}</td></tr>`;
  }).join('\n')}
</tbody>
</table></div>`;
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(L.title)}</title>
<style>${PAGE_CSS}</style>
</head>
<body>
<header><h1>${escapeHtml(L.title)} (${rows.length})</h1><a href="/_gate/submissions.csv">${escapeHtml(L.csv)}</a><a href="/_gate/logout">${escapeHtml(L.logout)}</a></header>
${body}
</body>
</html>
`;
}

const PRIVATE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex',
  'Referrer-Policy': 'no-referrer',
};

/**
 * Contact form (`POST /_gate/form`) and the submissions list
 * (`GET /_gate/submissions`, `GET /_gate/submissions.csv`).
 * `deps = {theme, store, mailer, limiter, auth, umami, fetchImpl, now, log}`;
 * `limiter` defaults to FORM_LIMIT on `now`, `umami` to a no-op, `now` to
 * Date.now, `log` to console.error. Form contents and e-mail addresses are
 * never logged or tracked.
 */
export function createForm(config, {
  theme, store, mailer, limiter, auth, umami, fetchImpl, now = Date.now, log = console.error,
} = {}) {
  const budget = limiter ?? createLimiter({ ...FORM_LIMIT, now });
  // Without a session secret the timestamp token still needs a key; one per
  // process is enough since tokens only live for a day.
  const secret = config.sessionSecret ?? randomBytes(32).toString('base64url');

  function track(req, name, data) {
    try {
      const r = data === undefined ? umami?.track?.(req, name) : umami?.track?.(req, name, data);
      if (r && typeof r.then === 'function') r.then(null, () => {});
    } catch {
      // Analytics must never affect the form.
    }
  }

  function formTs() {
    return formToken(now(), secret);
  }

  function respondSuccess(req, res) {
    if (wantsJson(req)) send(req, res, 200, '{"ok":true}', { 'Content-Type': 'application/json; charset=utf-8' });
    else redirect(res, '/?sent=1');
  }

  function respondError(req, res, layer, headers = {}) {
    const { error, flash, status } = ERRORS[layer];
    if (wantsJson(req)) {
      send(req, res, status, JSON.stringify({ ok: false, error }),
        { 'Content-Type': 'application/json; charset=utf-8', ...headers });
      return;
    }
    const html = render(theme.page, pageVars(config, theme, req, { flash, form_ts: formTs() }));
    send(req, res, status, html, { 'Content-Type': 'text/html; charset=utf-8', ...headers });
  }

  function deliver(row) {
    let sending;
    try {
      sending = Promise.resolve(mailer.send(row));
    } catch (err) {
      sending = Promise.reject(err);
    }
    sending.then(
      () => setStatus(row.id, 'sent'),
      (err) => {
        setStatus(row.id, 'failed');
        log(`gate: mail for submission ${row.id} failed: ${errorMessage(err)}`);
      },
    );
  }

  function setStatus(id, status) {
    try {
      store.setMailStatus(id, status);
    } catch (err) {
      log(`gate: mail status for submission ${id} not saved: ${errorMessage(err)}`);
    }
  }

  async function postForm(req, res) {
    if (!isFormBody(req)) {
      respondError(req, res, 'invalid', { Connection: 'close' });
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
    const params = new URLSearchParams(body);
    const fields = {};
    for (const key of ['name', 'email', 'message', 'website', 'ts', 'cf-turnstile-response']) {
      const v = params.get(key);
      if (v !== null) fields[key] = v;
    }
    const ip = clientIp(req, config.trustProxyHops);
    const t = now();
    const result = await checkSubmission({ fields, ip, now: t }, { config, limiter: budget, fetchImpl, secret });
    if (!result.ok) {
      if (result.layer !== 'invalid') track(req, 'spam_blocked', { layer: result.layer });
      if (result.layer === 'honeypot') respondSuccess(req, res);
      else respondError(req, res, result.layer);
      return;
    }
    const mailOn = config.smtp !== null;
    const row = {
      project: config.projectName,
      name: fields.name.trim(),
      email: fields.email.trim(),
      message: fields.message.trim(),
      ip,
      user_agent: String(req.headers['user-agent'] ?? '').slice(0, USER_AGENT_MAX),
      lang: pickLang(req),
      created_at: t,
      mail_status: mailOn ? 'pending' : 'disabled',
    };
    row.id = store.insert(row);
    respondSuccess(req, res);
    track(req, 'form_sent');
    if (mailOn) deliver(row);
  }

  function loggedIn(req) {
    try {
      const user = auth?.sessionUser?.(req);
      return typeof user === 'string' && user !== '';
    } catch {
      return false;
    }
  }

  function getSubmissions(req, res, csv) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      send(req, res, 405, 'Method Not Allowed\n', { Allow: 'GET, HEAD' });
      return;
    }
    if (!loggedIn(req)) {
      redirect(res, '/_gate/login');
      return;
    }
    if (csv) {
      send(req, res, 200, toCsv(store.list({ limit: Infinity })), {
        ...PRIVATE_HEADERS,
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="submissions.csv"',
      });
      return;
    }
    const html = submissionsPage(store.list(), pickLang(req));
    send(req, res, 200, html, {
      ...PRIVATE_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    });
  }

  /** Handles the form and submissions routes; resolves false for other paths. */
  async function handle(req, res) {
    const path = pathOf(req.url);
    if (path === '/_gate/form') {
      if (req.method !== 'POST') {
        send(req, res, 405, 'Method Not Allowed\n', { Allow: 'POST' });
        return true;
      }
      await postForm(req, res);
      return true;
    }
    if (path === '/_gate/submissions' || path === '/_gate/submissions.csv') {
      getSubmissions(req, res, path.endsWith('.csv'));
      return true;
    }
    return false;
  }

  return { handle, formTs };
}
