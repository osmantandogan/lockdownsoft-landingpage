import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { createUmami } from '../src/umami.js';

const UA = 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0';
const CONFIGURED = { UMAMI_URL: 'https://umami.example.com', UMAMI_WEBSITE_ID: 'site-123' };

/** Minimal request object as the server sees it. */
function fakeReq({ url = '/about?x=1', headers = {}, remoteAddress = '203.0.113.9' } = {}) {
  return {
    method: 'GET',
    url,
    headers: {
      host: 'Example.COM:443',
      'user-agent': UA,
      'accept-language': 'tr-TR,tr;q=0.9,en;q=0.8',
      referer: 'https://search.example.net/?q=x',
      // As added by the one trusted proxy in front.
      'x-forwarded-for': remoteAddress,
      ...headers,
    },
    socket: { remoteAddress },
  };
}

/** Fake fetch recording every call; resolves with `response` by default. */
function recorder(impl) {
  const calls = [];
  const fetchImpl = (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return impl ? impl(url, init) : Promise.resolve({ ok: true, status: 200, body: null });
  };
  return { calls, fetchImpl };
}

test('not configured: fetch is never called', () => {
  const { calls, fetchImpl } = recorder();
  const umami = createUmami(loadConfig({}), fetchImpl);
  umami.track(fakeReq());
  umami.track(fakeReq(), 'form_sent');
  assert.equal(calls.length, 0);
});

test('page view: one POST to /api/send with the visitor UA, IP and the payload fields', () => {
  const { calls, fetchImpl } = recorder();
  const umami = createUmami(loadConfig({ ...CONFIGURED, TRUST_PROXY_HOPS: '1' }), fetchImpl);
  const result = umami.track(fakeReq({ headers: { 'x-forwarded-for': '1.2.3.4, 198.51.100.7' } }));
  assert.equal(result, undefined, 'track returns synchronously with nothing');
  assert.equal(calls.length, 1);
  const { url, init, body } = calls[0];
  assert.equal(url, 'https://umami.example.com/api/send');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['Content-Type'], 'application/json');
  assert.equal(init.headers['User-Agent'], UA);
  assert.equal(init.headers['X-Forwarded-For'], '198.51.100.7', 'trusted client IP, not the spoofable left entry');
  assert.ok(init.signal instanceof AbortSignal, 'request has a timeout signal');
  assert.deepEqual(body, {
    type: 'event',
    payload: {
      website: 'site-123',
      hostname: 'example.com',
      url: '/about',
      language: 'tr-TR',
      referrer: 'https://search.example.net/',
    },
  });
});

test('trailing slash on UMAMI_URL does not double the slash', () => {
  const { calls, fetchImpl } = recorder();
  createUmami(loadConfig({ ...CONFIGURED, UMAMI_URL: 'https://umami.example.com/' }), fetchImpl).track(fakeReq());
  assert.equal(calls[0].url, 'https://umami.example.com/api/send');
});

test('named event carries name and data', () => {
  const { calls, fetchImpl } = recorder();
  const umami = createUmami(loadConfig(CONFIGURED), fetchImpl);
  umami.track(fakeReq(), 'spam_blocked', { layer: 'rate' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.payload.name, 'spam_blocked');
  assert.deepEqual(calls[0].body.payload.data, { layer: 'rate' });
  assert.equal(calls[0].body.payload.website, 'site-123');
});

test('named event without data has no data field', () => {
  const { calls, fetchImpl } = recorder();
  createUmami(loadConfig(CONFIGURED), fetchImpl).track(fakeReq(), 'form_sent');
  assert.equal(calls[0].body.payload.name, 'form_sent');
  assert.equal(Object.hasOwn(calls[0].body.payload, 'data'), false);
});

test('without a User-Agent nothing is sent (Umami would treat it as a bot)', () => {
  const { calls, fetchImpl } = recorder();
  const umami = createUmami(loadConfig(CONFIGURED), fetchImpl);
  umami.track(fakeReq({ headers: { 'user-agent': undefined } }));
  umami.track(fakeReq({ headers: { 'user-agent': '   ' } }));
  assert.equal(calls.length, 0);
});

test('absent language and referrer are left out; long values are cut', () => {
  const { calls, fetchImpl } = recorder();
  const umami = createUmami(loadConfig(CONFIGURED), fetchImpl);
  umami.track(fakeReq({ url: `/${'a'.repeat(2000)}`, headers: { 'accept-language': undefined, referer: undefined } }));
  const { payload } = calls[0].body;
  assert.equal(Object.hasOwn(payload, 'language'), false);
  assert.equal(Object.hasOwn(payload, 'referrer'), false);
  assert.ok(payload.url.length <= 500);
});

test('a rejecting fetch does not throw and is logged once per minute at most', async () => {
  let t = 0;
  const logs = [];
  const { calls, fetchImpl } = recorder(() => Promise.reject(new Error('connect ECONNREFUSED')));
  const umami = createUmami(loadConfig(CONFIGURED), fetchImpl, { log: (l) => logs.push(l), now: () => t });
  umami.track(fakeReq());
  umami.track(fakeReq());
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.length, 2);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /umami/i);
  assert.match(logs[0], /ECONNREFUSED/);
  t += 60001;
  umami.track(fakeReq());
  await new Promise((r) => setImmediate(r));
  assert.equal(logs.length, 2);
});

test('a non-2xx answer is logged with its status', async () => {
  const logs = [];
  const { fetchImpl } = recorder(() => Promise.resolve({ ok: false, status: 400, body: null }));
  createUmami(loadConfig(CONFIGURED), fetchImpl, { log: (l) => logs.push(l) }).track(fakeReq());
  await new Promise((r) => setImmediate(r));
  assert.equal(logs.length, 1);
  assert.match(logs[0], /400/);
});

test('a fetch that throws synchronously does not throw out of track', () => {
  const logs = [];
  const umami = createUmami(loadConfig(CONFIGURED), () => { throw new Error('boom'); }, { log: (l) => logs.push(l) });
  assert.doesNotThrow(() => umami.track(fakeReq()));
  assert.equal(logs.length, 1);
});

test('a hanging fetch does not delay track', () => {
  const { calls, fetchImpl } = recorder(() => new Promise(() => {}));
  const umami = createUmami(loadConfig(CONFIGURED), fetchImpl);
  const start = process.hrtime.bigint();
  umami.track(fakeReq());
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  assert.equal(calls.length, 1);
  assert.ok(ms < 50, `track returned after ${ms} ms`);
});

test('a response body that cannot be cancelled does not cause an unhandled rejection', async () => {
  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  try {
    const body = { cancel() { throw new TypeError('locked'); } };
    const { fetchImpl } = recorder(() => Promise.resolve({ ok: true, status: 200, body }));
    createUmami(loadConfig(CONFIGURED), fetchImpl).track(fakeReq());
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('query strings and fragments never reach Umami (they can carry e-mails or tokens)', () => {
  const { calls, fetchImpl } = recorder();
  const umami = createUmami(loadConfig(CONFIGURED), fetchImpl);
  umami.track(fakeReq({
    url: '/reset?email=kisi%40example.org&token=s3cr3t',
    headers: { referer: 'https://mail.example.net/inbox/42?email=kisi@example.org&token=s3cr3t#frag' },
  }));
  const { payload } = calls[0].body;
  assert.equal(payload.url, '/reset');
  assert.equal(payload.referrer, 'https://mail.example.net/inbox/42');
  const raw = JSON.stringify(calls[0].body);
  for (const leak of ['email', 'kisi', 'token', 's3cr3t', 'frag']) assert.equal(raw.includes(leak), false, leak);
});

test('a referrer that is not an http(s) URL is dropped', () => {
  const { calls, fetchImpl } = recorder();
  const umami = createUmami(loadConfig(CONFIGURED), fetchImpl);
  for (const referer of ['not a url', 'javascript:alert(1)', 'android-app://com.example/', 'ftp://files.example/x']) {
    umami.track(fakeReq({ headers: { referer } }));
  }
  assert.equal(calls.length, 4);
  for (const c of calls) assert.equal(Object.hasOwn(c.body.payload, 'referrer'), false);
});

test('a referrer with credentials keeps only origin and path', () => {
  const { calls, fetchImpl } = recorder();
  createUmami(loadConfig(CONFIGURED), fetchImpl).track(fakeReq({ headers: { referer: 'https://user:pw@site.example:8443/a/b?c=d' } }));
  assert.equal(calls[0].body.payload.referrer, 'https://site.example:8443/a/b');
});
