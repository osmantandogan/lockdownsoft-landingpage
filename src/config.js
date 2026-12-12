const DAY_MS = 86400000;
const USER_ENTRY = /^[A-Za-z0-9._-]{1,64}:scrypt\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const ACCENT = /^#[0-9a-fA-F]{3,8}$/;
const TEXT_OVERRIDE = /^TEXT_([A-Z0-9_]+)_(TR|EN)$/;
const SCHEMES = ['auto', 'dark', 'light'];
const SALT_BYTES = 16;
const KEY_BYTES = 32;
/** Full ISO 8601 date and time with an explicit `Z` or `±HH:MM` offset; seconds optional. */
const LAUNCH = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(?:Z|([+-])(\d{2}):(\d{2}))$/;
const LAUNCH_EXAMPLE = '2027-01-21T10:00:00+03:00';

/** Example values from documentation that must never be used as a real secret. */
const PLACEHOLDER_SECRETS = new Set(['en-az-32-karakterlik-rastgele-bir-metin-girin']);

/** A known placeholder, or one character repeated. */
function isWeakSecret(secret) {
  return PLACEHOLDER_SECRETS.has(secret.toLowerCase()) || /^(.)\1*$/su.test(secret);
}

function fail(name, reason) {
  throw new Error(`Invalid configuration: ${name} ${reason}`);
}

/** Returns the trimmed value, or null when unset or blank. */
function str(env, name) {
  const v = env[name];
  if (v === undefined || v === null) return null;
  const t = String(v).trim();
  return t === '' ? null : t;
}

function bool(env, name, def) {
  const v = str(env, name);
  if (v === null) return def;
  const l = v.toLowerCase();
  if (l === 'true') return true;
  if (l === 'false') return false;
  return fail(name, 'must be "true" or "false"');
}

function int(env, name, def, min, max) {
  const v = str(env, name);
  if (v === null) return def;
  if (!/^\d+$/.test(v)) return fail(name, 'must be a whole number');
  const n = Number(v);
  if (n < min || n > max) return fail(name, `must be between ${min} and ${max}`);
  return n;
}

/**
 * Parses an http(s) URL. `what` names the setting in errors; the value is
 * never echoed because a URL may carry credentials.
 */
function httpUrl(value, name, what = 'value') {
  let url;
  try {
    url = new URL(value);
  } catch {
    return fail(name, `${what} is not a valid URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return fail(name, `${what} must be an http or https URL`);
  }
  return url;
}

function list(value, sep) {
  return value === null ? [] : value.split(sep).map((s) => s.trim());
}

/** Errors name the entry number only: an entry may be a pasted URL with credentials. */
function parseRoutes(env) {
  const routes = new Map();
  list(str(env, 'GATE_ROUTES'), ',').forEach((entry, i) => {
    const where = `entry ${i + 1}`;
    const eq = entry.indexOf('=');
    if (eq <= 0) fail('GATE_ROUTES', `${where} must look like host=url`);
    const host = entry.slice(0, eq).trim().toLowerCase();
    if (!/^[a-z0-9.-]+(:\d+)?$/.test(host)) fail('GATE_ROUTES', `${where} has an invalid host`);
    routes.set(host, httpUrl(entry.slice(eq + 1).trim(), 'GATE_ROUTES', `${where} URL`));
  });
  return routes;
}

function parseUsers(env) {
  const raw = env.GATE_USERS;
  const users = new Map();
  if (raw === undefined || raw === null) return { users, given: false };
  if (String(raw).trim() === '') return { users, given: true };
  const entries = list(String(raw), ',');
  entries.forEach((entry, i) => {
    if (!USER_ENTRY.test(entry)) {
      // Name the position only: the entry may contain hash material.
      fail('GATE_USERS', `entry ${i + 1} is malformed (expected user:scrypt.<salt>.<key>)`);
    }
    const colon = entry.indexOf(':');
    const name = entry.slice(0, colon);
    const hash = entry.slice(colon + 1);
    const [, salt, key] = hash.split('.');
    if (Buffer.from(salt, 'base64url').length !== SALT_BYTES || Buffer.from(key, 'base64url').length !== KEY_BYTES) {
      fail('GATE_USERS', `entry ${i + 1} has a hash of the wrong length; generate it with npm run -s hash-password`);
    }
    if (users.has(name)) {
      fail('GATE_USERS', `entry ${i + 1} repeats the username of entry ${[...users.keys()].indexOf(name) + 1}`);
    }
    users.set(name, hash);
  });
  return { users, given: true };
}

function parseBypass(env) {
  return list(str(env, 'BYPASS_PATHS'), ',').map((p) => {
    if (!p.startsWith('/')) fail('BYPASS_PATHS', `entries must start with "/": ${p}`);
    if (p.slice(0, -1).includes('*')) fail('BYPASS_PATHS', `"*" is only allowed at the end: ${p}`);
    return p;
  });
}

function parseTextOverrides(env) {
  const out = { tr: {}, en: {} };
  for (const [name, value] of Object.entries(env)) {
    const m = TEXT_OVERRIDE.exec(name);
    if (m && value !== undefined && value !== null && String(value).trim() !== '') {
      out[m[2].toLowerCase()][m[1].toLowerCase()] = String(value);
    }
  }
  return Object.freeze({ tr: Object.freeze(out.tr), en: Object.freeze(out.en) });
}

/**
 * LAUNCH_DATE as a `toISOString()` value, or null when unset. Only a full
 * timestamp with an explicit offset is accepted, so the moment never
 * depends on the server's time zone.
 */
function parseLaunchDate(value) {
  if (value === null) return null;
  const m = LAUNCH.exec(value);
  const invalid = () => fail('LAUNCH_DATE',
    `must be a full ISO 8601 date and time with Z or an offset (local time plus offset), e.g. ${LAUNCH_EXAMPLE}`);
  if (m === null) return invalid();
  const [y, mo, d, h, mi, s = '0', , oh = '0', om = '0'] = m.slice(1);
  const n = (v) => Number(v);
  const local = new Date(Date.UTC(n(y), n(mo) - 1, n(d), n(h), n(mi), n(s)));
  const sameFields = local.getUTCFullYear() === n(y) && local.getUTCMonth() === n(mo) - 1
    && local.getUTCDate() === n(d) && local.getUTCHours() === n(h) && local.getUTCMinutes() === n(mi)
    && local.getUTCSeconds() === n(s);
  if (!sameFields || n(oh) > 23 || n(om) > 59) return invalid();
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? invalid() : new Date(ms).toISOString();
}

/** MAINTENANCE_STATUS: 200 or a 5xx code; default 503 with an upstream, 200 without. */
function maintenanceStatus(env, hasUpstream) {
  const status = int(env, 'MAINTENANCE_STATUS', hasUpstream ? 503 : 200, 0, 999);
  if (status !== 200 && (status < 500 || status > 599)) fail('MAINTENANCE_STATUS', 'must be 200 or between 500 and 599');
  return status;
}

/**
 * Builds the frozen configuration from an environment object.
 * Throws with a message naming the offending variable on invalid input.
 * Secret values are never included in error messages.
 */
export function loadConfig(env) {
  const gateEnabled = bool(env, 'GATE_ENABLED', true);
  const routes = parseRoutes(env);
  const upstreamRaw = str(env, 'UPSTREAM_URL');
  const defaultUpstream = upstreamRaw === null ? null : httpUrl(upstreamRaw, 'UPSTREAM_URL');
  const hasUpstream = defaultUpstream !== null || routes.size > 0;

  const { users, given: usersGiven } = parseUsers(env);
  const sessionSecret = str(env, 'SESSION_SECRET');
  if (sessionSecret !== null && sessionSecret.length < 32) {
    fail('SESSION_SECRET', 'must be at least 32 characters');
  }
  if (sessionSecret !== null && isWeakSecret(sessionSecret)) {
    fail('SESSION_SECRET', 'is a placeholder or too simple; generate one, e.g. with: openssl rand -base64 48');
  }

  // Fail closed: a live gate in front of an upstream needs users and a secret.
  if (gateEnabled && hasUpstream) {
    if (sessionSecret === null) fail('SESSION_SECRET', 'is required when an upstream is configured');
    if (users.size === 0) {
      fail('GATE_USERS', usersGiven ? 'is empty' : 'is required when an upstream is configured');
    }
  }

  const accentColor = str(env, 'ACCENT_COLOR');
  if (accentColor !== null && !ACCENT.test(accentColor)) fail('ACCENT_COLOR', 'must look like #rgb … #rrggbbaa');

  const defaultScheme = str(env, 'DEFAULT_SCHEME') ?? 'auto';
  if (!SCHEMES.includes(defaultScheme)) fail('DEFAULT_SCHEME', `must be one of ${SCHEMES.join(', ')}`);

  const launchDate = parseLaunchDate(str(env, 'LAUNCH_DATE'));

  const smtpHost = str(env, 'SMTP_HOST');
  const smtp = smtpHost === null ? null : Object.freeze({
    host: smtpHost,
    port: int(env, 'SMTP_PORT', 587, 1, 65535),
    user: str(env, 'SMTP_USER'),
    pass: str(env, 'SMTP_PASS'),
    from: str(env, 'SMTP_FROM'),
  });

  const tsSite = str(env, 'TURNSTILE_SITE_KEY');
  const tsSecret = str(env, 'TURNSTILE_SECRET_KEY');
  const turnstile = tsSite && tsSecret ? Object.freeze({ siteKey: tsSite, secretKey: tsSecret }) : null;

  const umamiUrl = str(env, 'UMAMI_URL');
  const umamiId = str(env, 'UMAMI_WEBSITE_ID');
  let umami = null;
  if (umamiUrl && umamiId) {
    httpUrl(umamiUrl, 'UMAMI_URL');
    umami = Object.freeze({ url: umamiUrl, websiteId: umamiId });
  }

  return Object.freeze({
    port: int(env, 'PORT', 3000, 1, 65535),
    gateEnabled,
    routes,
    defaultUpstream,
    hasUpstream,
    users,
    sessionSecret,
    sessionMs: int(env, 'SESSION_DAYS', 7, 1, 3650) * DAY_MS,
    cookieDomain: str(env, 'COOKIE_DOMAIN'),
    secureCookies: !bool(env, 'INSECURE_COOKIES', false),
    trustProxyHops: int(env, 'TRUST_PROXY_HOPS', 1, 0, 100),
    bypassPaths: Object.freeze(parseBypass(env)),
    maintenanceStatus: maintenanceStatus(env, hasUpstream),
    retryAfter: int(env, 'RETRY_AFTER', 3600, 0, 31536000),
    themeDir: str(env, 'THEME_DIR') ?? './theme',
    dataDir: str(env, 'DATA_DIR') ?? './data',
    projectName: str(env, 'PROJECT_NAME') ?? 'Lockdown Software Technology',
    contactEmail: str(env, 'CONTACT_EMAIL') ?? 'info@lockdownsoft.tech',
    locations: Object.freeze(list(str(env, 'LOCATIONS') ?? 'İstanbul, Türkiye|Welwyn Garden City, UK', '|').filter(Boolean)),
    accentColor,
    defaultScheme,
    launchDate,
    textOverrides: parseTextOverrides(env),
    retentionDays: int(env, 'RETENTION_DAYS', 365, 1, 36500),
    notifyEmail: str(env, 'NOTIFY_EMAIL') ?? 'info@lockdownsoft.tech',
    smtp,
    turnstile,
    umami,
  });
}
