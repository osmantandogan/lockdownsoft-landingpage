import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { loadTheme } from '../src/theme.js';
import { targetFor, pageVars } from '../src/server.js';
import {
  FIXTURE_THEME, PAGE_MARKER, SESSION_COOKIE,
  startUpstream, startGate, deadPort, request,
} from './helpers.js';

async function setup(t, env = {}, deps = {}) {
  const upstream = await startUpstream();
  t.after(() => upstream.close());
  const gate = await startGate({ UPSTREAM_URL: upstream.url, ...env }, deps);
  t.after(() => gate.close());
  return { upstream, gate };
}

// Format-valid entry (16-byte salt, 32-byte key); never verified here.
const USER_ENTRY = `u:scrypt.${'A'.repeat(22)}.${'B'.repeat(43)}`;

function fakeReq(host, url = '/', headers = {}) {
  return { url, headers: host === undefined ? headers : { host, ...headers } };
}

// ---- targetFor ----

test('targetFor uses the single upstream for any host', () => {
  const config = loadConfig({ UPSTREAM_URL: 'http://app:8080', GATE_USERS: USER_ENTRY, SESSION_SECRET: 'server-test-secret-server-test-secret-01' });
  assert.equal(targetFor(config, fakeReq('whatever.test'))?.href, 'http://app:8080/');
  assert.equal(targetFor(config, fakeReq(undefined))?.href, 'http://app:8080/');
});

test('targetFor normalises host case and port and refuses unknown hosts when routes are set', () => {
  const config = loadConfig({
    UPSTREAM_URL: 'http://fallback:1',
    GATE_ROUTES: 'app.test=http://app:8080,api.test=http://api:9000',
    GATE_USERS: USER_ENTRY,
    SESSION_SECRET: 'server-test-secret-server-test-secret-01',
  });
  assert.equal(targetFor(config, fakeReq('APP.test:8443'))?.href, 'http://app:8080/');
  assert.equal(targetFor(config, fakeReq('api.TEST'))?.href, 'http://api:9000/');
  assert.equal(targetFor(config, fakeReq('other.test')), null);
  assert.equal(targetFor(config, fakeReq(undefined)), null);
});

test('targetFor returns null without any upstream', () => {
  const config = loadConfig({});
  assert.equal(targetFor(config, fakeReq('a.test')), null);
});

// ---- pageVars ----

test('pageVars exposes the full theme contract variable set', () => {
  const theme = loadTheme(FIXTURE_THEME);
  const config = loadConfig({
    UPSTREAM_URL: 'http://app:8080',
    GATE_USERS: USER_ENTRY,
    SESSION_SECRET: 'server-test-secret-server-test-secret-01',
    LOCATIONS: 'A & B|<C>',
    TEXT_TITLE_EN: 'Overridden',
    ACCENT_COLOR: '#abc',
    LAUNCH_DATE: '2027-01-01T09:00+03:00',
    TURNSTILE_SITE_KEY: 'site',
    TURNSTILE_SECRET_KEY: 'secret',
  });
  const vars = pageVars(config, theme, fakeReq('a.test', '/?lang=en&sent=1'), { form_ts: 'tok' });
  assert.equal(vars.lang, 'en');
  assert.equal(vars.other_lang, 'tr');
  assert.equal(vars.t_title, 'Overridden');
  assert.equal(vars.t_body, 'We will be back shortly.');
  assert.equal(vars.project_name, 'Lockdown Software Technology');
  assert.equal(vars.contact_email, 'info@lockdownsoft.tech');
  assert.equal(vars.locations_html, '<span>A &amp; B</span><span>&lt;C&gt;</span>');
  assert.equal(vars.accent_color, '#abc');
  assert.equal(vars.default_scheme, 'auto');
  assert.equal(vars.launch_date, '2027-01-01T06:00:00.000Z', 'normalised via toISOString');
  assert.equal(vars.show_login, '1');
  assert.equal(vars.form_ts, 'tok');
  assert.equal(vars.turnstile_site_key, 'site');
  assert.equal(vars.flash, 'sent');
  assert.equal(vars.login_error, '');
  assert.equal(vars.year, String(new Date().getFullYear()));
});

test('pageVars defaults: no login link without a target, empty optional values', () => {
  const theme = loadTheme(FIXTURE_THEME);
  const config = loadConfig({ GATE_USERS: USER_ENTRY });
  const vars = pageVars(config, theme, fakeReq('a.test', '/'));
  assert.equal(vars.lang, 'tr');
  assert.equal(vars.t_title, 'Bakımdayız');
  assert.equal(vars.show_login, '');
  assert.equal(vars.form_ts, '');
  assert.equal(vars.flash, '');
  assert.equal(vars.accent_color, '');
  assert.equal(vars.launch_date, '');
  assert.equal(vars.turnstile_site_key, '');
});

test('pageVars hides the login link when a target exists but no users are configured', () => {
  const theme = loadTheme(FIXTURE_THEME);
  const config = loadConfig({ UPSTREAM_URL: 'http://app:8080', GATE_ENABLED: 'false' });
  assert.equal(pageVars(config, theme, fakeReq('a.test')).show_login, '');
});

// ---- classification: unauthenticated ----

test('unauthenticated requests never reach the upstream and get the maintenance page', async (t) => {
  const { upstream, gate } = await setup(t);
  for (const [method, path] of [['GET', '/'], ['GET', '/admin/x?y=1'], ['POST', '/api/login']]) {
    const res = await request(gate.port, { method, path, body: method === 'POST' ? 'a=1' : undefined });
    assert.equal(res.status, 503, `${method} ${path}`);
    assert.equal(res.headers['retry-after'], '3600');
    assert.equal(res.headers['x-robots-tag'], 'noindex');
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.headers['content-type'], 'text/html; charset=utf-8');
    assert.ok(res.body.includes(PAGE_MARKER), `${method} ${path} body`);
    assert.ok(res.body.includes('/_gate/login'), 'login link shown with upstream and users');
  }
  const unknown = await request(gate.port, { path: '/_gate/unknown' });
  assert.equal(unknown.status, 404);
  assert.equal(upstream.hits, 0);
});

test('HEAD gets the maintenance headers without a body', async (t) => {
  const { upstream, gate } = await setup(t);
  const res = await request(gate.port, { method: 'HEAD', path: '/' });
  assert.equal(res.status, 503);
  assert.equal(res.headers['retry-after'], '3600');
  assert.equal(res.body, '');
  assert.equal(upstream.hits, 0);
});

test('without an upstream the page is served with 200 and no Retry-After / X-Robots-Tag', async (t) => {
  const gate = await startGate({});
  t.after(() => gate.close());
  const res = await request(gate.port, { path: '/anything' });
  assert.equal(res.status, 200);
  assert.equal(res.headers['retry-after'], undefined);
  assert.equal(res.headers['x-robots-tag'], undefined);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.ok(res.body.includes(PAGE_MARKER));
  assert.ok(!res.body.includes('/_gate/login'), 'no login link without upstream');
});

test('a throwing session check fails closed to the maintenance page', async (t) => {
  const { upstream, gate } = await setup(t, {}, {
    auth: { sessionUser: () => { throw new Error('boom'); } },
  });
  const res = await request(gate.port, { path: '/x', headers: { cookie: SESSION_COOKIE } });
  assert.equal(res.status, 503);
  assert.ok(res.body.includes(PAGE_MARKER));
  assert.equal(upstream.hits, 0);
  assert.deepEqual(gate.logs, ['gate: session check failed: boom']);
});

test('only a non-empty string from sessionUser counts as logged in', async (t) => {
  let make;
  const { upstream, gate } = await setup(t, {}, { auth: { sessionUser: () => make() } });
  const makers = [
    () => Promise.resolve('osman'),
    () => Promise.reject(new Error('late')),
    () => '', () => 1, () => true, () => ({}), () => ['osman'],
  ];
  for (const m of makers) {
    make = m;
    const v = m.toString();
    const res = await request(gate.port, { path: '/x', headers: { cookie: SESSION_COOKIE } });
    assert.equal(res.status, 503, `value ${String(v)}`);
    assert.ok(res.body.includes(PAGE_MARKER));
    const ws = await new Promise((resolve) => {
      const sock = new WebSocket(`ws://127.0.0.1:${gate.port}/ws`, { headers: { cookie: SESSION_COOKIE } });
      sock.onopen = () => { sock.close(); resolve('open'); };
      sock.onerror = () => resolve('refused');
    });
    assert.equal(ws, 'refused', `ws value ${String(v)}`);
  }
  assert.equal(upstream.hits, 0);
  assert.ok(gate.logs.length > 0 && gate.logs.every((l) => l.includes('non-string value')));
});

test('/_gate/* requests go to the auth and form handlers in turn', async (t) => {
  const calls = [];
  const { upstream, gate } = await setup(t, {}, {
    auth: {
      sessionUser: () => null,
      handle: async (req, res) => {
        calls.push(`auth ${req.url}`);
        if (req.url !== '/_gate/login') return false;
        res.end('AUTH');
        return true;
      },
    },
    form: {
      formTs: () => 'TS-TOKEN',
      handle: async (req, res) => {
        calls.push(`form ${req.url}`);
        if (req.url !== '/_gate/form') return false;
        res.end('FORM');
        return true;
      },
    },
  });
  assert.equal((await request(gate.port, { path: '/_gate/login' })).body, 'AUTH');
  assert.equal((await request(gate.port, { method: 'POST', path: '/_gate/form' })).body, 'FORM');
  assert.equal((await request(gate.port, { path: '/_gate/nope' })).status, 404);
  assert.deepEqual(calls, ['auth /_gate/login', 'auth /_gate/form', 'form /_gate/form', 'auth /_gate/nope', 'form /_gate/nope']);
  const page = await request(gate.port, { path: '/' });
  assert.ok(page.body.includes('value="TS-TOKEN"'), 'form_ts comes from deps.form.formTs()');
  assert.equal(upstream.hits, 0);
});

test('a throwing /_gate handler yields 500, not a proxy or crash', async (t) => {
  const { upstream, gate } = await setup(t, {}, {
    auth: { sessionUser: () => 'osman', handle: async () => { throw new Error('boom'); } },
  });
  const res = await request(gate.port, { path: '/_gate/login', headers: { cookie: SESSION_COOKIE } });
  assert.equal(res.status, 500);
  assert.equal(upstream.hits, 0);
  assert.deepEqual(gate.logs, ['gate: request handler failed: boom']);
  assert.equal((await request(gate.port, { path: '/_gate/health' })).status, 200);
});

test('?sent=1 renders the sent flash', async (t) => {
  const { gate } = await setup(t);
  const res = await request(gate.port, { path: '/?sent=1' });
  assert.ok(res.body.includes('data-flash="sent"'));
});

// ---- health, assets, language ----

test('/_gate/health answers 200 ok', async (t) => {
  const { upstream, gate } = await setup(t);
  const res = await request(gate.port, { path: '/_gate/health' });
  assert.equal(res.status, 200);
  assert.equal(res.body, 'ok');
  assert.equal(upstream.hits, 0);
});

test('theme assets are served with type and cache headers; traversal is refused', async (t) => {
  const { upstream, gate } = await setup(t);
  const ok = await request(gate.port, { path: '/_gate/assets/a.txt' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.trim(), 'FIXTURE-ASSET');
  assert.equal(ok.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(ok.headers['cache-control'], 'public, max-age=3600');
  for (const path of ['/_gate/assets/..%2ftexts.json', '/_gate/assets/../texts.json', '/_gate/assets/missing.css', '/_gate/assets/%zz']) {
    assert.equal((await request(gate.port, { path })).status, 404, path);
  }
  assert.equal(upstream.hits, 0);
});

test('?lang=en sets the gate_lang cookie and renders English', async (t) => {
  const { gate } = await setup(t);
  const res = await request(gate.port, { path: '/?lang=en' });
  const cookie = (res.headers['set-cookie'] ?? []).find((c) => c.startsWith('gate_lang='));
  assert.ok(cookie, 'gate_lang cookie set');
  assert.match(cookie, /^gate_lang=en;/);
  assert.match(cookie, /Max-Age=31536000/);
  assert.match(cookie, /Path=\//);
  assert.ok(res.body.includes('Under maintenance'));
  const plain = await request(gate.port, { path: '/' });
  assert.equal(plain.headers['set-cookie'], undefined, 'no cookie without ?lang=');
});

function langCookieOf(res) {
  return (res.headers['set-cookie'] ?? []).find((c) => c.startsWith('gate_lang='));
}

function cookieAttrs(line) {
  return line.split(';').slice(1).map((s) => s.trim());
}

test('?lang= on the maintenance page is trimmed and case-insensitive', async (t) => {
  const { gate } = await setup(t);
  for (const value of ['EN', '%20En%20', 'en']) {
    const res = await request(gate.port, { path: `/some/page?lang=${value}` });
    assert.match(langCookieOf(res) ?? '', /^gate_lang=en;/, `value: ${value}`);
    assert.ok(res.body.includes('<h1>Under maintenance</h1>'), `value: ${value}`);
  }
  const bad = await request(gate.port, { path: '/?lang=de' });
  assert.equal(langCookieOf(bad), undefined, 'unsupported values set no cookie');
});

test('gate_lang cookie attributes: Secure by default, Domain with COOKIE_DOMAIN', async (t) => {
  const { gate } = await setup(t);
  const attrs = cookieAttrs(langCookieOf(await request(gate.port, { path: '/?lang=en' })));
  assert.deepEqual(attrs.sort(), ['Max-Age=31536000', 'Path=/', 'SameSite=Lax', 'Secure'].sort());

  const { gate: withDomain } = await setup(t, { COOKIE_DOMAIN: '.example.test' });
  const domainAttrs = cookieAttrs(langCookieOf(await request(withDomain.port, { path: '/?lang=tr' })));
  assert.ok(domainAttrs.includes('Domain=.example.test'));
  assert.ok(domainAttrs.includes('Secure'));

  const { gate: insecure } = await setup(t, { INSECURE_COOKIES: 'true' });
  const insecureAttrs = cookieAttrs(langCookieOf(await request(insecure.port, { path: '/?lang=tr' })));
  assert.ok(!insecureAttrs.includes('Secure'));
  assert.ok(!insecureAttrs.some((a) => a.startsWith('Domain=')));
});

// ---- proxying ----

test('a session is proxied with X-Forwarded-For and without gate cookies', async (t) => {
  const { upstream, gate } = await setup(t);
  const res = await request(gate.port, {
    path: '/x?q=1',
    headers: { cookie: `a=1; ${SESSION_COOKIE}; gate_lang=en; b=2` },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body, 'UPSTREAM GET /x?q=1');
  assert.equal(upstream.hits, 1);
  const seen = upstream.requests[0].headers;
  assert.ok(seen['x-forwarded-for'], 'X-Forwarded-For present');
  assert.equal(seen.cookie, 'a=1; b=2');
  assert.equal(seen.host, `127.0.0.1:${gate.port}`, 'Host is passed through unchanged');

  await request(gate.port, { path: '/y', headers: { cookie: SESSION_COOKIE } });
  assert.equal(upstream.requests[1].headers.cookie, undefined, 'header dropped when only gate cookies');
});

test('WebSocket: echo works with a session, refused without', { timeout: 10000 }, async (t) => {
  const { upstream, gate } = await setup(t);
  const wsUrl = `ws://127.0.0.1:${gate.port}/ws`;

  const echoed = await new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { headers: { cookie: `${SESSION_COOKIE}; a=1` } });
    ws.onopen = () => ws.send('hello');
    ws.onmessage = (e) => { ws.close(); resolve(e.data); };
    ws.onerror = () => reject(new Error('ws error'));
  });
  assert.equal(echoed, 'hello');
  const up = upstream.requests.find((r) => r.upgrade);
  assert.equal(up.headers.cookie, 'a=1');
  assert.ok(up.headers['x-forwarded-for']);

  const before = upstream.hits;
  const outcome = await new Promise((resolve) => {
    const ws = new WebSocket(wsUrl);
    ws.onopen = () => { ws.close(); resolve('open'); };
    ws.onerror = () => resolve('refused');
  });
  assert.equal(outcome, 'refused');
  assert.equal(upstream.hits, before);
});

test('raw upgrade without a session gets HTTP 503', async (t) => {
  const { upstream, gate } = await setup(t);
  const status = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: gate.port, path: '/ws', agent: false,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13' },
    });
    req.on('response', (res) => { res.resume(); resolve(res.statusCode); });
    req.on('upgrade', (_res, socket) => { socket.destroy(); resolve(101); });
    req.on('error', reject);
    req.end();
  });
  assert.equal(status, 503);
  assert.equal(upstream.hits, 0);
});

/** Raw upgrade request; resolves with the HTTP status (101 when upgraded). */
function rawUpgrade(port, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: '/ws', agent: false,
      headers: {
        Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
        'Sec-WebSocket-Version': '13', ...headers,
      },
    });
    req.on('response', (res) => { res.resume(); resolve(res.statusCode); });
    req.on('upgrade', (_res, socket) => { socket.destroy(); resolve(101); });
    req.on('error', reject);
    req.end();
  });
}

test('hostile auth stubs fail closed on HTTP and upgrade, never crash', async (t) => {
  const hostile = [
    ['sessionUser getter throws', {
      get sessionUser() { throw new Error('getter boom'); },
      handle: async () => false,
    }],
    ['result with a throwing then getter', {
      sessionUser: () => ({ get then() { throw new Error('then boom'); } }),
      handle: async () => false,
    }],
  ];
  for (const [name, auth] of hostile) {
    const { upstream, gate } = await setup(t, {}, { auth });
    const res = await request(gate.port, { path: '/x', headers: { cookie: SESSION_COOKIE } });
    assert.equal(res.status, 503, name);
    assert.ok(res.body.includes(PAGE_MARKER), name);
    assert.equal(await rawUpgrade(gate.port, { cookie: SESSION_COOKIE }), 503, name);
    // Still serving after the upgrade attempt.
    assert.equal((await request(gate.port, { path: '/_gate/health' })).status, 200, name);
    assert.equal(upstream.hits, 0, name);
    assert.equal(gate.logs.length, 2, `${name}: one line per request: ${gate.logs.join(' | ')}`);
    assert.ok(gate.logs.every((l) => l.startsWith('gate: session check failed:')), name);
  }
});

test('a throwing WebSocket proxy fails closed with 503 and one log line', async (t) => {
  const { upstream, gate } = await setup(t, {}, {
    proxy: { web: () => { throw new Error('web boom'); }, ws: () => { throw new Error('ws boom'); } },
  });
  assert.equal(await rawUpgrade(gate.port, { cookie: SESSION_COOKIE }), 503);
  assert.equal((await request(gate.port, { path: '/_gate/health' })).status, 200);
  assert.deepEqual(gate.logs, ['gate: upgrade handler failed: ws boom']);
  assert.equal(upstream.hits, 0);
});

test('bypass paths are proxied without a session; traversal and near-misses are not', async (t) => {
  const { upstream, gate } = await setup(t, { BYPASS_PATHS: '/api/webhooks/*,/exact' });
  const ok = await request(gate.port, { method: 'POST', path: '/api/webhooks/stripe', body: '{}' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body, 'UPSTREAM POST /api/webhooks/stripe');
  assert.equal((await request(gate.port, { path: '/exact' })).status, 200);
  assert.equal(upstream.hits, 2);
  for (const path of [
    '/api/webhooks/../admin',
    '/api/webhooks/%2e%2e/admin',
    '/api/webhooks/..%2fadmin',
    '/api/webhooksX',
    '/api/webhooks',
    '/exact/more',
    '/api/webhooks/%zz',
    '/api/webhooks/..;/admin',
    '/api/webhooks/a;b',
    '/api/webhooks/%3b',
    '/api/webhooks/%252e%252e/admin',
    '/api/webhooks/%25',
    '/api/webhooks/a\\b',
    '/api/webhooks/%5cadmin',
  ]) {
    const res = await request(gate.port, { path });
    assert.equal(res.status, 503, path);
  }
  assert.equal(upstream.hits, 2);
});

test('paths refused for bypass still go through the normal session check', async (t) => {
  const { upstream, gate } = await setup(t, { BYPASS_PATHS: '/hooks/*' });
  for (const path of ['/hooks/..;/admin', '/hooks/%252e%252e/admin', '/hooks/a\\b']) {
    assert.equal((await request(gate.port, { path })).status, 503, `${path} without a session`);
    const res = await request(gate.port, { path, headers: { cookie: SESSION_COOKIE } });
    assert.equal(res.status, 200, `${path} with a session`);
  }
  assert.equal(upstream.hits, 3);
});

test('GATE_ROUTES: known host proxied with session, unknown host never', async (t) => {
  const upstream = await startUpstream();
  t.after(() => upstream.close());
  const gate = await startGate({ GATE_ROUTES: `app.test=${upstream.url}` });
  t.after(() => gate.close());

  const ok = await request(gate.port, { path: '/r', headers: { host: 'APP.test:8443', cookie: SESSION_COOKIE } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body, 'UPSTREAM GET /r');
  assert.equal(upstream.requests[0].headers.host, 'APP.test:8443');

  const other = await request(gate.port, { path: '/r', headers: { host: 'other.test', cookie: SESSION_COOKIE } });
  assert.equal(other.status, 503);
  assert.ok(other.body.includes(PAGE_MARKER));
  assert.ok(!other.body.includes('/_gate/login'), 'no login link for a host without a target');
  assert.equal(upstream.hits, 1);
});

test('GATE_ENABLED=false proxies everything without a session; health still answers', async (t) => {
  const { upstream, gate } = await setup(t, { GATE_ENABLED: 'false' });
  assert.equal((await request(gate.port, { path: '/admin' })).body, 'UPSTREAM GET /admin');
  assert.equal((await request(gate.port, { path: '/_gate/login' })).body, 'UPSTREAM GET /_gate/login');
  const health = await request(gate.port, { path: '/_gate/health' });
  assert.equal(health.status, 200);
  assert.equal(health.body, 'ok');
  assert.equal(upstream.hits, 2);

  const echoed = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${gate.port}/ws`);
    ws.onopen = () => ws.send('open-gate');
    ws.onmessage = (e) => { ws.close(); resolve(e.data); };
    ws.onerror = () => reject(new Error('ws error'));
  });
  assert.equal(echoed, 'open-gate');
});

test('upstream down gives 502 and the gate keeps running', async (t) => {
  const port = await deadPort();
  const gate = await startGate({ UPSTREAM_URL: `http://127.0.0.1:${port}` });
  t.after(() => gate.close());
  const res = await request(gate.port, { path: '/x', headers: { cookie: SESSION_COOKIE } });
  assert.equal(res.status, 502);
  assert.match(res.headers['content-type'], /^text\/plain/);
  assert.ok(res.body.length > 0 && res.body.length < 300);

  const refused = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${gate.port}/ws`, { headers: { cookie: SESSION_COOKIE } });
    ws.onopen = () => { ws.close(); resolve('open'); };
    ws.onerror = () => resolve('refused');
  });
  assert.equal(refused, 'refused');
  assert.equal((await request(gate.port, { path: '/_gate/health' })).status, 200);
  assert.equal(gate.logs.length, 2);
  assert.match(gate.logs[0], /^gate: upstream request failed: .*ECONNREFUSED/);
  assert.match(gate.logs[1], /^gate: upstream websocket failed: .*ECONNREFUSED/);
  assert.ok(gate.logs.every((l) => !l.includes('valid-session')), 'no cookie data logged');
});

test('a 20 MB upload streams through intact', async (t) => {
  const { gate } = await setup(t);
  const body = randomBytes(20 * 1024 * 1024);
  const res = await request(gate.port, {
    method: 'POST',
    path: '/upload',
    headers: { cookie: SESSION_COOKIE, 'content-type': 'application/octet-stream', 'content-length': body.length },
    body,
  });
  assert.equal(res.status, 200);
  const got = JSON.parse(res.body);
  assert.equal(got.bytes, body.length);
  assert.equal(got.sha256, createHash('sha256').update(body).digest('hex'));
});

test('SSE: the first event arrives before the upstream ends the response', { timeout: 10000 }, async (t) => {
  const { upstream, gate } = await setup(t);
  const result = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: gate.port, path: '/sse', agent: false,
      headers: { cookie: SESSION_COOKIE, accept: 'text/event-stream' },
    }, (res) => {
      let text = '';
      let first = null;
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        text += chunk;
        if (first === null && text.includes('data: one')) {
          first = text;
          upstream.endSse();
        }
      });
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], first, text }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(result.status, 200);
  assert.equal(result.type, 'text/event-stream');
  assert.ok(result.first !== null && !result.first.includes('data: two'), 'first chunk arrived alone');
  assert.ok(result.text.includes('data: two'));
});

// ---- slow readers ----

const IDLE_MS = 300;

/** Raw keep-alive client: send() writes, waitFor(text) resolves once it was received. */
function rawClient(port) {
  const socket = net.connect(port, '127.0.0.1');
  let received = '';
  let closed = false;
  const waiters = [];
  const check = () => {
    for (const w of [...waiters]) {
      if (received.includes(w.text) || (closed && w.text === null)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve();
      } else if (closed) {
        waiters.splice(waiters.indexOf(w), 1);
        w.reject(new Error(`socket closed before ${JSON.stringify(w.text)} arrived`));
      }
    }
  };
  socket.setEncoding('utf8');
  socket.on('data', (d) => { received += d; check(); });
  socket.on('error', () => {});
  socket.on('close', () => { closed = true; check(); });
  return {
    send: (text) => socket.write(text),
    waitFor: (text) => new Promise((resolve, reject) => { waiters.push({ text, resolve, reject }); check(); }),
    get closed() { return closed; },
    get received() { return received; },
    destroy: () => socket.destroy(),
  };
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('a client that stops reading a gate-served asset is dropped after the idle timeout', { timeout: 20000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-theme-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(FIXTURE_THEME, dir, { recursive: true });
  writeFileSync(join(dir, 'assets', 'big.bin'), Buffer.alloc(48 * 1024 * 1024, 1));
  const { gate } = await setup(t, {}, { theme: loadTheme(dir), idleTimeoutMs: IDLE_MS });
  const serverClosed = new Promise((resolve) => {
    gate.server.once('connection', (s) => s.once('close', () => resolve(Date.now())));
  });
  const socket = net.connect(gate.port, '127.0.0.1');
  socket.on('error', () => {});
  t.after(() => socket.destroy());
  await new Promise((resolve) => socket.once('connect', resolve));
  socket.pause();
  const start = Date.now();
  socket.write('GET /_gate/assets/big.bin HTTP/1.1\r\nHost: a.test\r\n\r\n');
  const closedAt = await serverClosed;
  assert.ok(closedAt - start < 10000, `socket dropped (after ${closedAt - start} ms)`);
});

test('a slow but steadily reading client keeps its gate-served asset download', { timeout: 20000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-theme-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(FIXTURE_THEME, dir, { recursive: true });
  writeFileSync(join(dir, 'assets', 'big.bin'), Buffer.alloc(48 * 1024 * 1024, 1));
  const { gate } = await setup(t, {}, { theme: loadTheme(dir), idleTimeoutMs: IDLE_MS });
  const socket = net.connect(gate.port, '127.0.0.1');
  let closed = false;
  socket.on('error', () => {});
  socket.on('close', () => { closed = true; });
  t.after(() => socket.destroy());
  await new Promise((resolve) => socket.once('connect', resolve));
  socket.on('data', () => {});
  socket.write('GET /_gate/assets/big.bin HTTP/1.1\r\nHost: a.test\r\n\r\n');
  // Read in short bursts with pauses shorter than the idle limit, for well past it.
  for (let i = 0; i < 12; i++) {
    socket.pause();
    await delay(IDLE_MS / 2);
    socket.resume();
    await delay(10);
  }
  assert.equal(closed, false, 'download still running');
});

test('proxied streams stay open past the idle timeout: session, bypass, and after a gate response on the same socket', { timeout: 20000 }, async (t) => {
  const { upstream, gate } = await setup(t, { BYPASS_PATHS: '/sse' }, { idleTimeoutMs: IDLE_MS });
  const session = `Cookie: ${SESSION_COOKIE}\r\n`;
  // [cookie header, server keepAliveTimeout, send both requests in one write (pipelined)]
  const runs = [[session, 5000, false], ['', 5000, false], [session, 0, false], [session, 5000, true]];
  for (const [cookie, keepAlive, pipelined] of runs) {
    gate.server.keepAliveTimeout = keepAlive;
    const client = rawClient(gate.port);
    t.after(() => client.destroy());
    // A gate-served response first, on the same keep-alive connection.
    const asset = 'GET /_gate/assets/a.txt HTTP/1.1\r\nHost: a.test\r\n\r\n';
    const sse = `GET /sse HTTP/1.1\r\nHost: a.test\r\n${cookie}\r\n`;
    if (pipelined) {
      client.send(asset + sse);
    } else {
      client.send(asset);
      await client.waitFor('FIXTURE-ASSET');
      client.send(sse);
    }
    await client.waitFor('data: one');
    await delay(IDLE_MS * 3);
    assert.equal(client.closed, false, `still open while the upstream is silent (keepAliveTimeout ${keepAlive}, pipelined ${pipelined})`);
    upstream.endSse();
    await client.waitFor('data: two');
  }
  assert.equal(upstream.requests.filter((r) => r.url === '/sse').length, runs.length);
});

/**
 * Proxy stub that answers in-process and keeps the client connection alive
 * (the throwaway upstream answers `connection: close`, which would end the
 * connection before a later pipelined request). `/sse` writes one event and
 * stays open until `endSse()`; anything else answers `PROXIED <url>`.
 */
function keepAliveProxy() {
  const open = [];
  return {
    web(req, res) {
      req.resume();
      if (splitPath(req.url) === '/sse') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Transfer-Encoding': 'chunked' });
        res.write('data: one\n\n');
        open.push(res);
        return;
      }
      const body = `PROXIED ${req.url}`;
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
    },
    ws(_req, socket) { socket.destroy(); },
    endSse() { for (const res of open.splice(0)) res.end('data: two\n\n'); },
  };
}

function splitPath(url) {
  const q = url.indexOf('?');
  return q === -1 ? url : url.slice(0, q);
}

test('a gate page queued behind a proxied response leaves no idle limit for a later proxied stream', { timeout: 20000 }, async (t) => {
  const proxy = keepAliveProxy();
  const { gate } = await setup(t, {}, { proxy, idleTimeoutMs: IDLE_MS });
  const cookie = `Cookie: ${SESSION_COOKIE}\r\n`;
  const x = `GET /x HTTP/1.1\r\nHost: a.test\r\n${cookie}\r\n`;
  const page = 'GET / HTTP/1.1\r\nHost: a.test\r\n\r\n';
  const sse = `GET /sse HTTP/1.1\r\nHost: a.test\r\n${cookie}\r\n`;
  // [keepAliveTimeout, send /sse in the same write as /x and the page]
  for (const [keepAlive, together] of [[5000, true], [0, true], [0, false], [5000, false]]) {
    gate.server.keepAliveTimeout = keepAlive;
    const client = rawClient(gate.port);
    t.after(() => client.destroy());
    if (together) {
      client.send(x + page + sse);
    } else {
      client.send(x + page);
      await delay(100);
      client.send(sse);
    }
    await client.waitFor('data: one');
    assert.ok(client.received.includes('PROXIED /x') && client.received.includes('FIXTURE-PAGE'));
    await delay(IDLE_MS * 4);
    assert.equal(client.closed, false, `stream still open (keepAliveTimeout ${keepAlive}, together ${together})`);
    proxy.endSse();
    await client.waitFor('data: two');
    client.destroy();
  }
});

/** setInterval/clearInterval pair that tracks live intervals. */
function trackedTimers() {
  const live = new Set();
  return {
    live,
    setInterval(fn, ms) {
      const id = setInterval(fn, ms);
      live.add(id);
      return id;
    },
    clearInterval(id) {
      live.delete(id);
      clearInterval(id);
    },
  };
}

async function bigAssetTheme(t) {
  const dir = mkdtempSync(join(tmpdir(), 'gate-theme-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(FIXTURE_THEME, dir, { recursive: true });
  writeFileSync(join(dir, 'assets', 'big.bin'), Buffer.alloc(48 * 1024 * 1024, 1));
  return loadTheme(dir);
}

/** Waits until `check()` is true or `ms` passed; returns the last result. */
async function eventually(check, ms = 3000) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await delay(20);
  return check();
}

test('no idle timer outlives a connection that closes while a gate response is queued', { timeout: 20000 }, async (t) => {
  const timers = trackedTimers();
  const proxy = keepAliveProxy();
  const { gate } = await setup(t, {}, { theme: await bigAssetTheme(t), proxy, timers, idleTimeoutMs: IDLE_MS });
  const page = 'GET / HTTP/1.1\r\nHost: a.test\r\n\r\n';
  const variants = [
    // [name, head request, how the connection ends]
    ['client closes behind a big asset', 'GET /_gate/assets/big.bin HTTP/1.1\r\nHost: a.test\r\n\r\n', 'client'],
    ['gate idle drop of the head asset', 'GET /_gate/assets/big.bin HTTP/1.1\r\nHost: a.test\r\n\r\n', 'idle'],
    ['client closes behind a proxied stream', `GET /sse HTTP/1.1\r\nHost: a.test\r\nCookie: ${SESSION_COOKIE}\r\n\r\n`, 'client'],
  ];
  for (const [name, head, end] of variants) {
    const serverClosed = new Promise((resolve) => {
      gate.server.once('connection', (s) => s.once('close', resolve));
    });
    const socket = net.connect(gate.port, '127.0.0.1');
    socket.on('error', () => {});
    t.after(() => socket.destroy());
    await new Promise((resolve) => socket.once('connect', resolve));
    socket.pause();
    socket.write(head + page);
    if (end === 'client') {
      await delay(30);
      socket.destroy();
    }
    await serverClosed;
    assert.ok(await eventually(() => timers.live.size === 0), `${name}: ${timers.live.size} interval(s) still live`);
  }
  proxy.endSse();
});

test('a gate response that was queued still gets the idle limit once it owns the socket', { timeout: 20000 }, async (t) => {
  const timers = trackedTimers();
  const { gate } = await setup(t, {}, { theme: await bigAssetTheme(t), timers, idleTimeoutMs: IDLE_MS });
  const serverClosed = new Promise((resolve) => {
    gate.server.once('connection', (s) => s.once('close', resolve));
  });
  const socket = net.connect(gate.port, '127.0.0.1');
  socket.on('error', () => {});
  t.after(() => socket.destroy());
  await new Promise((resolve) => socket.once('connect', resolve));
  socket.pause();
  socket.write('GET /_gate/assets/a.txt HTTP/1.1\r\nHost: a.test\r\n\r\n'
    + 'GET /_gate/assets/big.bin HTTP/1.1\r\nHost: a.test\r\n\r\n');
  await serverClosed;
  assert.ok(await eventually(() => timers.live.size === 0), `${timers.live.size} interval(s) still live`);
});

// ---- forwarded headers ----

const FWD = ['x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host', 'x-forwarded-port'];
const pickFwd = (headers) => Object.fromEntries(FWD.map((h) => [h, headers[h]]));

test('TRUST_PROXY_HOPS > 0: X-Forwarded-Proto/Host/Port pass through as single values, XFF gets the peer appended', async (t) => {
  const { upstream, gate } = await setup(t, { TRUST_PROXY_HOPS: '1' });
  const incoming = {
    'x-forwarded-for': '203.0.113.7',
    'x-forwarded-proto': 'https',
    'x-forwarded-host': 'app.example.test',
    'x-forwarded-port': '443',
  };
  await request(gate.port, { path: '/x', headers: { cookie: SESSION_COOKIE, ...incoming } });
  assert.equal(await rawUpgrade(gate.port, { cookie: SESSION_COOKIE, ...incoming }), 101);
  const expected = { ...incoming, 'x-forwarded-for': '203.0.113.7, 127.0.0.1' };
  assert.deepEqual(pickFwd(upstream.requests.find((r) => !r.upgrade).headers), expected);
  assert.deepEqual(pickFwd(upstream.requests.find((r) => r.upgrade).headers), expected);
});

test('TRUST_PROXY_HOPS > 0 without incoming forwarded headers: the gate fills in its own view', async (t) => {
  const { upstream, gate } = await setup(t, { TRUST_PROXY_HOPS: '1' });
  await request(gate.port, { path: '/x', headers: { cookie: SESSION_COOKIE, host: 'app.example.test:8080' } });
  assert.deepEqual(pickFwd(upstream.requests[0].headers), {
    'x-forwarded-for': '127.0.0.1',
    'x-forwarded-proto': 'http',
    'x-forwarded-host': 'app.example.test:8080',
    'x-forwarded-port': '8080',
  });
});

test('TRUST_PROXY_HOPS = 0: client-supplied Proto/Host/Port are replaced by the gate\'s own view', async (t) => {
  const { upstream, gate } = await setup(t, { TRUST_PROXY_HOPS: '0' });
  const spoofed = {
    host: 'app.example.test',
    'x-forwarded-for': '6.6.6.6',
    'x-forwarded-proto': 'https',
    'x-forwarded-host': 'evil.test',
    'x-forwarded-port': '8443',
  };
  await request(gate.port, { path: '/x', headers: { cookie: SESSION_COOKIE, ...spoofed } });
  assert.equal(await rawUpgrade(gate.port, { cookie: SESSION_COOKIE, ...spoofed }), 101);
  const expected = {
    'x-forwarded-for': '6.6.6.6, 127.0.0.1',
    'x-forwarded-proto': 'http',
    'x-forwarded-host': 'app.example.test',
    'x-forwarded-port': '80',
  };
  assert.deepEqual(pickFwd(upstream.requests.find((r) => !r.upgrade).headers), expected);
  assert.deepEqual(pickFwd(upstream.requests.find((r) => r.upgrade).headers), expected);
});

// ---- security headers ----

function assertPageHeaders(res, what) {
  assert.equal(res.headers['x-frame-options'], 'DENY', what);
  assert.equal(res.headers['x-content-type-options'], 'nosniff', what);
}

test('gate pages and assets carry X-Frame-Options / nosniff; proxied responses never do', async (t) => {
  const { gate } = await setup(t);
  assertPageHeaders(await request(gate.port, { path: '/' }), 'maintenance page');
  assertPageHeaders(await request(gate.port, { method: 'HEAD', path: '/' }), 'maintenance page HEAD');
  const asset = await request(gate.port, { path: '/_gate/assets/a.txt' });
  assert.equal(asset.headers['x-content-type-options'], 'nosniff', 'asset');
  const proxied = await request(gate.port, { path: '/x', headers: { cookie: SESSION_COOKIE } });
  assert.equal(proxied.body, 'UPSTREAM GET /x');
  assert.equal(proxied.headers['x-frame-options'], undefined);
  assert.equal(proxied.headers['x-content-type-options'], undefined);
});

// ---- WebSocket routing ----

test('WebSocket upgrade on a bypass path is proxied without a session', async (t) => {
  const { upstream, gate } = await setup(t, { BYPASS_PATHS: '/ws' });
  assert.equal(await rawUpgrade(gate.port), 101);
  assert.equal(upstream.requests.filter((r) => r.upgrade).length, 1);
});

test('WebSocket upgrade for a host missing from GATE_ROUTES is refused even with a session', async (t) => {
  const upstream = await startUpstream();
  t.after(() => upstream.close());
  const gate = await startGate({ GATE_ROUTES: `app.test=${upstream.url}`, BYPASS_PATHS: '/ws' });
  t.after(() => gate.close());
  assert.equal(await rawUpgrade(gate.port, { host: 'other.test', cookie: SESSION_COOKIE }), 503);
  assert.equal(await rawUpgrade(gate.port, { host: 'app.test', cookie: SESSION_COOKIE }), 101);
  assert.equal(upstream.requests.filter((r) => r.upgrade).length, 1);
});
