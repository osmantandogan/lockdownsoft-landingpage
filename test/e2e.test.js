import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { hashPassword } from '../src/passwords.js';
import { createGate } from '../src/index.js';
import { FIXTURE_THEME, PAGE_MARKER, startUpstream, deadPort, request } from './helpers.js';

const INDEX = fileURLToPath(new URL('../src/index.js', import.meta.url));
const SECRET = 'e2e-test-secret-e2e-test-secret-0123456';
const PASSWORD = 'güçlü şifre';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Safari/605.1.15';
const HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
const SUBMISSION = { name: 'Gizli Ziyaretçi', email: 'gizli.kisi@example.org', message: 'Özel mesaj içeriği 42' };

function clock(start = Date.UTC(2026, 11, 12, 12)) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  return now;
}

async function setup(t) {
  const upstream = await startUpstream();
  t.after(() => upstream.close());
  const dir = await mkdtemp(join(tmpdir(), 'gate-e2e-'));
  const config = loadConfig({
    UPSTREAM_URL: upstream.url,
    GATE_USERS: `osman:${await hashPassword(PASSWORD)}`,
    SESSION_SECRET: SECRET,
    THEME_DIR: FIXTURE_THEME,
    DATA_DIR: dir,
    INSECURE_COOKIES: 'true',
    // Reached directly in the test, no proxy in front.
    TRUST_PROXY_HOPS: '0',
    UMAMI_URL: 'https://umami.example.com',
    UMAMI_WEBSITE_ID: 'site-e2e',
  });
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url: String(url), init });
    return { ok: true, status: 200, body: null };
  };
  const logs = [];
  const now = clock();
  const gate = createGate(config, { fetchImpl, now, log: (l) => logs.push(l) });
  await new Promise((resolve) => gate.server.listen(0, '127.0.0.1', resolve));
  const { port } = gate.server.address();
  t.after(async () => {
    await gate.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { upstream, gate, port, sent, logs, now };
}

const events = (sent) => sent.map((s) => JSON.parse(s.init.body).payload);

test('visitor, form, login, proxy and submissions work end to end; Umami sees events only', async (t) => {
  const { upstream, gate, port, sent, logs, now } = await setup(t);

  // Visitor: maintenance page, one page view.
  const page = await request(port, { path: '/', headers: { accept: HTML, 'user-agent': UA } });
  assert.equal(page.status, 503);
  assert.ok(page.body.includes(PAGE_MARKER));
  assert.equal(upstream.hits, 0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://umami.example.com/api/send');
  assert.equal(sent[0].init.headers['User-Agent'], UA);
  assert.equal(events(sent)[0].url, '/');
  assert.equal(events(sent)[0].website, 'site-e2e');
  assert.equal(Object.hasOwn(events(sent)[0], 'name'), false, 'page view has no event name');

  // Not a page view: non-HTML accept, HEAD, no user agent, assets.
  await request(port, { path: '/', headers: { accept: '*/*', 'user-agent': UA } });
  await request(port, { method: 'HEAD', path: '/', headers: { accept: HTML, 'user-agent': UA } });
  await request(port, { path: '/', headers: { accept: HTML } });
  await request(port, { path: '/_gate/assets/a.txt', headers: { accept: HTML, 'user-agent': UA } });
  assert.equal(sent.length, 1);

  // Form submission: stored, form_sent tracked, no personal data to Umami.
  const ts = /name="ts" type="hidden" value="([^"]+)"/.exec(page.body)[1];
  now.advance(10000);
  const body = new URLSearchParams({ ...SUBMISSION, website: '', ts }).toString();
  const posted = await request(port, {
    method: 'POST',
    path: '/_gate/form',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'content-length': Buffer.byteLength(body),
      accept: HTML,
      'user-agent': UA,
    },
    body,
  });
  assert.equal(posted.status, 303);
  assert.equal(posted.headers.location, '/?sent=1#gate-form');
  const rows = gate.store.list();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].email, SUBMISSION.email);
  assert.deepEqual(events(sent).map((e) => e.name), [undefined, 'form_sent']);
  const everything = sent.map((s) => s.init.body).join('\n');
  for (const value of Object.values(SUBMISSION)) {
    assert.equal(everything.includes(value), false, `Umami payload must not contain "${value}"`);
  }

  // Login, then proxied traffic produces no Umami calls.
  const loginBody = new URLSearchParams({ username: 'osman', password: PASSWORD }).toString();
  const login = await request(port, {
    method: 'POST',
    path: '/_gate/login',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'content-length': Buffer.byteLength(loginBody),
      'user-agent': UA,
    },
    body: loginBody,
  });
  assert.equal(login.status, 303);
  const cookie = login.headers['set-cookie'].find((c) => c.startsWith('gate_session=')).split(';')[0];
  assert.deepEqual(events(sent).map((e) => e.name), [undefined, 'form_sent', 'login_ok']);
  assert.equal(sent.map((s) => s.init.body).join('\n').includes('osman'), false, 'username never sent');

  const before = sent.length;
  for (const path of ['/', '/dashboard?tab=1']) {
    const proxied = await request(port, { path, headers: { cookie, accept: HTML, 'user-agent': UA } });
    assert.equal(proxied.status, 200);
    assert.equal(proxied.body, `UPSTREAM GET ${path}`);
  }
  assert.equal(sent.length, before, 'proxied requests are never tracked');

  // Submissions list shows the row.
  const list = await request(port, { path: '/_gate/submissions', headers: { cookie, 'user-agent': UA } });
  assert.equal(list.status, 200);
  assert.ok(list.body.includes(SUBMISSION.email));
  assert.ok(list.body.includes(SUBMISSION.name));
  assert.deepEqual(logs, []);
});

test('server timeouts: headers are bounded, request bodies are not (long proxied uploads)', async (t) => {
  const { gate } = await setup(t);
  assert.equal(gate.server.requestTimeout, 0);
  assert.ok(gate.server.headersTimeout > 0 && gate.server.headersTimeout <= 60000);
  assert.ok(gate.server.keepAliveTimeout > 0 && gate.server.keepAliveTimeout <= 120000, 'idle keep-alive is bounded');
});

test('form errors re-render the page but are not counted as page views', async (t) => {
  const { port, sent } = await setup(t);
  const body = new URLSearchParams({ ...SUBMISSION, website: '', ts: 'bogus' }).toString();
  const res = await request(port, {
    method: 'POST',
    path: '/_gate/form',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'content-length': Buffer.byteLength(body),
      accept: HTML,
      'user-agent': UA,
    },
    body,
  });
  assert.equal(res.status, 400);
  assert.deepEqual(events(sent).map((e) => e.name), ['spam_blocked']);
  assert.deepEqual(events(sent)[0].data, { layer: 'timing' });
});

/**
 * Runs src/index.js with `env` (plus PATH only). `onListening(child)` is
 * called once the process reports it is listening. Resolves on exit.
 */
function runIndex(env, onListening) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', INDEX], {
      env: { PATH: process.env.PATH, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let called = false;
    child.stdout.on('data', (c) => {
      stdout += c;
      if (onListening && !called && stdout.includes('listening')) {
        called = true;
        Promise.resolve().then(() => onListening(child)).catch(() => child.kill('SIGKILL'));
      }
    });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('exit', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

test('entry point: a missing theme folder exits 1 with a bilingual hint about model branches', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gate-e2e-'));
  try {
    const r = await runIndex({ THEME_DIR: join(dir, 'theme'), DATA_DIR: dir });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /model\/klasik/);
    assert.match(r.stderr, /tema|Tema/);
    assert.match(r.stderr, /theme/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('entry point: invalid configuration exits 1 naming the variable, without the secret', async () => {
  const r = await runIndex({ SESSION_SECRET: 'kisa-gizli', THEME_DIR: FIXTURE_THEME });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /SESSION_SECRET/);
  assert.equal(r.stderr.includes('kisa-gizli'), false);
});

test('entry point: starts, answers, and shuts down cleanly on SIGTERM', { timeout: 15000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gate-e2e-'));
  try {
    const port = await deadPort();
    let health = null;
    let page = null;
    const r = await runIndex({ THEME_DIR: FIXTURE_THEME, DATA_DIR: dir, PORT: String(port) }, async (child) => {
      health = await request(port, { path: '/_gate/health' });
      page = await request(port, { path: '/', headers: { accept: HTML, 'user-agent': UA } });
      child.kill('SIGTERM');
    });
    assert.equal(health?.status, 200);
    assert.equal(page?.status, 200, 'no upstream: page served with 200');
    assert.ok(page.body.includes(PAGE_MARKER));
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /listening/);
    assert.equal(r.stderr, '');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/**
 * Raw HTTP/1.1 exchange: writes `head`, then each of `chunks` `gapMs` apart.
 * Resolves when the server closes the socket (or after `waitMs`) with the
 * text received and how long after the first response byte the close came.
 */
function rawExchange(port, head, { chunks = [], gapMs = 0, waitMs = 5000 } = {}) {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    let text = '';
    let firstByteAt = null;
    let closedAt = null;
    let timer = null;
    const done = () => {
      clearTimeout(timer);
      socket.destroy();
      resolve({ text, closed: closedAt !== null, closeAfterMs: closedAt === null ? null : closedAt - firstByteAt });
    };
    timer = setTimeout(done, waitMs);
    socket.on('data', (d) => {
      firstByteAt ??= Date.now();
      text += d.toString('latin1');
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      closedAt ??= Date.now();
      done();
    });
    socket.write(head);
    let i = 0;
    const next = () => {
      if (i >= chunks.length || socket.destroyed) return;
      socket.write(chunks[i++]);
      setTimeout(next, gapMs);
    };
    setTimeout(next, gapMs);
  });
}

test('unauthenticated request with an unsent body: answered, then the server closes the socket', { timeout: 30000 }, async (t) => {
  const { port, upstream } = await setup(t);
  for (const [method, path, status] of [['POST', '/anything', 503], ['PUT', '/_gate/nope', 404], ['POST', '/_gate/assets/a.txt', 405]]) {
    const head = `${method} ${path} HTTP/1.1\r\nHost: gate.test\r\nContent-Length: 100000000\r\n\r\nabc`;
    const r = await rawExchange(port, head, { waitMs: 8000 });
    assert.match(r.text, new RegExp(`^HTTP/1.1 ${status} `), `${method} ${path}`);
    assert.match(r.text, /\r\nConnection: close\r\n/i, `${method} ${path} announces close`);
    assert.ok(r.closed, `${method} ${path}: server closed the socket`);
    assert.ok(r.closeAfterMs < 4000, `${method} ${path}: closed after ${r.closeAfterMs} ms`);
  }
  assert.equal(upstream.hits, 0);
});

test('a request without a body keeps the connection alive', async (t) => {
  const { port } = await setup(t);
  const r = await rawExchange(port, 'GET / HTTP/1.1\r\nHost: gate.test\r\n\r\n', { waitMs: 1500 });
  assert.match(r.text, /^HTTP\/1.1 503 /);
  assert.doesNotMatch(r.text, /\r\nConnection: close\r\n/i);
  assert.equal(r.closed, false, 'still open while idle within keepAliveTimeout');
});

test('an authenticated slow upload through the proxy is not cut', { timeout: 20000 }, async (t) => {
  const { port } = await setup(t);
  const loginBody = new URLSearchParams({ username: 'osman', password: PASSWORD }).toString();
  const login = await request(port, {
    method: 'POST',
    path: '/_gate/login',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(loginBody) },
    body: loginBody,
  });
  const cookie = login.headers['set-cookie'].find((c) => c.startsWith('gate_session=')).split(';')[0];
  const chunks = Array.from({ length: 12 }, (_, i) => Buffer.alloc(1000, 65 + i));
  const head = `POST /upload HTTP/1.1\r\nHost: gate.test\r\nCookie: ${cookie}\r\n`
    + `Content-Length: ${12 * 1000}\r\nConnection: close\r\n\r\n`;
  const start = Date.now();
  const r = await rawExchange(port, head, { chunks, gapMs: 250, waitMs: 15000 });
  assert.ok(Date.now() - start >= 2500, 'upload really took a while');
  assert.match(r.text, /^HTTP\/1.1 200 /);
  assert.match(r.text, /"bytes":12000/);
});
