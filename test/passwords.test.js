import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hashPassword, verifyPassword } from '../src/passwords.js';

const SCRIPT = fileURLToPath(new URL('../scripts/hash-password.js', import.meta.url));
// `script` (util-linux) gives the child a terminal as stdin.
const hasScript = spawnSync('script', ['--version'], { encoding: 'utf8' }).status === 0;

test('hashPassword produces scrypt.<salt>.<key> in base64url', async () => {
  const hash = await hashPassword('secret');
  assert.match(hash, /^scrypt\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  const [, salt, key] = hash.split('.');
  assert.equal(Buffer.from(salt, 'base64url').length, 16);
  assert.equal(Buffer.from(key, 'base64url').length, 32);
});

test('same password hashes differently each time (random salt)', async () => {
  assert.notEqual(await hashPassword('secret'), await hashPassword('secret'));
});

test('verifyPassword round-trip is true', async () => {
  const hash = await hashPassword('şifre-Ğüç 123');
  assert.equal(await verifyPassword('şifre-Ğüç 123', hash), true);
});

test('verifyPassword with wrong password is false', async () => {
  const hash = await hashPassword('secret');
  assert.equal(await verifyPassword('Secret', hash), false);
  assert.equal(await verifyPassword('', hash), false);
});

test('verifyPassword with malformed hash is false and never throws', async () => {
  const good = await hashPassword('x');
  const [, salt, key] = good.split('.');
  for (const bad of [
    'garbage',
    '',
    'scrypt..',
    `scrypt.${salt}`,
    `bcrypt.${salt}.${key}`,
    `scrypt.${salt}.${key}.extra`,
    `scrypt.${salt}.${key.slice(0, 10)}`,
    `scrypt.!!!.${key}`,
    null,
    undefined,
    42,
  ]) {
    assert.equal(await verifyPassword('x', bad), false, `hash: ${String(bad)}`);
  }
  assert.equal(await verifyPassword(undefined, good), false);
});

test('hash-password: on a terminal it prints a TR/EN hint to stderr, then the hash', { skip: !hasScript }, async () => {
  const run = spawnSync('script', ['-qec', `"${process.execPath}" "${SCRIPT}"`, '/dev/null'], {
    input: 'gizli şifre\n\u0004', encoding: 'utf8', timeout: 15000,
  });
  assert.equal(run.status, 0);
  const lines = run.stdout.split(/\r?\n/);
  const hint = lines.filter((l) => l.includes('Ctrl+D'));
  assert.equal(hint.length, 1, 'one hint line');
  assert.match(hint[0], /Şifre/);
  assert.match(hint[0], /password/i);
  const hash = lines.find((l) => l.startsWith('scrypt.'));
  assert.ok(await verifyPassword('gizli şifre', hash));
});

test('hash-password: from a pipe it prints only the hash, no hint', async () => {
  const run = spawnSync(process.execPath, [SCRIPT], { input: 'gizli şifre', encoding: 'utf8', timeout: 15000 });
  assert.equal(run.status, 0);
  assert.equal(run.stderr, '');
  assert.ok(await verifyPassword('gizli şifre', run.stdout.trim()));
});
