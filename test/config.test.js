import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';

const HASH = 'scrypt.c2FsdHNhbHRzYWx0c2FsdA.a2V5a2V5a2V5a2V5a2V5a2V5a2V5a2V5a2V5a2V5a2U';
const SECRET = 'config-test-secret-config-test-secret-01';
const withUpstream = (extra = {}) => ({
  UPSTREAM_URL: 'http://app:8080',
  GATE_USERS: `alice:${HASH}`,
  SESSION_SECRET: SECRET,
  ...extra,
});

test('defaults', () => {
  const c = loadConfig({});
  assert.equal(c.port, 3000);
  assert.equal(c.gateEnabled, true);
  assert.equal(c.hasUpstream, false);
  assert.equal(c.defaultUpstream, null);
  assert.equal(c.routes.size, 0);
  assert.equal(c.maintenanceStatus, 200);
  assert.equal(c.retryAfter, 3600);
  assert.equal(c.retentionDays, 365);
  assert.equal(c.notifyEmail, 'info@lockdownsoft.tech');
  assert.equal(c.contactEmail, 'info@lockdownsoft.tech');
  assert.equal(c.projectName, 'Lockdown Software Technology');
  assert.deepEqual(c.locations, ['İstanbul, Türkiye', 'Welwyn Garden City, UK']);
  assert.equal(c.sessionMs, 7 * 86400000);
  assert.equal(c.secureCookies, true);
  assert.equal(c.trustProxyHops, 1);
  assert.deepEqual(c.bypassPaths, []);
  assert.equal(c.themeDir, './theme');
  assert.equal(c.dataDir, './data');
  assert.equal(c.defaultScheme, 'auto');
  assert.equal(c.accentColor, null);
  assert.equal(c.launchDate, null);
  assert.equal(c.cookieDomain, null);
  assert.deepEqual(c.textOverrides, { tr: {}, en: {} });
  assert.equal(c.smtp, null);
  assert.equal(c.turnstile, null);
  assert.equal(c.umami, null);
  assert.equal(c.users.size, 0);
});

test('config is frozen', () => {
  const c = loadConfig({});
  assert.ok(Object.isFrozen(c));
  assert.throws(() => { 'use strict'; c.port = 1; }, TypeError);
});

test('with upstream, users and secret: 503 and 7-day session', () => {
  const c = loadConfig(withUpstream());
  assert.equal(c.hasUpstream, true);
  assert.equal(c.defaultUpstream.href, 'http://app:8080/');
  assert.equal(c.maintenanceStatus, 503);
  assert.equal(c.sessionMs, 7 * 86400000);
  assert.equal(c.users.get('alice'), HASH);
  assert.equal(c.sessionSecret, SECRET);
});

test('MAINTENANCE_STATUS overrides the default', () => {
  assert.equal(loadConfig(withUpstream({ MAINTENANCE_STATUS: '200' })).maintenanceStatus, 200);
  assert.throws(() => loadConfig({ MAINTENANCE_STATUS: 'abc' }), /MAINTENANCE_STATUS/);
});

test('throws naming SESSION_SECRET when upstream set and secret missing or short', () => {
  const { SESSION_SECRET, ...noSecret } = withUpstream();
  assert.throws(() => loadConfig(noSecret), /SESSION_SECRET/);
  assert.throws(() => loadConfig(withUpstream({ SESSION_SECRET: 'a'.repeat(31) })), /SESSION_SECRET/);
});

test('throws naming GATE_USERS when upstream set and users missing, empty or malformed', () => {
  const { GATE_USERS, ...noUsers } = withUpstream();
  assert.throws(() => loadConfig(noUsers), /GATE_USERS/);
  for (const bad of [
    '',
    '   ',
    'alice',
    'alice:',
    `alice:${HASH},`,
    `alice:${HASH},bob`,
    `alice:$scrypt$abc`,
    `al ice:${HASH}`,
    `${'a'.repeat(65)}:${HASH}`,
    `alice:scrypt.abc`,
    `alice:scrypt.a$b.c`,
  ]) {
    assert.throws(() => loadConfig(withUpstream({ GATE_USERS: bad })), /GATE_USERS/, `value: ${bad}`);
  }
});

test('several users parse into the map', () => {
  const c = loadConfig(withUpstream({ GATE_USERS: `alice:${HASH}, bob.x_1-2:${HASH}` }));
  assert.deepEqual([...c.users.keys()], ['alice', 'bob.x_1-2']);
});

test('routes alone count as upstream and require users and secret', () => {
  assert.throws(() => loadConfig({ GATE_ROUTES: 'a.example.com=http://a:1' }), /SESSION_SECRET|GATE_USERS/);
});

test('no upstream + no users + no secret does not throw', () => {
  assert.doesNotThrow(() => loadConfig({ GATE_USERS: '', SESSION_SECRET: '' }));
});

test('GATE_ROUTES: keys lower-cased, values URLs; overrides per host', () => {
  const c = loadConfig(withUpstream({
    UPSTREAM_URL: '',
    GATE_ROUTES: 'App.Example.com=http://a:1, api.example.com=http://b:2',
  }));
  assert.equal(c.hasUpstream, true);
  assert.equal(c.defaultUpstream, null);
  assert.deepEqual([...c.routes.keys()], ['app.example.com', 'api.example.com']);
  assert.ok(c.routes.get('app.example.com') instanceof URL);
  assert.equal(c.routes.get('app.example.com').href, 'http://a:1/');
  assert.equal(c.routes.get('api.example.com').href, 'http://b:2/');
});

test('invalid GATE_ROUTES throws naming the variable', () => {
  for (const bad of ['a.example.com=not a url', 'a.example.com', '=http://a:1', 'a.example.com=ftp://a']) {
    assert.throws(() => loadConfig(withUpstream({ GATE_ROUTES: bad })), /GATE_ROUTES/, `value: ${bad}`);
  }
});

test('invalid UPSTREAM_URL throws naming the variable', () => {
  assert.throws(() => loadConfig(withUpstream({ UPSTREAM_URL: 'nope' })), /UPSTREAM_URL/);
});

test('ACCENT_COLOR is validated', () => {
  assert.throws(() => loadConfig({ ACCENT_COLOR: 'red;}' }), /ACCENT_COLOR/);
  assert.throws(() => loadConfig({ ACCENT_COLOR: 'red' }), /ACCENT_COLOR/);
  assert.equal(loadConfig({ ACCENT_COLOR: '#0af' }).accentColor, '#0af');
  assert.equal(loadConfig({ ACCENT_COLOR: '#00AAFF80' }).accentColor, '#00AAFF80');
});

test('TEXT_<KEY>_<LANG> overrides', () => {
  const c = loadConfig({ TEXT_TITLE_TR: 'x', TEXT_FORM_SUBMIT_EN: 'Send it' });
  assert.equal(c.textOverrides.tr.title, 'x');
  assert.equal(c.textOverrides.en.form_submit, 'Send it');
});

test('GATE_ENABLED=false with upstream and no users does not throw', () => {
  const c = loadConfig({ GATE_ENABLED: 'false', UPSTREAM_URL: 'http://app:8080' });
  assert.equal(c.gateEnabled, false);
  assert.equal(c.hasUpstream, true);
});

test('GATE_ENABLED accepts only true/false', () => {
  assert.throws(() => loadConfig({ GATE_ENABLED: 'off' }), /GATE_ENABLED/);
});

test('numeric and enum variables are parsed and validated', () => {
  const c = loadConfig({
    PORT: '8081', SESSION_DAYS: '2', TRUST_PROXY_HOPS: '0', RETRY_AFTER: '60',
    RETENTION_DAYS: '30', DEFAULT_SCHEME: 'dark', INSECURE_COOKIES: 'true',
  });
  assert.equal(c.port, 8081);
  assert.equal(c.sessionMs, 2 * 86400000);
  assert.equal(c.trustProxyHops, 0);
  assert.equal(c.retryAfter, 60);
  assert.equal(c.retentionDays, 30);
  assert.equal(c.defaultScheme, 'dark');
  assert.equal(c.secureCookies, false);
  assert.throws(() => loadConfig({ PORT: 'x' }), /PORT/);
  assert.throws(() => loadConfig({ PORT: '70000' }), /PORT/);
  assert.throws(() => loadConfig({ SESSION_DAYS: '0' }), /SESSION_DAYS/);
  assert.throws(() => loadConfig({ TRUST_PROXY_HOPS: '-1' }), /TRUST_PROXY_HOPS/);
  assert.throws(() => loadConfig({ DEFAULT_SCHEME: 'blue' }), /DEFAULT_SCHEME/);
  assert.throws(() => loadConfig({ INSECURE_COOKIES: 'yes' }), /INSECURE_COOKIES/);
});

test('BYPASS_PATHS: comma list, * only as suffix', () => {
  const c = loadConfig({ BYPASS_PATHS: '/health, /api/webhooks/*' });
  assert.deepEqual(c.bypassPaths, ['/health', '/api/webhooks/*']);
  assert.throws(() => loadConfig({ BYPASS_PATHS: '/a/*/b' }), /BYPASS_PATHS/);
  assert.throws(() => loadConfig({ BYPASS_PATHS: 'health' }), /BYPASS_PATHS/);
});

test('LOCATIONS, COOKIE_DOMAIN, LAUNCH_DATE', () => {
  const c = loadConfig({ LOCATIONS: 'A | B|C', COOKIE_DOMAIN: '.ldserp.com', LAUNCH_DATE: '2027-01-01T00:00:00Z' });
  assert.deepEqual(c.locations, ['A', 'B', 'C']);
  assert.equal(c.cookieDomain, '.ldserp.com');
  assert.equal(c.launchDate, '2027-01-01T00:00:00.000Z');
  assert.throws(() => loadConfig({ LAUNCH_DATE: 'soon' }), /LAUNCH_DATE/);
});

test('LAUNCH_DATE accepts full ISO timestamps with Z or an offset and normalises them', () => {
  for (const [value, iso] of [
    ['2027-01-21T10:00:00+03:00', '2027-01-21T07:00:00.000Z'],
    ['2027-01-21T07:00Z', '2027-01-21T07:00:00.000Z'],
    ['2027-01-21T10:00+03:00', '2027-01-21T07:00:00.000Z'],
    ['2027-01-21T02:30:15-05:00', '2027-01-21T07:30:15.000Z'],
    [' 2027-01-21T07:00:00Z ', '2027-01-21T07:00:00.000Z'],
  ]) {
    assert.equal(loadConfig({ LAUNCH_DATE: value }).launchDate, iso, `value: ${value}`);
  }
});

test('LAUNCH_DATE rejects date-only, offset-less and non-ISO forms with an example', () => {
  for (const bad of [
    '2027-01-21',
    '2027-01-21T10:00',
    '2027-01-21T10:00:00',
    '2027-01-21 10:00:00+03:00',
    '2027-01-21T10:00:00+0300',
    '2027-01-21T10:00:00z',
    '21.01.2027 10:00',
    'Jan 21 2027 10:00 GMT+0300',
    '1800514800000',
    '2027-02-30T10:00Z',
    '2027-13-01T10:00Z',
    '2027-01-21T24:00Z',
    '2027-01-21T10:60Z',
    '2027-01-21T10:00:00+24:00',
  ]) {
    assert.throws(() => loadConfig({ LAUNCH_DATE: bad }), (err) => {
      assert.match(err.message, /LAUNCH_DATE/);
      assert.match(err.message, /2027-01-21T10:00:00\+03:00/, 'shows a valid example');
      return true;
    }, `value: ${bad}`);
  }
});

const b64 = (n) => Buffer.alloc(n, 7).toString('base64url');

test('GATE_USERS rejects hashes whose salt or key decode to the wrong length, naming the entry only', () => {
  for (const [salt, key] of [[b64(15), b64(32)], [b64(17), b64(32)], [b64(16), b64(31)], [b64(16), b64(33)], ['QUJD', 'REVG']]) {
    const hash = `scrypt.${salt}.${key}`;
    const value = `alice:${HASH},bob:${hash}`;
    assert.throws(() => loadConfig(withUpstream({ GATE_USERS: value })), (err) => {
      assert.match(err.message, /GATE_USERS/);
      assert.match(err.message, /entry 2/);
      assert.ok(!err.message.includes(salt) && !err.message.includes(key), 'hash not echoed');
      return true;
    }, `hash: ${hash}`);
  }
  assert.equal(loadConfig(withUpstream({ GATE_USERS: `bob:scrypt.${b64(16)}.${b64(32)}` })).users.size, 1);
});

test('GATE_USERS rejects duplicate usernames, naming the entries', () => {
  const other = `scrypt.${b64(16)}.${b64(32)}`;
  assert.throws(() => loadConfig(withUpstream({ GATE_USERS: `alice:${HASH},bob:${HASH},alice:${other}` })), (err) => {
    assert.match(err.message, /GATE_USERS/);
    assert.match(err.message, /entry 3/);
    assert.ok(!err.message.includes(HASH) && !err.message.includes(other), 'hash not echoed');
    return true;
  });
});

test('URL errors name the variable but never echo the URL', () => {
  const secretUrl = 'http://admin:hunter2@[bad';
  const cases = [
    [{ UPSTREAM_URL: secretUrl }, /UPSTREAM_URL/],
    [{ UPSTREAM_URL: 'ftp://admin:hunter2@app' }, /UPSTREAM_URL/],
    [{ GATE_ROUTES: `ok.test=http://a:1,app.test=${secretUrl}` }, /GATE_ROUTES.*entry 2/],
    [{ GATE_ROUTES: 'app.test=ftp://admin:hunter2@app' }, /GATE_ROUTES.*entry 1/],
    // A credentialed URL pasted without a host: the text before "=" is not echoed either.
    [{ GATE_ROUTES: 'http://admin:hunter2@app.test/?x=1' }, /GATE_ROUTES.*entry 1/],
    [{ GATE_ROUTES: 'ok.test=http://a:1,admin:hunter2' }, /GATE_ROUTES.*entry 2/],
    [{ UMAMI_URL: secretUrl, UMAMI_WEBSITE_ID: 'id' }, /UMAMI_URL/],
    [{ UMAMI_URL: 'ftp://admin:hunter2@u', UMAMI_WEBSITE_ID: 'id' }, /UMAMI_URL/],
  ];
  for (const [env, name] of cases) {
    assert.throws(() => loadConfig(withUpstream(env)), (err) => {
      assert.match(err.message, name);
      assert.ok(!err.message.includes('hunter2'), `no credentials in: ${err.message}`);
      return true;
    });
  }
});

test('MAINTENANCE_STATUS accepts only 200 or 500-599', () => {
  for (const ok of ['200', '500', '503', '599']) {
    assert.equal(loadConfig(withUpstream({ MAINTENANCE_STATUS: ok })).maintenanceStatus, Number(ok));
  }
  for (const bad of ['201', '204', '302', '404', '499', '600', '199']) {
    assert.throws(() => loadConfig(withUpstream({ MAINTENANCE_STATUS: bad })), /MAINTENANCE_STATUS/, `value: ${bad}`);
  }
});

test('an empty TEXT_<KEY>_<LANG> value is ignored', () => {
  const c = loadConfig({ TEXT_TITLE_TR: '', TEXT_BODY_TR: '   ', TEXT_TITLE_EN: 'Soon' });
  assert.deepEqual({ ...c.textOverrides.tr }, {});
  assert.deepEqual({ ...c.textOverrides.en }, { title: 'Soon' });
});

test('optional integrations are null unless fully configured', () => {
  assert.equal(loadConfig({ TURNSTILE_SITE_KEY: 'k' }).turnstile, null);
  assert.deepEqual(
    { ...loadConfig({ TURNSTILE_SITE_KEY: 'k', TURNSTILE_SECRET_KEY: 's' }).turnstile },
    { siteKey: 'k', secretKey: 's' },
  );
  assert.equal(loadConfig({ UMAMI_URL: 'https://u.example.com' }).umami, null);
  assert.deepEqual(
    { ...loadConfig({ UMAMI_URL: 'https://u.example.com', UMAMI_WEBSITE_ID: 'id' }).umami },
    { url: 'https://u.example.com', websiteId: 'id' },
  );
  assert.throws(() => loadConfig({ UMAMI_URL: 'nope', UMAMI_WEBSITE_ID: 'id' }), /UMAMI_URL/);
  const smtp = loadConfig({ SMTP_HOST: 'mail.example.com', SMTP_USER: 'u', SMTP_PASS: 'p', SMTP_FROM: 'a@b.c' }).smtp;
  assert.deepEqual({ ...smtp }, { host: 'mail.example.com', port: 587, user: 'u', pass: 'p', from: 'a@b.c' });
  assert.equal(loadConfig({ SMTP_HOST: 'h', SMTP_PORT: '465' }).smtp.port, 465);
});

test('error messages never contain the secret value', () => {
  const secret = 'short-secret-value';
  try {
    loadConfig(withUpstream({ SESSION_SECRET: secret }));
    assert.fail('expected throw');
  } catch (err) {
    assert.ok(!err.message.includes(secret));
  }
});

/** Parses a KEY=value env file (no quoting), skipping blanks and comments. */
function parseEnvFile(text) {
  const env = {};
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const eq = line.indexOf('=');
    env[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return env;
}

test('.env.example as committed cannot start a gate in front of an upstream', async () => {
  const { readFile } = await import('node:fs/promises');
  const env = parseEnvFile(await readFile(new URL('../.env.example', import.meta.url), 'utf8'));
  assert.ok(Object.hasOwn(env, 'SESSION_SECRET') && Object.hasOwn(env, 'GATE_USERS'));
  assert.equal(env.SESSION_SECRET, '', 'no secret in the example');
  assert.equal(env.GATE_USERS, '', 'no users in the example');
  for (const key of ['SMTP_PASS', 'SMTP_USER', 'TURNSTILE_SECRET_KEY', 'TURNSTILE_SITE_KEY', 'UMAMI_WEBSITE_ID']) {
    assert.equal(env[key], '', `${key} is empty in the example`);
  }
  assert.throws(() => loadConfig({ ...env, UPSTREAM_URL: 'http://app:8080' }), /SESSION_SECRET|GATE_USERS/);
  assert.throws(() => loadConfig(env), /SESSION_SECRET|GATE_USERS/, 'its own UPSTREAM_URL is set too');
});

test('.env.example leaves DATA_DIR and THEME_DIR to the Docker image defaults', async () => {
  const { readFile } = await import('node:fs/promises');
  const env = parseEnvFile(await readFile(new URL('../.env.example', import.meta.url), 'utf8'));
  assert.ok(!Object.hasOwn(env, 'DATA_DIR'), 'DATA_DIR is commented out');
  assert.ok(!Object.hasOwn(env, 'THEME_DIR'), 'THEME_DIR is commented out');
});

test('weak SESSION_SECRET values are refused without echoing them', () => {
  for (const secret of [
    'en-az-32-karakterlik-rastgele-bir-metin-girin',
    'a'.repeat(32),
    'x'.repeat(64),
    '0'.repeat(40),
    'ş'.repeat(32),
  ]) {
    for (const env of [withUpstream({ SESSION_SECRET: secret }), { SESSION_SECRET: secret }]) {
      try {
        loadConfig(env);
        assert.fail(`expected ${secret.slice(0, 3)}… to be refused`);
      } catch (err) {
        assert.match(err.message, /SESSION_SECRET/);
        assert.ok(!err.message.includes(secret), 'value not echoed');
      }
    }
  }
  assert.doesNotThrow(() => loadConfig(withUpstream({ SESSION_SECRET: 'ab'.repeat(16) })));
});
