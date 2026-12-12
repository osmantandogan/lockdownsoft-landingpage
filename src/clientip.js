function strip(addr) {
  return addr.startsWith('::ffff:') ? addr.slice(7) : addr;
}

/**
 * Client address as seen by the last `hops` trusted proxies: the entry `hops`
 * places from the right of X-Forwarded-For. Entries further left are
 * client-controlled and never used. Falls back to the socket address when
 * `hops` is 0 or the header has fewer entries.
 */
export function clientIp(req, hops) {
  const socketAddr = strip(req.socket?.remoteAddress ?? '');
  if (!(hops > 0)) return socketAddr;
  const header = req.headers?.['x-forwarded-for'];
  const raw = Array.isArray(header) ? header.join(',') : header;
  if (typeof raw !== 'string') return socketAddr;
  const entries = raw.split(',').map((s) => s.trim()).filter((s) => s !== '');
  if (entries.length < hops) return socketAddr;
  return strip(entries[entries.length - hops]);
}
