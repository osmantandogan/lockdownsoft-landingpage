/**
 * In-memory sliding-window limiter. Each key keeps the timestamps of its
 * accepted hits inside the window; blocked hits are not recorded, so a
 * lockout ends `windowMs` after the hit that filled the window.
 */
export function createLimiter({ max, windowMs, now = Date.now }) {
  const hits = new Map();
  let lastSweep = now();

  function live(key, t) {
    const list = hits.get(key);
    if (!list) return null;
    const cutoff = t - windowMs;
    while (list.length > 0 && list[0] <= cutoff) list.shift();
    if (list.length === 0) {
      hits.delete(key);
      return null;
    }
    return list;
  }

  function sweep(t) {
    if (t - lastSweep < windowMs) return;
    lastSweep = t;
    for (const key of hits.keys()) live(key, t);
  }

  return {
    hit(key) {
      const t = now();
      sweep(t);
      const list = live(key, t) ?? [];
      if (list.length >= max) return { allowed: false, remaining: 0 };
      list.push(t);
      hits.set(key, list);
      return { allowed: true, remaining: max - list.length };
    },
    count(key) {
      return live(key, now())?.length ?? 0;
    },
    reset(key) {
      hits.delete(key);
    },
  };
}
