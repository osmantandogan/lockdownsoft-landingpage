# Bakım Kapısı (Maintenance Gate) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn this repo into a small reverse-proxy "gate" service that shows a maintenance page to visitors, lets logged-in team members through to the app behind it, collects spam-protected contact form submissions, and reports events to Umami from the server.

**Architecture:** One Node.js HTTP server. Every request is classified: gate's own routes (`/_gate/*`), bypass paths, authenticated (proxied to the upstream for the request's Host), or unauthenticated (maintenance page). The core has no look of its own: a `theme/` folder supplies templates and assets. The core branch carries no `theme/`; each `model/<name>` branch is core + its `theme/`. Tests use `test/fixtures/theme/`.

**Tech Stack:** Node.js 22 (ES modules, `node:test`, `node:sqlite`, `node:crypto` scrypt), dependencies limited to `http-proxy-3` and `nodemailer`. Docker (`node:22-alpine`).

**Spec:** `docs/superpowers/specs/2026-12-12-bakim-kapisi-design.md` (Turkish). Read it before any task.

## Global Constraints

- No dependencies beyond `http-proxy-3` and `nodemailer`. No build step. No framework.
- All gate routes live under `/_gate/`. Nothing else may be claimed by the gate.
- Secrets only from environment; never logged, never in the repo. `.env` is git-ignored.
- Fail closed: any doubt about auth or config means "maintenance page", never "proxy".
- Never send form content, e-mail addresses or usernames to Umami.
- User-facing text exists in Turkish and English. Code, comments, commit messages in English. No model names or AI attribution in code or docs.
- Every task: `npm test` green before commit; commit on the current branch only; do not push (the coordinator pushes).
- Spec values, verbatim: session 7 days; login lockout 5 failures / 15 minutes per IP; form limit 3 / hour per IP; minimum fill time 3 seconds; retention 12 months (365 days); default notify address `info@lockdownsoft.tech`; maintenance status 503 with `Retry-After` when an upstream exists, 200 when none.

## Environment variables (single source of truth)

| Name | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | listen port |
| `GATE_ENABLED` | `true` | `false` = transparent pass-through for everyone |
| `UPSTREAM_URL` | – | single upstream, e.g. `http://app:8080` |
| `GATE_ROUTES` | – | `host=url,host=url`; overrides `UPSTREAM_URL` per Host |
| `GATE_USERS` | – | `user:hash,user:hash`; hash = `scrypt.<saltB64url>.<keyB64url>` (no `$`, so env files don't mangle it) |
| `SESSION_SECRET` | – | ≥ 32 chars |
| `SESSION_DAYS` | `7` | |
| `COOKIE_DOMAIN` | – | e.g. `.ldserp.com` |
| `INSECURE_COOKIES` | `false` | `true` drops the `Secure` flag (local dev only) |
| `TRUST_PROXY_HOPS` | `1` | how many trailing `X-Forwarded-For` entries are trusted |
| `BYPASS_PATHS` | – | comma list; `*` suffix wildcard only, e.g. `/api/webhooks/*` |
| `MAINTENANCE_STATUS` | `503` with upstream, `200` without | |
| `RETRY_AFTER` | `3600` | seconds |
| `THEME_DIR` | `./theme` | |
| `DATA_DIR` | `./data` | SQLite file lives here |
| `PROJECT_NAME` | `Lockdown Software Technology` | |
| `CONTACT_EMAIL` | `info@lockdownsoft.tech` | shown on page |
| `LOCATIONS` | `İstanbul, Türkiye\|Welwyn Garden City, UK` | `\|`-separated |
| `ACCENT_COLOR` | – | CSS color; validated against `^#[0-9a-fA-F]{3,8}$` |
| `DEFAULT_SCHEME` | `auto` | `auto` \| `dark` \| `light` |
| `LAUNCH_DATE` | – | ISO 8601; used by countdown theme |
| `TEXT_<KEY>_<TR\|EN>` | – | overrides any key of the theme's `texts.json` |
| `RETENTION_DAYS` | `365` | |
| `NOTIFY_EMAIL` | `info@lockdownsoft.tech` | |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | – | mail disabled when `SMTP_HOST` unset |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | – | layer active only when both set |
| `UMAMI_URL`, `UMAMI_WEBSITE_ID` | – | events sent only when both set |

## File Structure

```
package.json            scripts: start, test, hash-password
src/config.js           loadConfig(env) -> frozen config; throws on invalid
src/passwords.js        hashPassword / verifyPassword (scrypt)
src/tokens.js           sign / verify HMAC tokens (sessions, form timestamp)
src/clientip.js         clientIp(req, hops)
src/ratelimit.js        createLimiter({max, windowMs, now})
src/theme.js            loadTheme(dir), render(template, vars), pickLang(req)
src/proxy.js            createProxy(config) -> {web(req,res,target), ws(req,socket,head,target)}
src/auth.js             login/logout handlers, session read
src/store.js            openStore(dataDir) -> {insert, list, purgeOlderThan, close}
src/spam.js             checkSubmission(...) -> {ok} | {ok:false, layer}
src/mailer.js           createMailer(config) -> {send(submission)}
src/form.js             POST /_gate/form, submissions list + CSV
src/umami.js            createUmami(config, fetchImpl) -> {track(req, name?, data?)}
src/server.js           createServer(config, deps) -> http.Server; request classification
src/index.js            entry: loadConfig, wire deps, listen, purge timer, signals
scripts/hash-password.js  prints a GATE_USERS hash for a password read from stdin
test/fixtures/theme/    minimal page.html, login.html, texts.json, assets/a.txt
test/*.test.js
Dockerfile, .dockerignore, .gitignore, .env.example, README.md (Turkish setup guide)
theme/                  ONLY on model/* branches
```

Theme contract (what `theme/` must contain):

- `page.html` – maintenance page. `login.html` – login screen. `texts.json` – `{ "tr": {...}, "en": {...} }`. `assets/` – served at `/_gate/assets/<file>` without auth.
- Templates use `{{name}}` (HTML-escaped) only. Variables supplied by core: every key of the chosen language's texts as `t_<key>`; `lang`, `other_lang`, `project_name`, `contact_email`, `locations_html` (pre-escaped `<span>` list, inserted with `{{{locations_html}}}` – triple braces = raw, core-generated only), `accent_color`, `default_scheme`, `launch_date`, `show_login` (`"1"`/`""`), `form_ts` (signed timestamp token), `turnstile_site_key`, `flash` (`""`, `sent`, `error_invalid`, `error_rate`, `error_verify`), `login_error` (`""`, `invalid`, `locked`), `year`.
- Conditional blocks: `{{#name}}...{{/name}}` renders when the variable is a non-empty string. No other logic.
- Form contract: `POST /_gate/form` fields `name`, `email`, `message`, `website` (honeypot, must stay empty, visually hidden), `ts` (= `form_ts`), `cf-turnstile-response`. Login contract: `POST /_gate/login` fields `username`, `password`.

## Review Focus

1. Tampered, truncated or garbage `gate_session` cookie → treated as logged out, maintenance page, no 500. (Task 2, 3)
2. Request `Host` not present in `GATE_ROUTES` (or with port / mixed case) → host is normalised; unknown host gets the maintenance page and can never be proxied. (Task 3)
3. Large or streaming bodies through the proxy (100 MB upload, SSE) → streamed, not buffered; gate adds no body limit to proxied traffic. (Task 3)
4. Malformed `GATE_USERS` / short `SESSION_SECRET` while an upstream is configured → process refuses to start with a clear message. (Task 1)
5. Turkish characters and spreadsheet-formula payloads (`=cmd`, `+`, `-`, `@`) in form fields → stored intact, CSV is UTF-8 with BOM and such cells are prefixed with `'`. (Task 5)

---

### Task 1: Project scaffold, config, passwords

**Files:** Create `package.json`, `.gitignore`, `src/config.js`, `src/passwords.js`, `scripts/hash-password.js`, `test/config.test.js`, `test/passwords.test.js`. Delete `index.html`, `logo-1.png` (they stay in git history at commit `5cb9b22` for the theme task).

**Interfaces – Produces:**
- `loadConfig(env: object) -> config` (frozen). Fields: `port`, `gateEnabled`, `routes: Map<host, URL>` (from `GATE_ROUTES`), `defaultUpstream: URL|null`, `hasUpstream: boolean`, `users: Map<username, hash>`, `sessionSecret`, `sessionMs`, `cookieDomain`, `secureCookies`, `trustProxyHops`, `bypassPaths: string[]`, `maintenanceStatus`, `retryAfter`, `themeDir`, `dataDir`, `projectName`, `contactEmail`, `locations: string[]`, `accentColor`, `defaultScheme`, `launchDate`, `textOverrides: {tr:{}, en:{}}`, `retentionDays`, `notifyEmail`, `smtp: {host,port,user,pass,from}|null`, `turnstile: {siteKey,secretKey}|null`, `umami: {url,websiteId}|null`.
- `hashPassword(password: string) -> Promise<string>` returning `scrypt.<salt>.<key>`; `verifyPassword(password, hash) -> Promise<boolean>` (timing-safe; `false` for malformed hash, never throws).

- [ ] **Step 1: Write failing tests** (`node:test`, `assert/strict`):
  - defaults: `loadConfig({})` → `port===3000`, `gateEnabled===true`, `hasUpstream===false`, `maintenanceStatus===200`, `retentionDays===365`, `notifyEmail==='info@lockdownsoft.tech'`, `locations` has 2 entries.
  - with `UPSTREAM_URL`, valid `GATE_USERS` and 32-char secret → `maintenanceStatus===503`, `sessionMs===7*86400000`.
  - throws (message names the variable) when upstream is set and: `SESSION_SECRET` missing or < 32 chars; `GATE_USERS` missing, empty, or any entry not matching `^[A-Za-z0-9._-]{1,64}:scrypt\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$`.
  - no upstream + no users + no secret → does not throw.
  - `GATE_ROUTES="App.Example.com=http://a:1,api.example.com=http://b:2"` → map keys lower-cased; invalid URL throws.
  - `ACCENT_COLOR="red;}"` throws; `TEXT_TITLE_TR="x"` → `textOverrides.tr.title==='x'`.
  - `GATE_ENABLED=false` with upstream and no users → does not throw (gate is off).
  - passwords: round-trip true; wrong password false; `verifyPassword('x','garbage')` false.
- [ ] **Step 2:** `npm test` → fails (modules missing).
- [ ] **Step 3:** Implement. `package.json`: `"type":"module"`, `"engines":{"node":">=22"}`, scripts `start: node src/index.js`, `test: node --test test/`, `hash-password: node scripts/hash-password.js`. scrypt params N=16384, r=8, p=1, 16-byte salt, 32-byte key. `hash-password.js` reads the password from stdin (not argv) and prints the hash.
- [ ] **Step 4:** `npm test` → pass. `echo -n secret | npm run -s hash-password` prints one `scrypt.…` line.
- [ ] **Step 5:** Commit `Scaffold gate service: config and password hashing`.

### Task 2: Tokens, client IP, rate limiter, theme loader

**Files:** Create `src/tokens.js`, `src/clientip.js`, `src/ratelimit.js`, `src/theme.js`, `test/fixtures/theme/{page.html,login.html,texts.json,assets/a.txt}`, tests for each.

**Interfaces – Produces:**
- `sign(payload: object, secret: string) -> string` (base64url JSON + `.` + HMAC-SHA256); `verify(token: string, secret: string) -> object|null` (null on any malformation; timing-safe).
- `clientIp(req, hops: number) -> string`: take `X-Forwarded-For`, pick the entry `hops` from the right; if the header has fewer entries or `hops===0`, use `req.socket.remoteAddress`. Strip `::ffff:`.
- `createLimiter({max, windowMs, now = Date.now}) -> {hit(key) -> {allowed, remaining}, count(key) -> number, reset(key)}`; sliding window, in memory, expired keys evicted.
- `loadTheme(dir) -> {page, login, texts, assetPath(name) -> string|null}` (throws with a clear message if `page.html`, `login.html` or `texts.json` is missing; `assetPath` rejects traversal and returns null for anything outside `assets/`). `render(template, vars) -> string` per the theme contract. `pickLang(req) -> 'tr'|'en'`: `?lang=` query, else `gate_lang` cookie, else `Accept-Language` (first of tr/en found), else `tr`.

- [ ] **Step 1: Failing tests:**
  - tokens: round-trip equals payload; flipped char → null; wrong secret → null; `verify('', s)`, `verify('a.b.c', s)`, `verify(undefined, s)` → null.
  - clientIp: XFF `"1.1.1.1, 2.2.2.2"`, hops 1 → `2.2.2.2`; hops 2 → `1.1.1.1`; hops 3 → socket address; no header → socket address; a client-supplied leading spoofed entry is never returned at hops 1.
  - limiter: max 3 → 4th `allowed===false`; after `windowMs` elapses (injected clock) allowed again; `reset` clears.
  - render: `{{x}}` escapes `<>&"'`; `{{{x}}}` raw; `{{#x}}A{{/x}}` shown only for non-empty; unknown variable renders empty.
  - loadTheme on fixture ok; on empty dir throws; `assetPath('../texts.json')` and `assetPath('/etc/passwd')` → null.
  - pickLang: query beats cookie beats header; `Accept-Language: en-GB,tr;q=0.5` → `en`; none → `tr`; `?lang=de` ignored.
- [ ] **Step 2–4:** fail, implement, pass.
- [ ] **Step 5:** Commit `Add tokens, client IP, rate limiter and theme loader`.

### Task 3: Server core – classification, maintenance page, proxy

**Files:** Create `src/server.js`, `src/proxy.js`, `test/server.test.js`, `test/helpers.js` (starts a throwaway upstream HTTP+WS server and a gate on port 0).

**Interfaces – Consumes:** everything from Tasks 1–2. **Produces:**
- `createServer(config, deps) -> http.Server` where `deps = {theme, proxy, auth, form, umami, limiterLogin, limiterForm}`; missing optional deps (`auth`, `form`, `umami`) behave as no-ops so this task is testable alone. Session check goes through `deps.auth.sessionUser(req) -> string|null`; in this task tests inject a stub.
- `createProxy(config) -> {web(req, res, target: URL), ws(req, socket, head, target: URL)}` built on `http-proxy-3` with `xfwd: true`, `changeOrigin: false`; strips the `gate_session` and `gate_lang` cookies from the forwarded `Cookie` header; upstream error → `502` with a short plain bilingual message.
- `targetFor(config, req) -> URL|null`: Host lower-cased, port stripped; `routes.get(host) ?? defaultUpstream`; when `GATE_ROUTES` is set, unknown hosts get `null`.

Request classification, in order:
1. `GET /_gate/health` → `200 ok`.
2. `gateEnabled===false` and target exists → proxy (including `/_gate/*`).
3. `/_gate/assets/<name>` → theme asset (correct content-type, `Cache-Control: public, max-age=3600`), 404 if missing.
4. other `/_gate/*` → `deps.auth` / `deps.form` handlers; 404 when unhandled.
5. target exists and path matches `bypassPaths` → proxy.
6. target exists and `sessionUser(req)` → proxy.
7. otherwise → maintenance page: `maintenanceStatus`, `Retry-After` (only with 503), `Cache-Control: no-store`, `X-Robots-Tag: noindex` (only with 503), `Content-Type: text/html; charset=utf-8`. `?lang=` also sets the `gate_lang` cookie (1 year). `HEAD` gets headers only. Non-GET/HEAD unauthenticated requests get the same status with the page.
WebSocket `upgrade` follows the same rules 2/5/6; otherwise the socket gets `HTTP/1.1 503` and is destroyed.

Bypass matching: exact path, or prefix when the pattern ends with `*`; compare against the decoded, normalised pathname (reject paths containing `..` segments from bypass).

- [ ] **Step 1: Failing tests:**
  - unauthenticated `GET /`, `/admin/x?y=1`, `POST /api/login`, `GET /_gate/unknown` never reach the upstream (upstream hit counter stays 0); status 503; `Retry-After: 3600`; body contains fixture page marker.
  - no upstream configured → status 200, no `Retry-After`, no `X-Robots-Tag`.
  - stub session user → `GET /x` returns upstream body; upstream receives `X-Forwarded-For`; `gate_session` cookie is absent upstream while other cookies survive.
  - WebSocket: with session, echo works end-to-end; without, connection is refused.
  - bypass `/api/webhooks/*`: `/api/webhooks/stripe` proxied without session; `/api/webhooks/../admin` and `/api/webhooksX` are not.
  - `GATE_ROUTES` with `app.test=…`: `Host: APP.test:8443` proxied (with session); `Host: other.test` → maintenance page even with a valid session.
  - `gateEnabled=false` → everything proxied without session, `/_gate/health` still 200.
  - upstream down → 502, process alive.
  - streaming: 20 MB POST body arrives intact with session (assert byte count and hash); an upstream SSE response delivers its first chunk before the upstream ends the response.
  - `/_gate/assets/a.txt` 200; `/_gate/assets/..%2ftexts.json` 404.
  - `?lang=en` sets `gate_lang=en`.
- [ ] **Step 2–4:** fail, implement, pass.
- [ ] **Step 5:** Commit `Add gate server core with proxying and maintenance page`.

### Task 4: Login, logout, sessions

**Files:** Create `src/auth.js`, `test/auth.test.js`. Modify `src/server.js` only if wiring requires it.

**Interfaces – Produces:** `createAuth(config, {theme, limiter, umami, now}) -> {sessionUser(req) -> string|null, handle(req, res) -> Promise<boolean>}` (`handle` returns false when the path is not an auth route).

Behaviour:
- `GET /_gate/login` → `login.html` (200, `no-store`). If already logged in → 303 to `/`. When `config.users.size===0` → 404.
- `POST /_gate/login` (urlencoded, body limit 8 KB): limiter key = client IP, `max 5`, `windowMs 15 min`, counting failures only. Locked → 429 with `login_error=locked`, password is not checked. Unknown user still runs one scrypt verify against a dummy hash (timing). Success → reset limiter, set cookie `gate_session=<sign({u, exp})>`; `HttpOnly; SameSite=Lax; Path=/; Max-Age=<sessionMs/1000>`; `Secure` unless `INSECURE_COOKIES`; `Domain` when `COOKIE_DOMAIN`; 303 to `/` when an upstream exists, else to `/_gate/submissions`.
- `GET /_gate/logout` → clear cookie, 303 to `/`.
- `sessionUser`: verify token, `exp` in the future, username still present in `config.users`; otherwise null.
- Umami: `login_ok`, `login_failed`, `login_locked` via `umami.track(req, name)` – no username in data.

- [ ] **Step 1: Failing tests:** correct login sets cookie with all listed attributes and then `GET /` reaches upstream; wrong password → 401 with `login_error=invalid` rendered; 5 wrong then correct → 429 and still locked; after 15 min (injected clock) correct works; expired token → maintenance page; token for a user removed from config → maintenance page; garbage cookie values (`gate_session=%%%`, 10 KB of junk) → maintenance page, status not 500; logout clears; no users configured → `/_gate/login` 404; oversized login body → 413.
- [ ] **Step 2–4:** fail, implement, pass.
- [ ] **Step 5:** Commit `Add login, logout and session handling`.

### Task 5: Contact form – store, spam layers, mail, submissions list

**Files:** Create `src/store.js`, `src/spam.js`, `src/mailer.js`, `src/form.js`, `test/store.test.js`, `test/spam.test.js`, `test/form.test.js`.

**Interfaces – Produces:**
- `openStore(dataDir) -> {insert(row) -> id, list({limit=500}) -> row[], setMailStatus(id, status), purgeOlderThan(ms) -> number, close()}`; table `submissions(id INTEGER PK, project, name, email, message, ip, user_agent, lang, created_at INTEGER, mail_status TEXT)`; creates `dataDir` if missing; `node:sqlite` `DatabaseSync`.
- `checkSubmission({fields, ip, now}, {config, limiter, fetchImpl}) -> Promise<{ok:true} | {ok:false, layer:'honeypot'|'timing'|'rate'|'turnstile'|'invalid'}>`. Order: invalid → honeypot → timing → turnstile → rate (rate counted only for submissions that passed the earlier layers).
- `createMailer(config) -> {send(row) -> Promise<void>}` (nodemailer SMTP; no-op resolving when `config.smtp===null`; `Reply-To` = submitter e-mail; subject `[<project>] Yeni form: <name>`; plain text body; header-injection safe: strip CR/LF from name and e-mail).
- `createForm(config, {theme, store, mailer, limiter, auth, umami, fetchImpl, now}) -> {handle(req,res) -> Promise<boolean>, formTs() -> string}`.

Rules (spec values): `name` 1–100 chars, `email` ≤ 254 and matches `^[^\s@]+@[^\s@]+\.[^\s@]+$`, `message` 1–5000; body limit 64 KB (413 above). Honeypot field `website` non-empty → respond exactly like success, store nothing, send nothing. `ts` must verify with `sessionSecret`, be ≥ 3 s and ≤ 24 h old. Turnstile (only when configured): POST `https://challenges.cloudflare.com/turnstile/v0/siteverify` with `secret`, `response`, `remoteip`; missing token, non-success or network error → `turnstile` failure. Rate: 3 per hour per IP → 429.
On success: insert → respond → send mail in the background; mail failure sets `mail_status='failed'` and logs, never affects the response; success sets `'sent'`; no SMTP → `'disabled'`.
Responses: `Accept: application/json` → `{ok:true}` / `{ok:false,error:'invalid'|'rate'|'verify'}` with 200/400/429; otherwise 303 to `/?sent=1` or re-render `page.html` with `flash` and the status code. `timing` and `turnstile` map to `verify`.
`GET /_gate/submissions` (session required, else 303 to `/_gate/login`): core-owned plain HTML table (escaped), newest first, with a CSV link and logout link; bilingual headings. `GET /_gate/submissions.csv`: UTF-8 with BOM, RFC 4180 quoting, cells starting with `= + - @` or tab prefixed with `'`.
Umami: `form_sent`; `spam_blocked` with `{layer}`.
Retention: `purgeOlderThan(retentionDays*86400000)` is called by `index.js` at start and every 24 h (Task 6 wires it; expose it here).

- [ ] **Step 1: Failing tests:**
  - store: insert/list round-trip with `"Şükrü Öğütçü"` and emoji intact; purge removes only old rows; reopening the same dir keeps data.
  - spam, each layer in isolation and in order: honeypot filled → `honeypot`; `ts` 1 s old → `timing`; forged `ts` → `timing`; 25 h old → `timing`; turnstile configured + no token → `turnstile`; fake fetch returning `{success:false}` → `turnstile`; fake fetch throwing → `turnstile`; turnstile not configured → skipped; 4th valid submission in an hour → `rate`; honeypot hits do not consume the rate budget.
  - form HTTP: valid post stores exactly one row with project name, ip, lang; honeypot post returns the success response and stores zero rows; invalid e-mail → 400, zero rows; mailer that rejects → response still success, row `mail_status==='failed'`; JSON and HTML response variants; 65 KB body → 413.
  - submissions: without session → 303 to login; with session → table contains the escaped row (`<script>` in message appears as `&lt;script&gt;`); CSV starts with BOM, a message `=HYPERLINK("x")` is emitted as `'=HYPERLINK(""x"")` inside quotes.
  - mailer: name `"a\r\nBcc: x@y.z"` produces no extra header (use nodemailer `streamTransport` / `jsonTransport` in the test).
- [ ] **Step 2–4:** fail, implement, pass.
- [ ] **Step 5:** Commit `Add contact form with layered spam protection and submissions list`.

### Task 6: Umami events, entry point, Docker, docs

**Files:** Create `src/umami.js`, `src/index.js`, `test/umami.test.js`, `test/e2e.test.js`, `Dockerfile`, `.dockerignore`, `.env.example`, `README.md`. Modify `src/server.js` to call `umami.track(req)` for maintenance page views.

**Interfaces – Produces:** `createUmami(config, fetchImpl = fetch) -> {track(req, name?: string, data?: object) -> void}`.

Behaviour: no-op when `config.umami===null`. Otherwise fire-and-forget `POST <url>/api/send`, JSON `{type:'event', payload:{website, hostname, url: req.url path+query, language, referrer, name?, data?}}`, headers `Content-Type: application/json`, `User-Agent: <visitor UA>`, `X-Forwarded-For: <clientIp>`; 3 s timeout via `AbortSignal.timeout`; all errors caught and logged once per minute at most. Before implementing, confirm the payload and the client-IP header handling against the Umami v3 docs (`/api/send`, `CLIENT_IP_HEADER`); adjust field names if the docs differ and note it in the README. Page views are tracked only for `GET` requests whose `Accept` includes `text/html`, and never for proxied traffic.

`index.js`: `loadConfig(process.env)`; on throw print the message and exit 1; load theme (exit 1 with a clear Turkish+English message if `theme/` is missing: this branch is the core, deploy a `model/*` branch); open store; create limiters (login 5/15 min, form 3/h); wire; listen; purge at start and every 24 h; graceful shutdown on SIGTERM/SIGINT.

`Dockerfile`: `node:22-alpine`, `npm ci --omit=dev`, non-root user, `VOLUME /data`, `ENV DATA_DIR=/data`, `EXPOSE 3000`, `HEALTHCHECK` hitting `/_gate/health` with `wget`, `CMD ["node","src/index.js"]`. Suppress the `node:sqlite` experimental warning with `NODE_OPTIONS=--disable-warning=ExperimentalWarning`.

`README.md` (Turkish, for Osman): what the gate is; choosing a model branch; Coolify setup step by step (new app from this repo → pick `model/…` branch → env vars → persistent storage on `/data` → move the project's domain to the gate → remove the app's own public domain so the gate cannot be bypassed → use the app's internal address as `UPSTREAM_URL`); creating users with `hash-password`; going live (`GATE_ENABLED=false`, then removing the gate); multiple domains and `COOKIE_DOMAIN`; bypass paths; Turnstile keys; SMTP; Umami (including the Umami-side client IP setting); the full env table; how core fixes are merged into model branches. `.env.example` lists every variable with safe placeholder values.

- [ ] **Step 1: Failing tests:**
  - umami: not configured → fetch never called; configured → one call to `<url>/api/send` with visitor UA and IP headers and `payload.website`; `track(req,'spam_blocked',{layer:'rate'})` carries name and data; fetch rejecting or hanging does not throw and does not delay (track returns synchronously).
  - e2e (real modules, fixture theme, fake fetch, temp data dir): visitor sees page → page view tracked once; submits form → row stored, `form_sent` tracked, payload JSON contains none of the submitted name/e-mail/message; logs in → reaches upstream → proxied requests produce no Umami calls; `/_gate/submissions` lists the row.
- [ ] **Step 2–4:** fail, implement, pass.
- [ ] **Step 5:** `docker build -t gate-test .` succeeds; run the image with the fixture theme mounted at `/app/theme` and `PORT=3000`, `curl -i localhost:<port>/` shows 200 and the page, `/_gate/health` 200. Record the commands and output in the task report.
- [ ] **Step 6:** Commit `Add Umami events, entry point, Docker image and setup guide`.

### Task 7: Theme "klasik" (branch `model/klasik`)

Runs after Task 6, on a new branch `model/klasik` created from the core branch tip. Use the `frontend-design:frontend-design` skill.

**Files:** Create `theme/page.html`, `theme/login.html`, `theme/texts.json`, `theme/assets/*` (CSS, JS, `logo-1.png` restored via `git show 5cb9b22:logo-1.png`), `test/theme.test.js`.

**Consumes:** the theme contract above. Reference look: `git show 5cb9b22:index.html` (dark background, drifting outlined shapes on a canvas that react to the pointer, Instrument Serif headline with italic emphasis, DM Sans body, status pill, e-mail card, two locations, footer).

Requirements:
- One layout, two schemes (dark and light) driven by CSS custom properties; `prefers-color-scheme` by default, a toggle button persisted in `localStorage`, and `default_scheme` forcing the initial value when not `auto`. No flash of the wrong scheme. The logo must be legible in both schemes (provide a treatment that works for the existing PNG; do not redraw the logo).
- Content: logo, status pill, headline, subtitle, contact form (name, e-mail, message, hidden honeypot `website`, hidden `ts`, Turnstile widget only when `turnstile_site_key` is set), e-mail link, locations, language switch (`?lang=`), small "Giriş / Sign in" link only when `show_login`, footer with `year` and `project_name`.
- Form submits with `fetch` and `Accept: application/json`, shows inline success/error states in the current language without reload; works as a plain POST without JS (then `flash` renders the state). Honeypot hidden from sight and from assistive tech, with `tabindex="-1"` and `autocomplete="off"`.
- Fonts self-hosted or system fallback only if licensing files are included; otherwise keep Google Fonts with `preconnect` and `display=swap`. No other third-party requests (Turnstile script only when configured).
- Accessible: labelled inputs, visible focus, contrast ≥ 4.5:1 in both schemes, `prefers-reduced-motion` stops the canvas animation, canvas `aria-hidden`. Responsive from 320 px. `accent_color` overrides the accent custom property when set.
- `login.html` matches the look: username, password, error states `invalid` / `locked`, link back.
- `texts.json` holds every visible string in `tr` and `en`; Turkish defaults reuse the current copy ("Geliştirme devam ediyor", "Bir şeyler inşa ediyoruz.", …).

- [ ] **Step 1: Failing test** `test/theme.test.js`: `loadTheme('./theme')` succeeds; `tr` and `en` have identical key sets; rendering `page.html` with full vars contains a form posting to `/_gate/form` with fields `name`, `email`, `message`, `website`, `ts`; login link absent when `show_login` is empty; Turnstile markup absent when the key is empty; `login.html` posts `username` and `password` to `/_gate/login`; no template variable is used that the contract does not define.
- [ ] **Step 2–4:** fail, build the theme, pass.
- [ ] **Step 5:** Run the server locally with this theme (`INSECURE_COOKIES=true`, a throwaway upstream, a test user). With Playwright (pre-installed, `require('playwright')`, `chromium.launch()`), capture screenshots at 1440×900 and 390×844 in dark and light, TR and EN, plus the login page and the form success and error states, at `deviceScaleFactor: 2`, into `docs/screenshots/klasik/`. Check them yourself for overlap, clipping and contrast; fix what is wrong. Drive one real form submission and one real login through the browser and confirm the upstream page appears.
- [ ] **Step 6:** Commit `Add klasik theme with dark and light schemes`.

### Task 8: Theme "geri-sayim" (branch `model/geri-sayim`)

Runs in parallel with Task 7, on a new branch `model/geri-sayim` created from the core branch tip (not from `model/klasik`). Same contract, same requirements, same test and screenshot steps (`docs/screenshots/geri-sayim/`), with these differences:

- A layout visibly distinct from klasik: the countdown (days, hours, minutes, seconds) to `launch_date` is the dominant element; the form is secondary. It must not be the klasik page with a counter added.
- Countdown ticks client-side from the ISO date; digits use tabular figures and do not shift layout; announced politely to screen readers at most once per minute. When `launch_date` is empty, invalid or in the past, the counter is replaced by the text key `soon` ("Çok yakında" / "Coming soon"), including when the date passes while the page is open.
- Supports dark and light schemes with the same toggle behaviour, TR/EN, `accent_color`.
- Extra test assertions: page renders without error for `launch_date` empty; `texts.json` contains `soon`, `days`, `hours`, `minutes`, `seconds` in both languages.
- Extra screenshots: counting state and "soon" state.

- [ ] Steps 1–6 as in Task 7; commit `Add geri-sayim countdown theme`.
