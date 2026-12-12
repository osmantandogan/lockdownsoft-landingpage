import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readBody, BODY_TIMEOUT_MS } from '../src/http.js';

function fakeReq(headers = {}) {
  const req = new EventEmitter();
  req.headers = headers;
  req.pause = () => {};
  return req;
}

test('readBody resolves with the body when it completes in time', async () => {
  const req = fakeReq();
  const p = readBody(req, 100, 1000);
  req.emit('data', Buffer.from('a=1'));
  req.emit('end');
  assert.equal(await p, 'a=1');
});

test('readBody gives up on a body that trickles in too slowly (slow client)', async () => {
  const req = fakeReq();
  const start = Date.now();
  const p = readBody(req, 100, 50);
  req.emit('data', Buffer.from('a='));
  assert.equal(await p, null, 'treated like a failed request');
  assert.ok(Date.now() - start < 1000);
  req.emit('data', Buffer.from('late'));
  req.emit('end');
});

test('the default body deadline is short but generous for small forms', () => {
  assert.ok(BODY_TIMEOUT_MS >= 5000 && BODY_TIMEOUT_MS <= 60000);
});
