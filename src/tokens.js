import { createHmac, timingSafeEqual } from 'node:crypto';

const B64URL = /^[A-Za-z0-9_-]+$/;

function mac(body, secret) {
  return createHmac('sha256', secret).update(body).digest('base64url');
}

/** Returns `<base64url JSON>.<base64url HMAC-SHA256 of the first part>`. */
export function sign(payload, secret) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${body}.${mac(body, secret)}`;
}

/**
 * Returns the payload object, or null for any malformed, tampered or
 * wrongly signed token. Never throws.
 */
export function verify(token, secret) {
  try {
    if (typeof token !== 'string' || typeof secret !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [body, given] = parts;
    if (!B64URL.test(body) || !B64URL.test(given)) return null;
    // Compare the canonical encodings so non-canonical trailing bits cannot pass.
    const expected = Buffer.from(mac(body, secret));
    const actual = Buffer.from(given);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null;
    return payload;
  } catch {
    return null;
  }
}
