import { createProxyServer } from 'http-proxy-3';
import { errorMessage } from './http.js';

const GATE_COOKIES = new Set(['gate_session', 'gate_lang']);
const BAD_GATEWAY = '502 Bad Gateway\n'
  + 'Uygulamaya şu anda ulaşılamıyor. Lütfen biraz sonra tekrar deneyin.\n'
  + 'The application cannot be reached right now. Please try again shortly.\n';

/** Removes the gate's own cookies from the request before it is forwarded. */
function stripGateCookies(req) {
  const header = req.headers.cookie;
  if (typeof header !== 'string') return;
  const kept = header.split(';').filter((part) => {
    const eq = part.indexOf('=');
    const name = (eq === -1 ? part : part.slice(0, eq)).trim();
    return name !== '' && !GATE_COOKIES.has(name);
  });
  if (kept.length === 0) delete req.headers.cookie;
  else req.headers.cookie = kept.map((p) => p.trim()).join('; ');
}

/** Port of the Host header, else the scheme's default. */
function hostPort(host, encrypted) {
  const m = typeof host === 'string' ? /:(\d+)$/.exec(host) : null;
  if (m) return m[1];
  return encrypted ? '443' : '80';
}

/**
 * Sets the X-Forwarded-* headers the upstream sees. X-Forwarded-For always
 * gets the peer address appended. With trusted proxies in front
 * (`trustHops > 0`) their Proto/Host/Port values pass through unchanged and
 * are only filled in when absent; with none, client-supplied values are
 * replaced by the gate's own view, so the upstream always gets one value.
 */
function setForwardedHeaders(req, trustHops) {
  const h = req.headers;
  const peer = req.socket?.remoteAddress;
  if (peer) h['x-forwarded-for'] = h['x-forwarded-for'] ? `${h['x-forwarded-for']}, ${peer}` : peer;
  const encrypted = Boolean(req.socket?.encrypted);
  const own = {
    'x-forwarded-proto': encrypted ? 'https' : 'http',
    'x-forwarded-host': h.host,
    'x-forwarded-port': hostPort(h.host, encrypted),
  };
  for (const [name, value] of Object.entries(own)) {
    if (trustHops > 0 && h[name] !== undefined) continue;
    if (value === undefined) delete h[name];
    else h[name] = value;
  }
}

/**
 * Streaming reverse proxy (HTTP and WebSocket). Sets X-Forwarded-* headers
 * (see setForwardedHeaders), keeps the client's Host header and never
 * buffers bodies. `log` (default console.error) receives one line per
 * upstream error, error message only.
 */
export function createProxy(config, { log = console.error } = {}) {
  const trustHops = config.trustProxyHops;
  const proxy = createProxyServer({ xfwd: false, changeOrigin: false });
  // Errors are handled per call; this keeps a stray event from crashing the process.
  proxy.on('error', (err) => log(`gate: proxy error: ${errorMessage(err)}`));

  function prepare(req) {
    stripGateCookies(req);
    setForwardedHeaders(req, trustHops);
  }

  return {
    web(req, res, target) {
      prepare(req);
      proxy.web(req, res, { target }, (err) => {
        log(`gate: upstream request failed: ${errorMessage(err)}`);
        if (res.headersSent) {
          res.destroy();
          return;
        }
        res.writeHead(502, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Length': Buffer.byteLength(BAD_GATEWAY),
        });
        res.end(req.method === 'HEAD' ? undefined : BAD_GATEWAY);
      });
    },
    ws(req, socket, head, target) {
      prepare(req);
      proxy.ws(req, socket, head, { target }, (err) => {
        log(`gate: upstream websocket failed: ${errorMessage(err)}`);
        socket.destroy();
      });
    },
  };
}
