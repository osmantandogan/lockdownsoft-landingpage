import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { loadTheme } from '../src/theme.js';
import { hashPassword, verifyPassword } from '../src/passwords.js';
import { sign } from '../src/tokens.js';
import { createLimiter } from '../src/ratelimit.js';
import { createAuth } from '../src/auth.js';
import { FIXTURE_THEME, PAGE_MARKER, startUpstream, startGate, request } from './helpers.js';

const SECRET = 'auth-test-secret-auth-test-secret-0123';
const PASSWORD = 'doğru şifre';
const DAY_MS = 86400000;
const MIN_MS = 60000;
// scrypt is slow: hash once per file.
const OSMAN_HASH = await hashPassword(PASSWORD);
const USERS = `osman:${OSMAN_HASH}`;

/** Mutable injected clock. */
function clock(start = Date.UTC(2026, 11, 12, 12)) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  return now;
}

/**
 * Upstream + gate wired with the real auth module. `env` is merged over the
 * users and secret; `opts` = {now, umami, limiter, noUmami, verify, log}.
 */
async function setup(t, env = {}, opts = {}) {
  const upstream = await startUpstream();
  t.after(() => upstream.close());
  const fullEnv = {
    UPSTREAM_URL: upstream.url,
    GATE_USERS: USERS,
    SESSION_SECRET: SECRET,
    THEME_DIR: FIXTURE_THEME,
    ...env,
  };
  for (const [k, v] of Object.entries(fullEnv)) if (v === undefined) delete fullEnv[k];
  const config = loadConfig(fullEnv);
  const now = opts.now ?? clock();
  const events = [];
  const umami = opts.noUmami ? undefined : { track: (...args) => { events.push(args); } };
  const authDeps = { theme: loadTheme(FIXTURE_THEME), now };
  if (umami) authDeps.umami = umami;
  if (opts.limiter) authDeps.limiter = opts.limiter;
  if (opts.verify) authDeps.verify = opts.verify;
  authDeps.log = opts.log ?? (() => {});
  const auth = createAuth(config, authDeps);
  const gate = await startGate(fullEnv, { auth });
  t.after(() => gate.close());
  return { upstream, gate, config, now, events, auth };
}

function form(fields) {
  return new URLSearchParams(fields).toString();
}

function login(port, fields, headers = {}) {
  const body = form(fields);
  return request(port, {
    method: 'POST',
    path: '/_gate/login',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(body), ...headers },
    body,
  });
}

function sessionCookie(res) {
  const raw = res.headers['set-cookie'] ?? [];
  const line = raw.find((c) => c.startsWith('gate_session='));
  assert.ok(line, 'gate_session cookie set');
  return { line, pair: line.split(';')[0] };
}

/** True when a hash has a 16-byte salt and a 32-byte key. */
function verifyHashShape(hash) {
  const [, salt, key] = hash.split('.');
  return Buffer.from(salt, 'base64url').length === 16 && Buffer.from(key, 'base64url').length === 32;
}

function attrs(line) {
  return line.split(';').slice(1).map((s) => s.trim());
}

// ---- login page ----

test('GET /_gate/login renders the login page with no-store', async (t) => {
  const { gate } = await setup(t);
  const res = await request(gate.port, { path: '/_gate/login?lang=en' });
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.match(res.headers['content-type'], /^text\/html/);
  assert.ok(res.body.includes('<!-- FIXTURE-LOGIN -->'));
  assert.ok(res.body.includes('<h1>Log in</h1>'), 'texts of the chosen language are rendered');
  assert.ok(!res.body.includes('LOGIN-ERROR'), 'no error on a fresh page');
});

test('?lang= on the login page sets gate_lang and renders that language, like the maintenance page', async (t) => {
  const { gate } = await setup(t, { COOKIE_DOMAIN: '.example.test' });
  for (const value of ['en', 'EN', '%20En%20']) {
    const res = await request(gate.port, { path: `/_gate/login?lang=${value}` });
    assert.equal(res.status, 200);
    assert.ok(res.body.includes('<h1>Log in</h1>'), `value: ${value}`);
    const cookie = (res.headers['set-cookie'] ?? []).find((c) => c.startsWith('gate_lang='));
    assert.ok(cookie, `gate_lang cookie set for ${value}`);
    assert.deepEqual(attrs(cookie).sort(),
      ['Domain=.example.test', 'Max-Age=31536000', 'Path=/', 'SameSite=Lax', 'Secure'].sort());
    assert.match(cookie, /^gate_lang=en;/);
  }
  const tr = await request(gate.port, { path: '/_gate/login?lang=tr' });
  assert.ok(tr.body.includes('<h1>Giriş</h1>'));
  assert.ok((tr.headers['set-cookie'] ?? []).some((c) => c.startsWith('gate_lang=tr;')));
  const plain = await request(gate.port, { path: '/_gate/login' });
  assert.equal(plain.headers['set-cookie'], undefined, 'no cookie without ?lang=');
});

test('GET /_gate/login when already logged in redirects to /', async (t) => {
  const { gate } = await setup(t);
  const { pair } = sessionCookie(await login(gate.port, { username: 'osman', password: PASSWORD }));
  const res = await request(gate.port, { path: '/_gate/login', headers: { cookie: pair } });
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, '/');
});

test('login routes are 404 when no users are configured', async (t) => {
  const { gate } = await setup(t, { UPSTREAM_URL: undefined, GATE_USERS: undefined });
  assert.equal((await request(gate.port, { path: '/_gate/login' })).status, 404);
  assert.equal((await login(gate.port, { username: 'osman', password: PASSWORD })).status, 404);
});

test('other methods on /_gate/login are rejected with 405', async (t) => {
  const { gate } = await setup(t);
  const res = await request(gate.port, { method: 'PUT', path: '/_gate/login' });
  assert.equal(res.status, 405);
});

// ---- successful login ----

test('correct login sets the session cookie with every attribute and then reaches the upstream', async (t) => {
  const { gate, upstream, events } = await setup(t);
  const res = await login(gate.port, { username: 'osman', password: PASSWORD });
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, '/');
  const { line, pair } = sessionCookie(res);
  const a = attrs(line);
  for (const want of ['HttpOnly', 'SameSite=Lax', 'Path=/', `Max-Age=${7 * 86400}`, 'Secure']) {
    assert.ok(a.includes(want), `cookie has ${want}: ${line}`);
  }
  assert.ok(!a.some((x) => x.startsWith('Domain=')), 'no Domain without COOKIE_DOMAIN');

  const page = await request(gate.port, { path: '/dashboard', headers: { cookie: pair } });
  assert.equal(page.status, 200);
  assert.equal(page.body, 'UPSTREAM GET /dashboard');
  assert.equal(upstream.hits, 1);
  assert.deepEqual(events.map((e) => e[1]), ['login_ok']);
  assert.equal(events[0].length, 2, 'no data argument, so no username reaches umami');
});

test('cookie honours COOKIE_DOMAIN, INSECURE_COOKIES and SESSION_DAYS', async (t) => {
  const { gate } = await setup(t, { COOKIE_DOMAIN: '.example.test', INSECURE_COOKIES: 'true', SESSION_DAYS: '2' });
  const { line } = sessionCookie(await login(gate.port, { username: 'osman', password: PASSWORD }));
  const a = attrs(line);
  assert.ok(a.includes('Domain=.example.test'), line);
  assert.ok(!a.includes('Secure'), line);
  assert.ok(a.includes(`Max-Age=${2 * 86400}`), line);
});

test('without an upstream a successful login redirects to the submissions list', async (t) => {
  const { gate } = await setup(t, { UPSTREAM_URL: undefined });
  const res = await login(gate.port, { username: 'osman', password: PASSWORD });
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, '/_gate/submissions');
});

test('content-type with a charset parameter is accepted', async (t) => {
  const { gate } = await setup(t);
  const res = await login(gate.port, { username: 'osman', password: PASSWORD },
    { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' });
  assert.equal(res.status, 303);
});

// ---- failed login and lockout ----

test('wrong password gives 401 with login_error=invalid rendered', async (t) => {
  const { gate, upstream, events } = await setup(t);
  const res = await login(gate.port, { username: 'osman', password: 'wrong' });
  assert.equal(res.status, 401);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.ok(res.body.includes('data-error="invalid"'));
  assert.equal(res.headers['set-cookie'], undefined);
  assert.equal(upstream.hits, 0);
  assert.deepEqual(events.map((e) => e[1]), ['login_failed']);
});

test('unknown user gives the same 401 as a wrong password', async (t) => {
  const { gate } = await setup(t);
  const res = await login(gate.port, { username: 'nobody', password: PASSWORD });
  assert.equal(res.status, 401);
  assert.ok(res.body.includes('data-error="invalid"'));
});

test('missing fields give 401', async (t) => {
  const { gate } = await setup(t);
  assert.equal((await login(gate.port, {})).status, 401);
});

test('5 failures lock the IP: correct password then gets 429, until 15 minutes pass', async (t) => {
  const now = clock();
  const limiter = createLimiter({ max: 5, windowMs: 15 * MIN_MS, now });
  const { gate, events } = await setup(t, {}, { now, limiter });
  for (let i = 0; i < 5; i++) {
    assert.equal((await login(gate.port, { username: 'osman', password: `wrong${i}` })).status, 401);
  }
  const locked = await login(gate.port, { username: 'osman', password: PASSWORD });
  assert.equal(locked.status, 429);
  assert.equal(locked.headers['retry-after'], '900', 'Retry-After: the 15-minute window in seconds');
  assert.ok(locked.body.includes('data-error="locked"'));
  assert.equal(locked.headers['set-cookie'], undefined);

  now.advance(14 * MIN_MS);
  assert.equal((await login(gate.port, { username: 'osman', password: PASSWORD })).status, 429, 'still locked');

  now.advance(MIN_MS + 1);
  const ok = await login(gate.port, { username: 'osman', password: PASSWORD });
  assert.equal(ok.status, 303);
  sessionCookie(ok);
  assert.deepEqual(events.map((e) => e[1]),
    ['login_failed', 'login_failed', 'login_failed', 'login_failed', 'login_failed', 'login_locked', 'login_locked', 'login_ok']);
});

test('default limiter locks after 5 failures', async (t) => {
  const { gate } = await setup(t);
  for (let i = 0; i < 5; i++) await login(gate.port, { username: 'osman', password: 'x' });
  assert.equal((await login(gate.port, { username: 'osman', password: PASSWORD })).status, 429);
});

test('a successful login resets the failure count', async (t) => {
  const { gate } = await setup(t);
  for (let i = 0; i < 4; i++) await login(gate.port, { username: 'osman', password: 'x' });
  assert.equal((await login(gate.port, { username: 'osman', password: PASSWORD })).status, 303);
  for (let i = 0; i < 4; i++) {
    assert.equal((await login(gate.port, { username: 'osman', password: 'x' })).status, 401);
  }
  assert.equal((await login(gate.port, { username: 'osman', password: PASSWORD })).status, 303);
});

// ---- request body ----

test('oversized login body gives 413', async (t) => {
  const { gate } = await setup(t);
  const res = await login(gate.port, { username: 'osman', password: 'x'.repeat(9000) });
  assert.equal(res.status, 413);
});

test('oversized chunked login body gives 413', async (t) => {
  const { gate } = await setup(t);
  const body = form({ username: 'osman', password: 'x'.repeat(9000) });
  const res = await request(gate.port, {
    method: 'POST',
    path: '/_gate/login',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'transfer-encoding': 'chunked' },
    body,
  });
  assert.equal(res.status, 413);
});

test('non-urlencoded login body gives 400', async (t) => {
  const { gate } = await setup(t);
  for (const ct of [undefined, 'application/json', 'multipart/form-data; boundary=x']) {
    const body = JSON.stringify({ username: 'osman', password: PASSWORD });
    const headers = ct === undefined ? {} : { 'content-type': ct };
    const res = await request(gate.port, { method: 'POST', path: '/_gate/login', headers, body });
    assert.equal(res.status, 400, `content-type ${ct}`);
  }
});

// ---- sessions ----

test('expired session token shows the maintenance page', async (t) => {
  const { gate, now, upstream } = await setup(t);
  const { pair } = sessionCookie(await login(gate.port, { username: 'osman', password: PASSWORD }));
  now.advance(7 * DAY_MS - 1);
  assert.equal((await request(gate.port, { path: '/', headers: { cookie: pair } })).status, 200);
  now.advance(1);
  const res = await request(gate.port, { path: '/', headers: { cookie: pair } });
  assert.equal(res.status, 503);
  assert.ok(res.body.includes(PAGE_MARKER));
  assert.equal(upstream.hits, 1);
});

test('token for a user removed from config shows the maintenance page', async (t) => {
  const { gate, now, upstream } = await setup(t);
  const token = sign({ p: 'session', u: 'ayse', exp: now() + DAY_MS }, SECRET);
  const res = await request(gate.port, { path: '/', headers: { cookie: `gate_session=${token}` } });
  assert.equal(res.status, 503);
  assert.ok(res.body.includes(PAGE_MARKER));
  assert.equal(upstream.hits, 0);
});

test('token signed with another secret or with a bad payload is rejected', async (t) => {
  const { gate, now, upstream } = await setup(t);
  const tokens = [
    sign({ p: 'session', u: 'osman', exp: now() + DAY_MS }, 'another-secret-another-secret-0123456'),
    sign({ p: 'session', u: 'osman' }, SECRET),
    sign({ p: 'session', u: 'osman', exp: String(now() + DAY_MS) }, SECRET),
    sign({ p: 'session', u: ['osman'], exp: now() + DAY_MS }, SECRET),
    sign({ p: 'session', u: 'toString', exp: now() + DAY_MS }, SECRET),
    // Right user and expiry, but no purpose or the form token's purpose.
    sign({ u: 'osman', exp: now() + DAY_MS }, SECRET),
    sign({ p: 'form', u: 'osman', exp: now() + DAY_MS }, SECRET),
    sign({ p: 'form', ft: now(), u: 'osman', exp: now() + DAY_MS }, SECRET),
  ];
  for (const token of tokens) {
    const res = await request(gate.port, { path: '/', headers: { cookie: `gate_session=${token}` } });
    assert.equal(res.status, 503);
  }
  assert.equal(upstream.hits, 0);
});

test('garbage cookie values give the maintenance page, never 500', async (t) => {
  const { gate, upstream } = await setup(t);
  const junk = Array.from({ length: 10 * 1024 }, (_, i) => 'abc.-_%=;'[i % 9]).join('');
  for (const cookie of ['gate_session=%%%', `gate_session=${junk}`, 'gate_session=', 'gate_session', `gate_session=a.b.c`, '=;;;=']) {
    const res = await request(gate.port, { path: '/', headers: { cookie } });
    assert.equal(res.status, 503, `cookie ${cookie.slice(0, 30)}`);
    assert.ok(res.body.includes(PAGE_MARKER));
  }
  assert.equal(upstream.hits, 0);
  assert.deepEqual(gate.logs, []);
});

test('session cookie is found among other cookies', async (t) => {
  const { gate } = await setup(t);
  const { pair } = sessionCookie(await login(gate.port, { username: 'osman', password: PASSWORD }));
  const res = await request(gate.port, { path: '/', headers: { cookie: `a=1; ${pair}; gate_lang=en` } });
  assert.equal(res.status, 200);
});

test('sessionUser is synchronous and returns the username or null', async (t) => {
  const { auth, now } = await setup(t);
  const token = sign({ p: 'session', u: 'osman', exp: now() + DAY_MS }, SECRET);
  assert.equal(auth.sessionUser({ headers: { cookie: `gate_session=${token}` } }), 'osman');
  assert.equal(auth.sessionUser({ headers: {} }), null);
  assert.equal(auth.sessionUser({}), null);
});

test('an unknown user costs exactly one real password verify, like a wrong password', async (t) => {
  const calls = [];
  const verify = (password, hash) => {
    calls.push(hash);
    return verifyPassword(password, hash);
  };
  const { gate } = await setup(t, {}, { verify });
  for (const username of ['osman', 'nobody']) {
    calls.length = 0;
    const res = await login(gate.port, { username, password: 'wrong' });
    assert.equal(res.status, 401, username);
    assert.equal(calls.length, 1, `${username}: one verify`);
    assert.match(calls[0], /^scrypt\./, `${username}: verified against a real hash`);
    assert.ok(verifyHashShape(calls[0]), `${username}: hash has full salt and key`);
  }
});

test('users configured without SESSION_SECRET: login is 404 and sessionUser is null', async (t) => {
  const { gate, auth, now } = await setup(t, { UPSTREAM_URL: undefined, SESSION_SECRET: undefined });
  assert.equal((await request(gate.port, { path: '/_gate/login' })).status, 404);
  assert.equal((await login(gate.port, { username: 'osman', password: PASSWORD })).status, 404);
  const token = sign({ p: 'session', u: 'osman', exp: now() + DAY_MS }, SECRET);
  assert.equal(auth.sessionUser({ headers: { cookie: `gate_session=${token}` } }), null);
});

// ---- logout ----

test('logout clears the cookie and redirects to /', async (t) => {
  const { gate } = await setup(t, { COOKIE_DOMAIN: '.example.test' });
  const { pair } = sessionCookie(await login(gate.port, { username: 'osman', password: PASSWORD }));
  const res = await request(gate.port, { path: '/_gate/logout', headers: { cookie: pair } });
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, '/');
  const { line } = sessionCookie(res);
  assert.ok(line.startsWith('gate_session=;'), line);
  const a = attrs(line);
  for (const want of ['Max-Age=0', 'Path=/', 'Domain=.example.test', 'HttpOnly', 'Secure', 'SameSite=Lax']) {
    assert.ok(a.includes(want), `cleared cookie has ${want}: ${line}`);
  }
});

// ---- umami ----

test('works without an umami dependency', async (t) => {
  const { gate } = await setup(t, {}, { noUmami: true });
  assert.equal((await login(gate.port, { username: 'osman', password: 'x' })).status, 401);
  assert.equal((await login(gate.port, { username: 'osman', password: PASSWORD })).status, 303);
});

test('a failing umami tracker does not break login', async (t) => {
  const env = { GATE_USERS: USERS, SESSION_SECRET: SECRET, THEME_DIR: FIXTURE_THEME };
  const config = loadConfig(env);
  for (const track of [() => { throw new Error('boom'); }, () => Promise.reject(new Error('boom'))]) {
    const auth = createAuth(config, { theme: loadTheme(FIXTURE_THEME), umami: { track } });
    const gate = await startGate(env, { auth });
    t.after(() => gate.close());
    assert.equal((await login(gate.port, { username: 'osman', password: PASSWORD })).status, 303);
    assert.equal((await login(gate.port, { username: 'osman', password: 'x' })).status, 401);
  }
});

test('handle returns false for paths that are not auth routes', async (t) => {
  const { auth } = await setup(t);
  assert.equal(await auth.handle({ method: 'GET', url: '/_gate/form', headers: {} }, {}), false);
  assert.equal(await auth.handle({ method: 'GET', url: '/_gate/loginx', headers: {} }, {}), false);
});

test('login without enough X-Forwarded-For entries warns once through the injected log', async (t) => {
  const logs = [];
  const { gate } = await setup(t, { TRUST_PROXY_HOPS: '2' }, { log: (l) => logs.push(l) });
  await login(gate.port, { username: 'osman', password: 'wrong' }, { 'x-forwarded-for': '198.51.100.1' });
  await login(gate.port, { username: 'osman', password: 'wrong' }, { 'x-forwarded-for': '198.51.100.2' });
  assert.equal(logs.length, 1);
  assert.match(logs[0], /TRUST_PROXY_HOPS/);
});

test('login page answers carry X-Frame-Options and nosniff', async (t) => {
  const { gate } = await setup(t);
  for (const res of [
    await request(gate.port, { path: '/_gate/login' }),
    await login(gate.port, { username: 'osman', password: 'wrong' }),
  ]) {
    assert.equal(res.headers['x-frame-options'], 'DENY', String(res.status));
    assert.equal(res.headers['x-content-type-options'], 'nosniff', String(res.status));
  }
});
