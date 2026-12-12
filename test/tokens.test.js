import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sign, verify } from '../src/tokens.js';

const SECRET = 'x'.repeat(32);

test('sign/verify round-trip returns the payload', () => {
  const payload = { u: 'ayşe', exp: 1234567890, nested: { a: [1, 2] } };
  const token = sign(payload, SECRET);
  assert.match(token, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.deepEqual(verify(token, SECRET), payload);
});

test('a flipped character anywhere makes the token invalid', () => {
  const token = sign({ u: 'a' }, SECRET);
  for (let i = 0; i < token.length; i++) {
    if (token[i] === '.') continue;
    const c = token[i] === 'A' ? 'B' : 'A';
    const bad = token.slice(0, i) + c + token.slice(i + 1);
    assert.equal(verify(bad, SECRET), null, `position ${i}`);
  }
});

test('wrong secret is rejected', () => {
  assert.equal(verify(sign({ u: 'a' }, SECRET), 'y'.repeat(32)), null);
});

test('malformed input is null and never throws', () => {
  const [body, mac] = sign({ u: 'a' }, SECRET).split('.');
  for (const t of ['', 'a.b.c', undefined, null, 42, {}, '.', 'abc', `${body}.`, `.${mac}`,
    `${body}.${mac}.x`, `${body}.${mac.slice(0, -2)}`, `${body}=.${mac}`]) {
    assert.equal(verify(t, SECRET), null, String(t));
  }
});

test('a correctly signed body that is not a JSON object is rejected', () => {
  for (const p of [null, 5, 'str', [1, 2], true]) {
    assert.equal(verify(sign(p, SECRET), SECRET), null, JSON.stringify(p));
  }
});
