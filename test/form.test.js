import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { loadTheme } from '../src/theme.js';
import { openStore } from '../src/store.js';
import { createMailer } from '../src/mailer.js';
import { createForm } from '../src/form.js';
import { FIXTURE_THEME, PAGE_MARKER, SESSION_COOKIE, startGate, request } from './helpers.js';

const SECRET = 'form-test-secret-form-test-secret-0123';
const PROJECT = 'Test Projesi';
const IP_HEADER = '198.51.100.23';

/** Mutable injected clock. */
function clock(start = Date.UTC(2026, 11, 12, 12)) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  return now;
}

const sessionAuth = {
  sessionUser: (req) => ((req.headers.cookie ?? '').split(/;\s*/).includes(SESSION_COOKIE) ? 'osman' : null),
  handle: async () => false,
};

/**
 * Gate wired with the real form module over a temp store.
 * `opts` = {env, mailer, umami: false to omit}.
 */
async function setup(t, opts = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'gate-form-'));
  const store = openStore(dir);
  t.after(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true });
  });
  const env = { SESSION_SECRET: SECRET, THEME_DIR: FIXTURE_THEME, PROJECT_NAME: PROJECT, ...opts.env };
  const config = loadConfig(env);
  const now = clock();
  const events = [];
  const logs = [];
  const mailed = [];
  const mailer = opts.mailer ?? { send: async (row) => { mailed.push(row); } };
  const form = createForm(config, {
    theme: loadTheme(FIXTURE_THEME),
    store,
    mailer,
    auth: sessionAuth,
    umami: opts.umami === false ? undefined : { track: (...args) => { events.push(args); } },
    now,
    log: (line) => logs.push(line),
  });
  const gate = await startGate(env, { auth: sessionAuth, form });
  t.after(() => gate.close());
  return { gate, store, form, now, events, logs, mailed, config };
}

function valid(overrides = {}) {
  return {
    name: 'Şükrü Öğütçü',
    email: 'sukru@example.com',
    message: 'Merhaba 👋\nikinci satır',
    website: '',
    ...overrides,
  };
}

/** Posts `fields` with a fresh form_ts taken 10 s before the post. */
async function post(ctx, fields, headers = {}) {
  const ts = ctx.form.formTs();
  ctx.now.advance(10000);
  const body = new URLSearchParams({ ts, ...fields }).toString();
  return request(ctx.gate.port, {
    method: 'POST',
    path: '/_gate/form',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'X-Forwarded-For': `10.0.0.1, ${IP_HEADER}`,
      'Accept-Language': 'en-GB,en;q=0.9',
      'User-Agent': 'form-test',
      ...headers,
    },
    body,
  });
}

const JSON_ACCEPT = { Accept: 'application/json' };

async function waitFor(fn) {
  for (let i = 0; i < 100; i++) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.fail('condition not met in time');
}

test('formTs is served in the maintenance page', async (t) => {
  const ctx = await setup(t);
  const res = await request(ctx.gate.port, { path: '/' });
  const m = /name="ts" type="hidden" value="([^"]+)"/.exec(res.body);
  assert.ok(m, 'form_ts present');
});

test('valid post (JSON) stores exactly one row with project, ip and lang, then mails it', async (t) => {
  const ctx = await setup(t, { env: { SMTP_HOST: 'smtp.example.com' } });
  const res = await post(ctx, valid(), JSON_ACCEPT);
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /application\/json/);
  assert.deepEqual(JSON.parse(res.body), { ok: true });
  const rows = ctx.store.list();
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.project, PROJECT);
  assert.equal(row.name, 'Şükrü Öğütçü');
  assert.equal(row.email, 'sukru@example.com');
  assert.equal(row.message, 'Merhaba 👋\nikinci satır');
  assert.equal(row.ip, IP_HEADER);
  assert.equal(row.lang, 'en');
  assert.equal(row.user_agent, 'form-test');
  assert.equal(row.created_at, ctx.now());
  await waitFor(() => ctx.store.list()[0].mail_status === 'sent');
  assert.equal(ctx.mailed.length, 1);
  assert.equal(ctx.mailed[0].id, row.id);
  assert.deepEqual(ctx.events.map((e) => e[1]), ['form_sent']);
  assert.equal(ctx.events[0][2], undefined, 'no form contents sent to analytics');
});

test('valid post (HTML) redirects to /?sent=1#gate-form', async (t) => {
  const ctx = await setup(t);
  const res = await post(ctx, valid());
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, '/?sent=1#gate-form');
  assert.equal(ctx.store.list().length, 1);
});

test('without SMTP the row is marked disabled and no mail is sent', async (t) => {
  const ctx = await setup(t);
  await post(ctx, valid(), JSON_ACCEPT);
  assert.equal(ctx.store.list()[0].mail_status, 'disabled');
  assert.equal(ctx.mailed.length, 0);
});

test('mailer that rejects: response still success, row marked failed, log has id and codes only', async (t) => {
  const err = Object.assign(new Error('550 mailbox sukru@example.com unavailable'), { code: 'EENVELOPE', responseCode: 550 });
  const mailer = { send: async () => { throw err; } };
  const ctx = await setup(t, { env: { SMTP_HOST: 'smtp.example.com' }, mailer });
  const res = await post(ctx, valid(), JSON_ACCEPT);
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true });
  await waitFor(() => ctx.store.list()[0].mail_status === 'failed');
  const id = ctx.store.list()[0].id;
  assert.deepEqual(ctx.logs, [`gate: mail for submission ${id} failed (EENVELOPE 550)`]);
});

test('mail failure without codes logs the error name only', async (t) => {
  const mailer = { send: async () => { throw new TypeError('to sukru@example.com'); } };
  const ctx = await setup(t, { env: { SMTP_HOST: 'smtp.example.com' }, mailer });
  await post(ctx, valid(), JSON_ACCEPT);
  await waitFor(() => ctx.logs.length === 1);
  const id = ctx.store.list()[0].id;
  assert.deepEqual(ctx.logs, [`gate: mail for submission ${id} failed (TypeError)`]);
});

test('honeypot post looks like success, stores and sends nothing', async (t) => {
  const ctx = await setup(t, { env: { SMTP_HOST: 'smtp.example.com' } });
  const json = await post(ctx, valid({ website: 'http://spam.example' }), JSON_ACCEPT);
  assert.equal(json.status, 200);
  assert.deepEqual(JSON.parse(json.body), { ok: true });
  const html = await post(ctx, valid({ website: 'http://spam.example' }));
  assert.equal(html.status, 303);
  assert.equal(html.headers.location, '/?sent=1#gate-form');
  assert.equal(ctx.store.list().length, 0);
  assert.equal(ctx.mailed.length, 0);
  assert.deepEqual(ctx.events.map((e) => [e[1], e[2]]), [
    ['spam_blocked', { layer: 'honeypot' }],
    ['spam_blocked', { layer: 'honeypot' }],
  ]);
});

test('invalid e-mail -> 400, zero rows, JSON and HTML variants', async (t) => {
  const ctx = await setup(t);
  const json = await post(ctx, valid({ email: 'not-an-email' }), JSON_ACCEPT);
  assert.equal(json.status, 400);
  assert.deepEqual(JSON.parse(json.body), { ok: false, error: 'invalid' });
  const html = await post(ctx, valid({ name: 'EchoMarker', email: 'not-an-email' }));
  assert.equal(html.status, 400);
  assert.match(html.headers['content-type'], /text\/html/);
  assert.ok(html.body.includes(PAGE_MARKER));
  assert.match(html.body, /data-flash="error_invalid"/);
  assert.doesNotMatch(html.body, /EchoMarker|not-an-email/);
  assert.match(html.body, /name="ts" type="hidden" value="[^"]+"/);
  assert.equal(ctx.store.list().length, 0);
  assert.equal(ctx.events.length, 0);
});

test('timing failure -> verify (400)', async (t) => {
  const ctx = await setup(t);
  const body = new URLSearchParams({ ...valid(), ts: ctx.form.formTs() }).toString();
  const json = await request(ctx.gate.port, {
    method: 'POST', path: '/_gate/form', body,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...JSON_ACCEPT },
  });
  assert.equal(json.status, 400);
  assert.deepEqual(JSON.parse(json.body), { ok: false, error: 'verify' });
  const html = await request(ctx.gate.port, {
    method: 'POST', path: '/_gate/form', body,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  assert.equal(html.status, 400);
  assert.match(html.body, /data-flash="error_verify"/);
  assert.equal(ctx.store.list().length, 0);
  assert.deepEqual(ctx.events.map((e) => [e[1], e[2]]), [
    ['spam_blocked', { layer: 'timing' }],
    ['spam_blocked', { layer: 'timing' }],
  ]);
});

test('fourth post in an hour -> 429 rate (JSON and HTML)', async (t) => {
  const ctx = await setup(t);
  for (let i = 0; i < 3; i++) assert.equal((await post(ctx, valid(), JSON_ACCEPT)).status, 200);
  const json = await post(ctx, valid(), JSON_ACCEPT);
  assert.equal(json.status, 429);
  assert.deepEqual(JSON.parse(json.body), { ok: false, error: 'rate' });
  const html = await post(ctx, valid());
  assert.equal(html.status, 429);
  assert.match(html.body, /data-flash="error_rate"/);
  assert.equal(ctx.store.list().length, 3);
});

test('65 KB body -> 413, non-form content type -> 400, GET -> 405', async (t) => {
  const ctx = await setup(t);
  const big = await post(ctx, valid({ message: 'x'.repeat(65 * 1024) }), JSON_ACCEPT);
  assert.equal(big.status, 413);
  const jsonBody = await request(ctx.gate.port, {
    method: 'POST', path: '/_gate/form', body: JSON.stringify(valid()),
    headers: { 'Content-Type': 'application/json', ...JSON_ACCEPT },
  });
  assert.equal(jsonBody.status, 400);
  const get = await request(ctx.gate.port, { path: '/_gate/form' });
  assert.equal(get.status, 405);
  assert.equal(ctx.store.list().length, 0);
});

test('umami is optional', async (t) => {
  const ctx = await setup(t, { umami: false });
  assert.equal((await post(ctx, valid(), JSON_ACCEPT)).status, 200);
  assert.equal((await post(ctx, valid({ website: 'x' }), JSON_ACCEPT)).status, 200);
});

test('submissions without session -> 303 to login (HTML and CSV)', async (t) => {
  const ctx = await setup(t);
  for (const path of ['/_gate/submissions', '/_gate/submissions.csv']) {
    const res = await request(ctx.gate.port, { path });
    assert.equal(res.status, 303, path);
    assert.equal(res.headers.location, '/_gate/login');
  }
});

test('submissions with session: escaped table, newest first, links', async (t) => {
  const ctx = await setup(t);
  ctx.store.insert({
    project: PROJECT, name: 'Eski', email: 'old@example.com', message: 'old', ip: '1.1.1.1',
    user_agent: '', lang: 'tr', created_at: Date.UTC(2026, 0, 1), mail_status: 'sent',
  });
  ctx.store.insert({
    project: PROJECT, name: 'Ayşe <b>', email: 'a"yse@example.com', message: '<script>alert(1)</script>\nsatır 2',
    ip: '2.2.2.2', user_agent: '', lang: 'tr', created_at: Date.UTC(2026, 5, 1, 8, 30), mail_status: 'failed',
  });
  const res = await request(ctx.gate.port, {
    path: '/_gate/submissions',
    headers: { Cookie: SESSION_COOKIE, 'Accept-Language': 'tr' },
  });
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /text\/html/);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.ok(res.body.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!res.body.includes('<script>alert'));
  assert.ok(res.body.includes('Ayşe &lt;b&gt;'));
  assert.ok(res.body.includes('mailto:a&quot;yse@example.com'));
  assert.ok(res.body.includes('2026-06-01T08:30:00.000Z'));
  assert.ok(res.body.indexOf('Ayşe') < res.body.indexOf('Eski'), 'newest first');
  assert.ok(res.body.includes('href="/_gate/submissions.csv"'));
  assert.ok(res.body.includes('href="/_gate/logout"'));
  assert.match(res.body, /<html lang="tr"/);
  const en = await request(ctx.gate.port, {
    path: '/_gate/submissions',
    headers: { Cookie: SESSION_COOKIE, 'Accept-Language': 'en' },
  });
  assert.match(en.body, /<html lang="en"/);
});

test('?lang= on the submissions page and on a form error page sets gate_lang like the maintenance page', async (t) => {
  const ctx = await setup(t);
  const list = await request(ctx.gate.port, {
    path: '/_gate/submissions?lang=EN',
    headers: { Cookie: SESSION_COOKIE, 'Accept-Language': 'tr' },
  });
  assert.match(list.body, /<html lang="en"/);
  assert.ok((list.headers['set-cookie'] ?? []).some((c) => c.startsWith('gate_lang=en;')));
  const plain = await request(ctx.gate.port, { path: '/_gate/submissions', headers: { Cookie: SESSION_COOKIE } });
  assert.equal(plain.headers['set-cookie'], undefined);

  const body = new URLSearchParams({ ...valid({ email: 'nope' }), ts: ctx.form.formTs() }).toString();
  const error = await request(ctx.gate.port, {
    method: 'POST',
    path: '/_gate/form?lang=en',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(body) },
    body,
  });
  assert.equal(error.status, 400);
  assert.ok(error.body.includes('<h1>Under maintenance</h1>'));
  assert.ok((error.headers['set-cookie'] ?? []).some((c) => c.startsWith('gate_lang=en;')));
});

test('submissions page shows the real total and a note when cut; CSV has every row', async (t) => {
  const ctx = await setup(t);
  const base = Date.UTC(2026, 0, 1);
  for (let i = 0; i < 502; i++) {
    ctx.store.insert({
      project: PROJECT, name: `n${i}`, email: 'a@example.com', message: 'm', ip: '1.1.1.1',
      user_agent: '', lang: 'en', created_at: base + i * 1000, mail_status: 'sent',
    });
  }
  const page = await request(ctx.gate.port, {
    path: '/_gate/submissions', headers: { Cookie: SESSION_COOKIE, 'Accept-Language': 'en' },
  });
  assert.match(page.body, /<h1>Form submissions \(502\)<\/h1>/);
  assert.match(page.body, /Only the latest 500 submissions are shown; the CSV contains all of them\./);
  assert.equal((page.body.match(/<tr><td class="date">/g) ?? []).length, 500);
  assert.ok(!page.body.includes('>n0<') && !page.body.includes('>n1<'), 'oldest two cut');
  const tr = await request(ctx.gate.port, {
    path: '/_gate/submissions', headers: { Cookie: SESSION_COOKIE, 'Accept-Language': 'tr' },
  });
  assert.match(tr.body, /Yalnızca en yeni 500 gönderim gösteriliyor; CSV dosyası tümünü içerir\./);
  const csv = await request(ctx.gate.port, { path: '/_gate/submissions.csv', headers: { Cookie: SESSION_COOKIE } });
  assert.equal(csv.body.slice(1).trimEnd().split('\r\n').length, 503);
});

test('submissions page has no cut note when everything fits', async (t) => {
  const ctx = await setup(t);
  ctx.store.insert({
    project: PROJECT, name: 'x', email: 'a@example.com', message: 'm', ip: '1.1.1.1',
    user_agent: '', lang: 'en', created_at: Date.UTC(2026, 0, 1), mail_status: 'sent',
  });
  const page = await request(ctx.gate.port, {
    path: '/_gate/submissions', headers: { Cookie: SESSION_COOKIE, 'Accept-Language': 'en' },
  });
  assert.match(page.body, /\(1\)<\/h1>/);
  assert.doesNotMatch(page.body, /class="note"/);
});

test('CSV: BOM, header, RFC 4180 quoting, formula cells prefixed', async (t) => {
  const ctx = await setup(t);
  ctx.store.insert({
    project: PROJECT, name: 'Şükrü', email: '+90@example.com', message: '=HYPERLINK("x")', ip: '2.2.2.2',
    user_agent: 'ua', lang: 'tr', created_at: Date.UTC(2026, 5, 1), mail_status: 'sent',
  });
  ctx.store.insert({
    project: PROJECT, name: '@ali', email: 'b@example.com', message: '-1\nsatır, iki', ip: '3.3.3.3',
    user_agent: 'ua', lang: 'en', created_at: Date.UTC(2026, 5, 2), mail_status: 'failed',
  });
  ctx.store.insert({
    project: PROJECT, name: '\tTab', email: 'c@example.com', message: 'düz', ip: '4.4.4.4',
    user_agent: 'ua', lang: 'en', created_at: Date.UTC(2026, 5, 3), mail_status: 'disabled',
  });
  const res = await request(ctx.gate.port, { path: '/_gate/submissions.csv', headers: { Cookie: SESSION_COOKIE } });
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /^text\/csv; charset=utf-8/);
  assert.equal(res.headers['content-disposition'], 'attachment; filename="submissions.csv"');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.body.charCodeAt(0), 0xfeff);
  const lines = res.body.slice(1).split('\r\n');
  assert.equal(lines[0], '"id","created_at","project","name","email","message","lang","ip","mail_status"');
  assert.ok(res.body.includes('"\'=HYPERLINK(""x"")"'));
  assert.ok(res.body.includes('"\'+90@example.com"'));
  assert.ok(res.body.includes('"\'@ali"'));
  assert.ok(res.body.includes('"\'-1\nsatır, iki"'));
  assert.ok(res.body.includes('"\'\tTab"'));
  assert.ok(res.body.includes('"2026-06-01T00:00:00.000Z"'));
  assert.ok(res.body.includes('"Şükrü"'));
  // Newest first: the tab row (June 3) precedes the HYPERLINK row (June 1).
  assert.ok(res.body.indexOf('Tab') < res.body.indexOf('HYPERLINK'));
  assert.ok(res.body.endsWith('\r\n'));
});

/** nodemailer custom transport that captures the built raw message. */
function captureTransport() {
  const sent = [];
  return {
    sent,
    transport: {
      name: 'capture',
      version: '1',
      send(mail, callback) {
        mail.message.build((err, raw) => {
          if (err) return callback(err);
          const envelope = mail.message.getEnvelope();
          sent.push({ raw: raw.toString('utf8'), envelope });
          return callback(null, { envelope, messageId: 'test' });
        });
      },
    },
  };
}

function headerBlock(raw) {
  return raw.split(/\r?\n\r?\n/)[0];
}

test('mailer: Reply-To, subject, plain text body, notify address', async () => {
  const config = loadConfig({ SMTP_HOST: 'smtp.example.com', SMTP_FROM: 'gate@example.com', PROJECT_NAME: 'Acme' });
  const cap = captureTransport();
  const mailer = createMailer(config, { transport: cap.transport });
  const result = await mailer.send({
    id: 7, project: 'Acme', name: 'Ali', email: 'ali@example.com', message: 'Merhaba\nsatır 2',
    ip: '1.2.3.4', lang: 'tr', created_at: Date.UTC(2026, 5, 1), mail_status: 'pending',
  });
  assert.equal(result, undefined);
  assert.equal(cap.sent.length, 1);
  const { raw, envelope } = cap.sent[0];
  assert.deepEqual(envelope.to, ['info@lockdownsoft.tech']);
  const headers = headerBlock(raw);
  assert.match(headers, /^Subject: \[Acme\] Yeni form: Ali$/m);
  assert.match(headers, /^Reply-To: ali@example\.com$/m);
  assert.match(headers, /^From: gate@example\.com$/m);
  assert.match(headers, /^Content-Type: text\/plain/m);
});

test('mailer: CR/LF in name and e-mail cannot inject headers', async () => {
  const config = loadConfig({ SMTP_HOST: 'smtp.example.com', SMTP_FROM: 'gate@example.com', NOTIFY_EMAIL: 'team@example.com' });
  const cap = captureTransport();
  const mailer = createMailer(config, { transport: cap.transport });
  await mailer.send({
    id: 8, project: 'Acme', name: 'a\r\nBcc: x@y.z', email: 'e@example.com\r\nBcc: evil@y.z', message: 'm',
    ip: '1.2.3.4', lang: 'tr', created_at: Date.UTC(2026, 5, 1), mail_status: 'pending',
  });
  const { raw, envelope } = cap.sent[0];
  assert.deepEqual(envelope.to, ['team@example.com']);
  const lines = headerBlock(raw).split(/\r?\n/);
  assert.equal(lines.filter((l) => /^bcc:/i.test(l)).length, 0, headerBlock(raw));
});

test('mailer: no SMTP configured -> send is a resolving no-op', async () => {
  const mailer = createMailer(loadConfig({}));
  assert.equal(await mailer.send({ id: 1, name: 'a', email: 'b@c.de', message: 'm' }), undefined);
});

test('form error page, submissions and CSV carry X-Frame-Options and nosniff', async (t) => {
  const ctx = await setup(t);
  const error = await post(ctx, valid({ email: 'nope' }));
  assert.equal(error.status, 400);
  const list = await request(ctx.gate.port, { path: '/_gate/submissions', headers: { Cookie: SESSION_COOKIE } });
  const csv = await request(ctx.gate.port, { path: '/_gate/submissions.csv', headers: { Cookie: SESSION_COOKIE } });
  for (const [what, res] of [['error page', error], ['submissions', list], ['csv', csv]]) {
    assert.equal(res.headers['x-frame-options'], 'DENY', what);
    assert.equal(res.headers['x-content-type-options'], 'nosniff', what);
  }
});
