const DAY_MS = 86400000;
const USER_ENTRY = /^[A-Za-z0-9._-]{1,64}:scrypt\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const ACCENT = /^#[0-9a-fA-F]{3,8}$/;
const TEXT_OVERRIDE = /^TEXT_([A-Z0-9_]+)_(TR|EN)$/;
const SCHEMES = ['auto', 'dark', 'light'];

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

function httpUrl(value, name) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return fail(name, `contains an invalid URL: ${value}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return fail(name, `URL must use http or https: ${value}`);
  }
  return url;
}

function list(value, sep) {
  return value === null ? [] : value.split(sep).map((s) => s.trim());
}

function parseRoutes(env) {
  const routes = new Map();
  for (const entry of list(str(env, 'GATE_ROUTES'), ',')) {
    const eq = entry.indexOf('=');
    if (eq <= 0) fail('GATE_ROUTES', 'entries must look like host=url');
    const host = entry.slice(0, eq).trim().toLowerCase();
    if (!/^[a-z0-9.-]+(:\d+)?$/.test(host)) fail('GATE_ROUTES', `has an invalid host: ${host}`);
    routes.set(host, httpUrl(entry.slice(eq + 1).trim(), 'GATE_ROUTES'));
  }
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
    users.set(entry.slice(0, colon), entry.slice(colon + 1));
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
    if (m && value !== undefined && value !== null) {
      out[m[2].toLowerCase()][m[1].toLowerCase()] = String(value);
    }
  }
  return Object.freeze({ tr: Object.freeze(out.tr), en: Object.freeze(out.en) });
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

  const launchDate = str(env, 'LAUNCH_DATE');
  if (launchDate !== null && Number.isNaN(Date.parse(launchDate))) fail('LAUNCH_DATE', 'must be an ISO 8601 date');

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
    maintenanceStatus: int(env, 'MAINTENANCE_STATUS', hasUpstream ? 503 : 200, 200, 599),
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
