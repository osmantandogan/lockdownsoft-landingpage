import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword } from '../src/passwords.js';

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
