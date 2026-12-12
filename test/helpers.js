import http from 'node:http';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { loadTheme } from '../src/theme.js';
import { createProxy } from '../src/proxy.js';
import { createServer } from '../src/server.js';

export const FIXTURE_THEME = fileURLToPath(new URL('./fixtures/theme/', import.meta.url));
export const PAGE_MARKER = '<!-- FIXTURE-PAGE -->';
export const SESSION_COOKIE = 'gate_session=valid-session';

// Syntactically valid entry; never verified in these tests.
const FAKE_USERS = 'osman:scrypt.AAAAAAAAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const SECRET = 'test-secret-test-secret-test-secret-0123';
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** Tracks every socket so close() can tear down keep-alive and upgraded ones. */
function closable(server) {
  const sockets = new Set();
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  return () => new Promise((resolve) => {
    for (const s of sockets) s.destroy();
    server.close(() => resolve());
  });
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

/** Server-side WebSocket text frame (unmasked). */
function wsFrame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

/** Parses complete client frames from buf; returns {frames, rest}. */
function parseFrames(buf) {
  const frames = [];
  let off = 0;
  while (buf.length - off >= 2) {
    const opcode = buf[off] & 0x0f;
    const masked = (buf[off + 1] & 0x80) !== 0;
    let len = buf[off + 1] & 0x7f;
    let pos = off + 2;
    if (len === 126) {
      if (buf.length < pos + 2) break;
      len = buf.readUInt16BE(pos);
      pos += 2;
    } else if (len === 127) {
      if (buf.length < pos + 8) break;
      len = Number(buf.readBigUInt64BE(pos));
      pos += 8;
    }
    const maskLen = masked ? 4 : 0;
    if (buf.length < pos + maskLen + len) break;
    const mask = masked ? buf.subarray(pos, pos + 4) : null;
    pos += maskLen;
    const payload = Buffer.from(buf.subarray(pos, pos + len));
    if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
    frames.push({ opcode, payload });
    off = pos + len;
  }
  return { frames, rest: buf.subarray(off) };
}

/**
 * Throwaway upstream. Records every request (method, url, headers) in
 * `requests`. Routes: `/upload` hashes the body, `/sse` sends one event and
 * waits for `endSse()`, anything else echoes `UPSTREAM <method> <url>`.
 * Upgrade requests get a minimal WebSocket echo server.
 */
export async function startUpstream() {
  const requests = [];
  let sseRes = null;
  let sseWaiter = null;
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, headers: req.headers });
    if (req.url === '/upload') {
      const hash = createHash('sha256');
      let bytes = 0;
      req.on('data', (c) => { bytes += c.length; hash.update(c); });
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ bytes, sha256: hash.digest('hex') }));
      });
      return;
    }
    if (req.url === '/sse') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write('data: one\n\n');
      sseRes = res;
      return;
    }
    req.resume();
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(`UPSTREAM ${req.method} ${req.url}`);
  });
  server.on('upgrade', (req, socket) => {
    requests.push({ method: req.method, url: req.url, headers: req.headers, upgrade: true });
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + WS_GUID).digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
      + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
    let buf = Buffer.alloc(0);
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      const parsed = parseFrames(Buffer.concat([buf, chunk]));
      buf = parsed.rest;
      for (const f of parsed.frames) {
        if (f.opcode === 0x8) {
          socket.end(wsFrame(0x8, f.payload));
          return;
        }
        if (f.opcode === 0x9) socket.write(wsFrame(0xa, f.payload));
        else if (f.opcode === 0x1 || f.opcode === 0x2) socket.write(wsFrame(f.opcode, f.payload));
      }
    });
  });
  const close = closable(server);
  const port = await listen(server);
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    requests,
    get hits() { return requests.length; },
    endSse() {
      if (sseRes) sseRes.end('data: two\n\n');
    },
    close,
  };
}

/** A free port with nothing listening on it. */
export async function deadPort() {
  const server = http.createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/**
 * Starts a gate on port 0 with the fixture theme. `env` is merged over a
 * base environment (users + secret); `deps` over {theme, proxy, auth}.
 * The default auth stub accepts exactly SESSION_COOKIE. Error lines the
 * gate and proxy would log are collected in `logs` instead of printed.
 */
export async function startGate(env = {}, deps = {}) {
  const config = loadConfig({
    GATE_USERS: FAKE_USERS,
    SESSION_SECRET: SECRET,
    THEME_DIR: FIXTURE_THEME,
    ...env,
  });
  const auth = {
    sessionUser: (req) => ((req.headers.cookie ?? '').split(/;\s*/).includes(SESSION_COOKIE) ? 'osman' : null),
    handle: async () => false,
  };
  const logs = [];
  const log = (line) => logs.push(line);
  const server = createServer(config, {
    theme: loadTheme(FIXTURE_THEME),
    proxy: createProxy(config, { log }),
    auth,
    log,
    ...deps,
  });
  const close = closable(server);
  const port = await listen(server);
  return { port, config, server, close, logs, url: `http://127.0.0.1:${port}` };
}

/**
 * Plain HTTP request without connection reuse. Resolves with
 * {status, headers, body (string)}. `body` may be a string or Buffer.
 */
export function request(port, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}
