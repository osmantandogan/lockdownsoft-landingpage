import { sign, verify } from './tokens.js';

/** Contact form limit: 3 accepted submissions per IP per hour. */
export const FORM_LIMIT = Object.freeze({ max: 3, windowMs: 3600 * 1000 });
export const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

const MIN_AGE_MS = 3000;
const MAX_AGE_MS = 24 * 3600 * 1000;
const TURNSTILE_TIMEOUT_MS = 10000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Purpose marker of form timestamp tokens; session cookies carry another. */
const FORM_PURPOSE = 'form';

/** Signed form timestamp token for time `t` (ms). */
export function formToken(t, secret) {
  return sign({ p: FORM_PURPOSE, ft: t }, secret);
}

function chars(s) {
  return [...s].length;
}

function isValid({ name, email, message }) {
  if (typeof name !== 'string' || typeof email !== 'string' || typeof message !== 'string') return false;
  const n = chars(name.trim());
  const m = chars(message.trim());
  const e = email.trim();
  return n >= 1 && n <= 100 && m >= 1 && chars(message) <= 5000 && e.length <= 254 && EMAIL.test(e);
}

function timingOk(ts, secret, now) {
  if (typeof secret !== 'string' || secret === '') return false;
  const payload = verify(ts, secret);
  if (payload === null || payload.p !== FORM_PURPOSE) return false;
  if (typeof payload.ft !== 'number' || !Number.isFinite(payload.ft)) return false;
  const age = now - payload.ft;
  return age >= MIN_AGE_MS && age <= MAX_AGE_MS;
}

async function turnstileOk(turnstile, token, ip, fetchImpl) {
  if (typeof token !== 'string' || token === '') return false;
  try {
    const res = await fetchImpl(SITEVERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret: turnstile.secretKey, response: token, remoteip: ip }).toString(),
      signal: AbortSignal.timeout(TURNSTILE_TIMEOUT_MS),
    });
    const data = await res.json();
    return data?.success === true;
  } catch {
    return false;
  }
}

/**
 * Runs the spam layers in order: invalid, honeypot, timing, turnstile (only
 * when configured), rate. The rate limiter is hit only by submissions that
 * passed every earlier layer. `fields` holds the raw form values; `now` is
 * the current time in ms. `secret` (optional) overrides
 * `config.sessionSecret` for the timestamp token.
 */
export async function checkSubmission({ fields, ip, now }, { config, limiter, fetchImpl = fetch, secret }) {
  if (!isValid(fields)) return { ok: false, layer: 'invalid' };
  if (typeof fields.website === 'string' && fields.website !== '') return { ok: false, layer: 'honeypot' };
  if (!timingOk(fields.ts, secret ?? config.sessionSecret, now)) return { ok: false, layer: 'timing' };
  if (config.turnstile && !(await turnstileOk(config.turnstile, fields['cf-turnstile-response'], ip, fetchImpl))) {
    return { ok: false, layer: 'turnstile' };
  }
  if (!limiter.hit(ip).allowed) return { ok: false, layer: 'rate' };
  return { ok: true };
}
