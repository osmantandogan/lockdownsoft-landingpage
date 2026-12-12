import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLimiter } from '../src/ratelimit.js';

function clock(start = 1_000_000) {
  const c = { t: start, now: () => c.t };
  return c;
}

test('allows max hits, then blocks', () => {
  const c = clock();
  const l = createLimiter({ max: 3, windowMs: 1000, now: c.now });
  assert.deepEqual(l.hit('a'), { allowed: true, remaining: 2 });
  assert.deepEqual(l.hit('a'), { allowed: true, remaining: 1 });
  assert.deepEqual(l.hit('a'), { allowed: true, remaining: 0 });
  assert.deepEqual(l.hit('a'), { allowed: false, remaining: 0 });
  assert.equal(l.count('a'), 3);
});

test('keys are independent', () => {
  const c = clock();
  const l = createLimiter({ max: 1, windowMs: 1000, now: c.now });
  assert.equal(l.hit('a').allowed, true);
  assert.equal(l.hit('b').allowed, true);
  assert.equal(l.hit('a').allowed, false);
});

test('allowed again once the window has elapsed', () => {
  const c = clock();
  const l = createLimiter({ max: 3, windowMs: 1000, now: c.now });
  for (let i = 0; i < 3; i++) l.hit('a');
  assert.equal(l.hit('a').allowed, false);
  c.t += 1000;
  assert.equal(l.count('a'), 0);
  assert.equal(l.hit('a').allowed, true);
});

test('window slides: old hits expire individually', () => {
  const c = clock();
  const l = createLimiter({ max: 2, windowMs: 1000, now: c.now });
  l.hit('a');
  c.t += 600;
  l.hit('a');
  assert.equal(l.hit('a').allowed, false);
  c.t += 400; // first hit expires, second still inside the window
  assert.equal(l.count('a'), 1);
  assert.deepEqual(l.hit('a'), { allowed: true, remaining: 0 });
  assert.equal(l.hit('a').allowed, false);
});

test('blocked hits do not extend the lockout', () => {
  const c = clock();
  const l = createLimiter({ max: 1, windowMs: 1000, now: c.now });
  l.hit('a');
  c.t += 900;
  assert.equal(l.hit('a').allowed, false);
  c.t += 100;
  assert.equal(l.hit('a').allowed, true);
});

test('reset clears a key', () => {
  const c = clock();
  const l = createLimiter({ max: 1, windowMs: 1000, now: c.now });
  l.hit('a');
  assert.equal(l.hit('a').allowed, false);
  l.reset('a');
  assert.equal(l.count('a'), 0);
  assert.equal(l.hit('a').allowed, true);
});

test('count of an unknown key is 0', () => {
  const l = createLimiter({ max: 1, windowMs: 1000 });
  assert.equal(l.count('nobody'), 0);
});
