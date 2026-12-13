import { clientIp } from './clientip.js';
import { errorMessage, hostOf, splitUrl } from './http.js';

const TIMEOUT_MS = 3000;
const LOG_INTERVAL_MS = 60000;
const MAX = { hostname: 100, language: 35, url: 500, referrer: 500 };

function cut(value, max) {
  return value.length > max ? value.slice(0, max) : value;
}

/** Releases the connection; the answer itself is not needed. Never throws. */
function discard(res) {
  try {
    const p = res?.body?.cancel?.();
    if (p && typeof p.then === 'function') p.then(null, () => {});
  } catch {
    // ignored
  }
}

function header(req, name) {
  const v = req.headers?.[name];
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * Origin + path of an http(s) Referer; query, fragment and credentials are
 * dropped (they can carry e-mail addresses or tokens). '' when unusable.
 */
function referrerOf(req) {
  const raw = header(req, 'referer');
  if (raw === '') return '';
  let url;
  try {
    url = new URL(raw);
  } catch {
    return '';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
  return `${url.origin}${url.pathname}`;
}

/** First language tag of Accept-Language, e.g. `tr-TR`. */
function language(req) {
  const first = header(req, 'accept-language').split(',')[0].split(';')[0].trim();
  return first === '*' ? '' : first;
}

/**
 * Server-side Umami events (`POST <UMAMI_URL>/api/send`). `track(req)` sends
 * a page view, `track(req, name, data?)` a named event. The URL is sent
 * as a path only and the referrer as origin + path, never a query string. Fire-and-forget:
 * returns immediately, never throws; failures are logged at most once a
 * minute. Nothing is sent when Umami is not configured or the visitor sent
 * no User-Agent (Umami drops bot-like requests). Only request metadata is
 * sent: callers must never pass form contents, e-mails or usernames as data.
 * `opts = {log, now}` default to console.error and Date.now.
 */
export function createUmami(config, fetchImpl = fetch, { log = console.error, now = Date.now } = {}) {
  if (config.umami === null) return { track() {} };
  const endpoint = `${config.umami.url.replace(/\/+$/, '')}/api/send`;
  let lastLog = -Infinity;

  function fail(reason) {
    const t = now();
    if (t - lastLog < LOG_INTERVAL_MS) return;
    lastLog = t;
    log(`gate: umami event failed: ${reason}`);
  }

  function track(req, name, data) {
    try {
      const userAgent = header(req, 'user-agent');
      if (userAgent === '') return;
      const payload = {
        website: config.umami.websiteId,
        hostname: cut(hostOf(req) ?? '', MAX.hostname),
        url: cut(splitUrl(req.url).path.split('#')[0] || '/', MAX.url),
      };
      const lang = language(req);
      if (lang !== '') payload.language = cut(lang, MAX.language);
      const referrer = referrerOf(req);
      if (referrer !== '') payload.referrer = cut(referrer, MAX.referrer);
      if (typeof name === 'string' && name !== '') payload.name = name;
      if (data !== undefined) payload.data = data;

      fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': userAgent,
          'X-Forwarded-For': clientIp(req, config.trustProxyHops, log),
        },
        body: JSON.stringify({ type: 'event', payload }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }).then(
        (res) => {
          if (res && res.ok === false) fail(`HTTP ${res.status}`);
          discard(res);
        },
        (err) => fail(errorMessage(err)),
      );
    } catch (err) {
      fail(errorMessage(err));
    }
  }

  return { track };
}
