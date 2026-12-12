import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clientIp } from '../src/clientip.js';

function req(xff, remote = '9.9.9.9') {
  const headers = xff === undefined ? {} : { 'x-forwarded-for': xff };
  return { headers, socket: { remoteAddress: remote } };
}

test('hops 1 takes the rightmost entry', () => {
  assert.equal(clientIp(req('1.1.1.1, 2.2.2.2'), 1), '2.2.2.2');
});

test('hops 2 takes the second entry from the right', () => {
  assert.equal(clientIp(req('1.1.1.1, 2.2.2.2'), 2), '1.1.1.1');
});

test('more hops than entries falls back to the socket address', () => {
  assert.equal(clientIp(req('1.1.1.1, 2.2.2.2'), 3), '9.9.9.9');
});

test('no header falls back to the socket address', () => {
  assert.equal(clientIp(req(undefined), 1), '9.9.9.9');
  assert.equal(clientIp(req(''), 1), '9.9.9.9');
});

test('hops 0 ignores the header', () => {
  assert.equal(clientIp(req('1.1.1.1'), 0), '9.9.9.9');
});

test('a client-supplied leading entry is never returned at hops 1', () => {
  // Client sends "6.6.6.6"; the trusted proxy appends the real peer address.
  assert.equal(clientIp(req('6.6.6.6, 3.3.3.3'), 1), '3.3.3.3');
  assert.equal(clientIp(req('6.6.6.6,7.7.7.7,  3.3.3.3'), 1), '3.3.3.3');
});

test('IPv4-mapped IPv6 prefix is stripped', () => {
  assert.equal(clientIp(req(undefined, '::ffff:10.0.0.1'), 1), '10.0.0.1');
  assert.equal(clientIp(req('::ffff:4.4.4.4'), 1), '4.4.4.4');
  assert.equal(clientIp(req(undefined, '::1'), 1), '::1');
});

test('missing socket address yields an empty string', () => {
  assert.equal(clientIp({ headers: {}, socket: {} }, 1), '');
});
