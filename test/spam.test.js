import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { sign } from '../src/tokens.js';
import { createLimiter } from '../src/ratelimit.js';
import { checkSubmission, formToken, FORM_LIMIT, SITEVERIFY_URL } from '../src/spam.js';

const SECRET = 'spam-test-secret-spam-test-secret-0123';
const NOW = Date.UTC(2026, 11, 12, 12);
const IP = '203.0.113.9';

function config(env = {}) {
  return loadConfig({ SESSION_SECRET: SECRET, ...env });
}

const TURNSTILE = { TURNSTILE_SITE_KEY: 'site-key', TURNSTILE_SECRET_KEY: 'secret-key' };

function fields(overrides = {}) {
  return {
    name: 'Şükrü',
    email: 'sukru@example.com',
    message: 'Merhaba',
    website: '',
    ts: formToken(NOW - 10000, SECRET),
    'cf-turnstile-response': '',
    ...overrides,
  };
}

/** Limiter on a fixed clock at NOW. */
function limiter() {
  return createLimiter({ ...FORM_LIMIT, now: () => NOW });
}

/** fetch stub recording calls; `reply` is the JSON body or an Error to throw. */
function fakeFetch(reply) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    if (reply instanceof Error) throw reply;
    return { ok: true, json: async () => reply };
  };
  fn.calls = calls;
  return fn;
}

function check(f, deps = {}, ip = IP) {
  return checkSubmission({ fields: f, ip, now: NOW }, { config: config(), limiter: limiter(), ...deps });
}

test('FORM_LIMIT is 3 per hour', () => {
  assert.deepEqual({ ...FORM_LIMIT }, { max: 3, windowMs: 3600000 });
});

test('a valid submission passes', async () => {
  assert.deepEqual(await check(fields()), { ok: true });
});

test('invalid fields are rejected first', async () => {
  const cases = [
    { name: '' },
    { name: '   ' },
    { name: 'x'.repeat(101) },
    { email: 'not-an-email' },
    { email: 'a b@example.com' },
    { email: `${'a'.repeat(250)}@x.co` },
    { message: '' },
    { message: 'x'.repeat(5001) },
    { name: undefined },
  ];
  for (const c of cases) {
    // Honeypot filled and timing broken too: invalid still wins.
    const r = await check(fields({ ...c, website: 'spam', ts: 'garbage' }));
    assert.deepEqual(r, { ok: false, layer: 'invalid' }, JSON.stringify(c));
  }
  assert.deepEqual(await check(fields({ name: 'x'.repeat(100), message: 'ğ'.repeat(5000) })), { ok: true });
});

test('honeypot filled -> honeypot, before timing', async () => {
  assert.deepEqual(await check(fields({ website: 'http://spam', ts: 'garbage' })), { ok: false, layer: 'honeypot' });
});

test('timing: too fast, forged, too old, future, missing', async () => {
  const bad = [
    formToken(NOW - 1000, SECRET),
    formToken(NOW - 10000, 'another-secret-another-secret-another-'),
    sign({ u: 'osman', exp: NOW + 10000 }, SECRET),
    // Right timestamp, but no purpose or the session cookie's purpose.
    sign({ ft: NOW - 10000 }, SECRET),
    sign({ p: 'session', ft: NOW - 10000 }, SECRET),
    formToken(NOW - 25 * 3600000, SECRET),
    formToken(NOW + 60000, SECRET),
    '',
    'garbage',
  ];
  for (const ts of bad) {
    assert.deepEqual(await check(fields({ ts })), { ok: false, layer: 'timing' }, ts);
  }
  assert.deepEqual(await check(fields({ ts: formToken(NOW - 3000, SECRET) })), { ok: true });
  assert.deepEqual(await check(fields({ ts: formToken(NOW - 24 * 3600000, SECRET) })), { ok: true });
});

test('timing uses deps.secret when given and fails closed without any secret', async () => {
  const noSecret = loadConfig({});
  const ts = formToken(NOW - 10000, 'fallback-secret');
  assert.deepEqual(
    await checkSubmission({ fields: fields({ ts }), ip: IP, now: NOW }, { config: noSecret, limiter: limiter() }),
    { ok: false, layer: 'timing' },
  );
  assert.deepEqual(
    await checkSubmission({ fields: fields({ ts }), ip: IP, now: NOW },
      { config: noSecret, limiter: limiter(), secret: 'fallback-secret' }),
    { ok: true },
  );
});

test('turnstile configured: missing token fails without calling fetch', async () => {
  const fetchImpl = fakeFetch({ success: true });
  const r = await check(fields(), { config: config(TURNSTILE), fetchImpl });
  assert.deepEqual(r, { ok: false, layer: 'turnstile' });
  assert.equal(fetchImpl.calls.length, 0);
});

test('turnstile configured: success posts secret, response and remoteip', async () => {
  const fetchImpl = fakeFetch({ success: true });
  const r = await check(fields({ 'cf-turnstile-response': 'tok' }), { config: config(TURNSTILE), fetchImpl });
  assert.deepEqual(r, { ok: true });
  assert.equal(fetchImpl.calls.length, 1);
  const { url, init } = fetchImpl.calls[0];
  assert.equal(url, SITEVERIFY_URL);
  assert.equal(SITEVERIFY_URL, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
  assert.equal(init.method, 'POST');
  const body = new URLSearchParams(String(init.body));
  assert.equal(body.get('secret'), 'secret-key');
  assert.equal(body.get('response'), 'tok');
  assert.equal(body.get('remoteip'), IP);
});

test('turnstile configured: success:false and network error both fail', async () => {
  for (const reply of [{ success: false }, {}, new Error('network down')]) {
    const r = await check(fields({ 'cf-turnstile-response': 'tok' }),
      { config: config(TURNSTILE), fetchImpl: fakeFetch(reply) });
    assert.deepEqual(r, { ok: false, layer: 'turnstile' });
  }
});

test('turnstile not configured is skipped', async () => {
  const fetchImpl = fakeFetch({ success: false });
  assert.deepEqual(await check(fields(), { fetchImpl }), { ok: true });
  assert.equal(fetchImpl.calls.length, 0);
});

test('turnstile runs after timing', async () => {
  const fetchImpl = fakeFetch({ success: true });
  const r = await check(fields({ ts: 'garbage' }), { config: config(TURNSTILE), fetchImpl });
  assert.deepEqual(r, { ok: false, layer: 'timing' });
  assert.equal(fetchImpl.calls.length, 0);
});

test('fourth valid submission within an hour -> rate; other IPs unaffected', async () => {
  const lim = limiter();
  for (let i = 0; i < 3; i++) assert.deepEqual(await check(fields(), { limiter: lim }), { ok: true });
  assert.deepEqual(await check(fields(), { limiter: lim }), { ok: false, layer: 'rate' });
  assert.deepEqual(await check(fields(), { limiter: lim }, '198.51.100.1'), { ok: true });
});

test('rejected submissions do not consume the rate budget', async () => {
  const lim = limiter();
  for (let i = 0; i < 5; i++) {
    assert.equal((await check(fields({ website: 'x' }), { limiter: lim })).layer, 'honeypot');
    assert.equal((await check(fields({ ts: 'bad' }), { limiter: lim })).layer, 'timing');
    assert.equal((await check(fields({ email: 'bad' }), { limiter: lim })).layer, 'invalid');
  }
  assert.equal(lim.count(IP), 0);
  for (let i = 0; i < 3; i++) assert.deepEqual(await check(fields(), { limiter: lim }), { ok: true });
});
