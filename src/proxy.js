import { createProxyServer } from 'http-proxy-3';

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

const message = (err) => (err instanceof Error ? err.message : String(err));

/**
 * Streaming reverse proxy (HTTP and WebSocket). Adds X-Forwarded-* headers,
 * keeps the client's Host header and never buffers bodies. `log` (default
 * console.error) receives one line per upstream error, error message only.
 */
export function createProxy(_config, { log = console.error } = {}) {
  const proxy = createProxyServer({ xfwd: true, changeOrigin: false });
  // Errors are handled per call; this keeps a stray event from crashing the process.
  proxy.on('error', (err) => log(`gate: proxy error: ${message(err)}`));

  return {
    web(req, res, target) {
      stripGateCookies(req);
      proxy.web(req, res, { target }, (err) => {
        log(`gate: upstream request failed: ${message(err)}`);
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
      stripGateCookies(req);
      proxy.ws(req, socket, head, { target }, (err) => {
        log(`gate: upstream websocket failed: ${message(err)}`);
        socket.destroy();
      });
    },
  };
}
