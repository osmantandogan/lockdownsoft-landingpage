const SHORT_HEADER_WARNING = 'gate: X-Forwarded-For has fewer entries than TRUST_PROXY_HOPS; '
  + 'using the connection address, so visitors may share one rate-limit key '
  + '(check TRUST_PROXY_HOPS)';

/** Log functions that have already received the warning (once per process in production). */
const warned = new WeakSet();

function strip(addr) {
  return addr.startsWith('::ffff:') ? addr.slice(7) : addr;
}

function fallback(socketAddr, log) {
  if (typeof log === 'function' && !warned.has(log)) {
    warned.add(log);
    log(SHORT_HEADER_WARNING);
  }
  return socketAddr;
}

/**
 * Client address as seen by the last `hops` trusted proxies: the entry `hops`
 * places from the right of X-Forwarded-For. Entries further left are
 * client-controlled and never used. Falls back to the socket address when
 * `hops` is 0 or the header has fewer entries; the latter is logged once
 * per `log` function (all modules share one in production), without any
 * address.
 */
export function clientIp(req, hops, log) {
  const socketAddr = strip(req.socket?.remoteAddress ?? '');
  if (!(hops > 0)) return socketAddr;
  const header = req.headers?.['x-forwarded-for'];
  const raw = Array.isArray(header) ? header.join(',') : header;
  if (typeof raw !== 'string') return fallback(socketAddr, log);
  const entries = raw.split(',').map((s) => s.trim()).filter((s) => s !== '');
  if (entries.length < hops) return fallback(socketAddr, log);
  return strip(entries[entries.length - hops]);
}
