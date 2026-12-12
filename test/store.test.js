import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/store.js';

const DAY_MS = 86400000;

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'gate-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function row(overrides = {}) {
  return {
    project: 'Lockdown Software Technology',
    name: 'Şükrü Öğütçü',
    email: 'sukru@example.com',
    message: 'Merhaba 👋 ğüşiöç\nikinci satır',
    ip: '203.0.113.7',
    user_agent: 'test-agent',
    lang: 'tr',
    created_at: Date.now(),
    mail_status: 'pending',
    ...overrides,
  };
}

test('insert and list round-trip keeps Turkish characters and emoji intact', async (t) => {
  const store = openStore(await tempDir(t));
  t.after(() => store.close());
  const id = store.insert(row());
  assert.equal(typeof id, 'number');
  const rows = store.list();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, id);
  assert.equal(rows[0].name, 'Şükrü Öğütçü');
  assert.equal(rows[0].message, 'Merhaba 👋 ğüşiöç\nikinci satır');
  assert.equal(rows[0].project, 'Lockdown Software Technology');
  assert.equal(rows[0].lang, 'tr');
  assert.equal(rows[0].mail_status, 'pending');
});

test('list returns newest first and honours limit', async (t) => {
  const store = openStore(await tempDir(t));
  t.after(() => store.close());
  const base = Date.now();
  store.insert(row({ name: 'old', created_at: base - 2000 }));
  store.insert(row({ name: 'new', created_at: base }));
  store.insert(row({ name: 'mid', created_at: base - 1000 }));
  assert.deepEqual(store.list().map((r) => r.name), ['new', 'mid', 'old']);
  assert.deepEqual(store.list({ limit: 2 }).map((r) => r.name), ['new', 'mid']);
});

test('setMailStatus updates one row', async (t) => {
  const store = openStore(await tempDir(t));
  t.after(() => store.close());
  const a = store.insert(row({ name: 'a' }));
  const b = store.insert(row({ name: 'b' }));
  store.setMailStatus(a, 'failed');
  const byName = Object.fromEntries(store.list().map((r) => [r.name, r.mail_status]));
  assert.deepEqual(byName, { a: 'failed', b: 'pending' });
  assert.ok(b > a);
});

test('purgeOlderThan removes only rows older than the cut-off', async (t) => {
  const store = openStore(await tempDir(t));
  t.after(() => store.close());
  const now = Date.now();
  store.insert(row({ name: 'ancient', created_at: now - 400 * DAY_MS }));
  store.insert(row({ name: 'old', created_at: now - 366 * DAY_MS }));
  store.insert(row({ name: 'recent', created_at: now - 300 * DAY_MS }));
  store.insert(row({ name: 'today', created_at: now }));
  assert.equal(store.count(), 4);
  assert.equal(store.purgeOlderThan(365 * DAY_MS), 2);
  assert.equal(store.count(), 2);
  assert.deepEqual(store.list().map((r) => r.name), ['today', 'recent']);
  assert.equal(store.purgeOlderThan(365 * DAY_MS), 0);
});

test('creates a missing data directory and keeps data across reopen', async (t) => {
  const dir = join(await tempDir(t), 'nested', 'data');
  assert.equal(existsSync(dir), false);
  const first = openStore(dir);
  first.insert(row({ name: 'kalıcı' }));
  first.close();
  const second = openStore(dir);
  t.after(() => second.close());
  assert.deepEqual(second.list().map((r) => r.name), ['kalıcı']);
});
