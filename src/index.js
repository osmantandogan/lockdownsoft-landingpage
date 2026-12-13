import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { loadTheme } from './theme.js';
import { openStore } from './store.js';
import { createLimiter } from './ratelimit.js';
import { createProxy } from './proxy.js';
import { createAuth, LOGIN_LIMIT } from './auth.js';
import { createMailer } from './mailer.js';
import { createForm } from './form.js';
import { FORM_LIMIT } from './spam.js';
import { createUmami } from './umami.js';
import { createServer } from './server.js';
import { errorMessage } from './http.js';

const DAY_MS = 86400000;
const PURGE_INTERVAL_MS = DAY_MS;
const SHUTDOWN_GRACE_MS = 8000;

// Server timeouts. Node's default requestTimeout (5 min) counts until the
// whole request body has arrived, so it would cut long proxied uploads; it
// is turned off. Gate-owned bodies (login, form) have their own short read
// deadline in readBody, and any response the gate serves itself while a
// declared body is still unread closes the connection (server.js), so an
// unauthenticated client cannot hold a socket by trickling a body.
// headersTimeout drops clients that never finish their headers (slowloris).
// keepAliveTimeout bounds idle keep-alive connections; it is kept above the
// usual reverse-proxy idle timeout (Traefik: 90 s) so the proxy never reuses
// a connection the gate has just closed. None of these touch response
// streams (SSE) or upgraded WebSocket connections. Responses the gate serves
// itself (pages, assets) additionally get an idle limit in server.js, so a
// client that stops reading cannot hold the socket; proxied ones do not.
const HEADERS_TIMEOUT_MS = 30000;
const REQUEST_TIMEOUT_MS = 0;
const KEEP_ALIVE_TIMEOUT_MS = 95000;

const NO_THEME = (dir) => [
  `Tema klasörü bulunamadı: ${dir}`,
  'Bu dal yalnızca çekirdektir ve tema içermez. Coolify\'da bir model dalı seçin',
  '(örneğin model/klasik ya da model/geri-sayim) veya THEME_DIR ile bir tema klasörü gösterin.',
  '',
  `Theme folder not found: ${dir}`,
  'This branch is the core only and carries no theme. Deploy a model branch',
  '(for example model/klasik or model/geri-sayim) or point THEME_DIR at a theme folder.',
].join('\n');

/**
 * Wires every module into one gate. Throws when the theme cannot be loaded
 * or the data folder cannot be opened. `opts = {fetchImpl, now, log}` are
 * for tests. Returns {server, store, close()}; the caller listens.
 */
export function createGate(config, { fetchImpl = fetch, now = Date.now, log = console.error } = {}) {
  const theme = loadTheme(config.themeDir);
  const store = openStore(config.dataDir);
  const limiterLogin = createLimiter({ ...LOGIN_LIMIT, now });
  const limiterForm = createLimiter({ ...FORM_LIMIT, now });
  const umami = createUmami(config, fetchImpl, { log, now });
  const auth = createAuth(config, { theme, limiter: limiterLogin, umami, now, log });
  const form = createForm(config, {
    theme, store, mailer: createMailer(config), limiter: limiterForm, auth, umami, fetchImpl, now, log,
  });
  const server = createServer(config, {
    theme, proxy: createProxy(config, { log }), auth, form, umami, limiterLogin, limiterForm, log,
  });
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;

  let closed = false;
  function close() {
    return new Promise((done) => {
      if (closed) {
        done();
        return;
      }
      closed = true;
      const force = setTimeout(() => server.closeAllConnections(), SHUTDOWN_GRACE_MS);
      force.unref();
      server.close(() => {
        clearTimeout(force);
        store.close();
        done();
      });
      server.closeIdleConnections();
    });
  }
  return { server, store, close };
}

function purge(store, config) {
  try {
    const removed = store.purgeOlderThan(config.retentionDays * DAY_MS);
    if (removed > 0) console.log(`gate: removed ${removed} submission(s) older than ${config.retentionDays} days`);
  } catch (err) {
    console.error(`gate: purging old submissions failed: ${errorMessage(err)}`);
  }
}

function fatal(message) {
  console.error(message);
  process.exit(1);
}

function main() {
  let config;
  try {
    config = loadConfig(process.env);
  } catch (err) {
    fatal(errorMessage(err));
  }
  if (!existsSync(config.themeDir)) fatal(NO_THEME(resolve(config.themeDir)));

  let gate;
  try {
    gate = createGate(config);
  } catch (err) {
    fatal(`gate: cannot start: ${errorMessage(err)}`);
  }

  purge(gate.store, config);
  const purgeTimer = setInterval(() => purge(gate.store, config), PURGE_INTERVAL_MS);
  purgeTimer.unref();

  gate.server.on('error', (err) => fatal(`gate: cannot listen on port ${config.port}: ${errorMessage(err)}`));
  gate.server.listen(config.port, () => {
    const mode = !config.gateEnabled ? 'pass-through' : config.hasUpstream ? 'gate' : 'page only';
    console.log(`gate: listening on port ${config.port} (${mode})`);
  });

  let stopping = false;
  function shutdown() {
    if (stopping) return;
    stopping = true;
    clearInterval(purgeTimer);
    // Upgraded WebSocket connections are not tracked by the server; exit
    // anyway once the grace period is over.
    setTimeout(() => process.exit(0), SHUTDOWN_GRACE_MS + 1000).unref();
    gate.close().then(() => process.exit(0));
  }
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

function isEntryPoint() {
  try {
    return process.argv[1] !== undefined
      && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) main();
