import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

const LANGS = ['tr', 'en'];

function readRequired(dir, name) {
  try {
    return readFileSync(join(dir, name), 'utf8');
  } catch (err) {
    throw new Error(`Theme ${dir} is missing ${name} (${err.code ?? err.message})`);
  }
}

function parseTexts(dir, raw) {
  let texts;
  try {
    texts = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Theme ${dir}: texts.json is not valid JSON (${err.message})`);
  }
  for (const lang of LANGS) {
    const t = texts?.[lang];
    if (t === null || typeof t !== 'object' || Array.isArray(t)) {
      throw new Error(`Theme ${dir}: texts.json must have a "${lang}" object`);
    }
  }
  return texts;
}

/**
 * Loads a theme folder: page.html, login.html, texts.json (all required)
 * and an optional assets/ folder. Throws naming the missing or invalid file.
 */
export function loadTheme(dir) {
  const root = resolve(dir);
  const page = readRequired(root, 'page.html');
  const login = readRequired(root, 'login.html');
  const texts = parseTexts(root, readRequired(root, 'texts.json'));
  let assetsRoot = null;
  try {
    assetsRoot = realpathSync(join(root, 'assets'));
  } catch {
    assetsRoot = null;
  }

  /** Absolute path of a regular file inside assets/, or null. */
  function assetPath(name) {
    if (assetsRoot === null || typeof name !== 'string' || name === '' || name.includes('\0')) {
      return null;
    }
    try {
      const real = realpathSync(resolve(assetsRoot, name));
      if (!real.startsWith(assetsRoot + sep)) return null;
      return statSync(real).isFile() ? real : null;
    } catch {
      return null;
    }
  }

  return { page, login, texts, assetPath };
}

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Escapes & < > " ' for HTML text and attribute values. */
export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

function lookup(vars, name) {
  if (!Object.hasOwn(vars, name)) return '';
  const v = vars[name];
  return v === undefined || v === null ? '' : String(v);
}

const SECTION = /\{\{#(\w+)\}\}([\s\S]*?)\{\{\/\1\}\}/g;
const TAG = /\{\{\{\s*(\w+)\s*\}\}\}|\{\{\s*(\w+)\s*\}\}/g;

/**
 * Renders `{{#name}}...{{/name}}` blocks (shown when the variable is a
 * non-empty string), then `{{{name}}}` raw and `{{name}}` HTML-escaped.
 * Substituted values are never scanned for template syntax.
 */
export function render(template, vars) {
  return renderSections(template, vars).replace(TAG, (_, raw, esc) =>
    raw !== undefined ? lookup(vars, raw) : escapeHtml(lookup(vars, esc)));
}

function renderSections(template, vars) {
  // Inner blocks are template text, so recursing into them is safe.
  return template.replace(SECTION, (_, name, inner) => {
    const v = Object.hasOwn(vars, name) ? vars[name] : undefined;
    return typeof v === 'string' && v !== '' ? renderSections(inner, vars) : '';
  });
}

/** `tr` or `en` for a supported value (trimmed, any case), else null. */
export function normalizeLang(v) {
  const l = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return LANGS.includes(l) ? l : null;
}

/** The supported `?lang=` value of a request URL, or null. Never throws. */
export function queryLang(url) {
  const raw = typeof url === 'string' ? url : '';
  const q = raw.indexOf('?');
  return q === -1 ? null : normalizeLang(new URLSearchParams(raw.slice(q + 1)).get('lang'));
}

function cookieLang(header) {
  if (typeof header !== 'string') return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === 'gate_lang') return normalizeLang(part.slice(eq + 1));
  }
  return null;
}

function headerLang(header) {
  if (typeof header !== 'string') return null;
  for (const part of header.split(',')) {
    const found = normalizeLang(part.split(';')[0].split('-')[0]);
    if (found) return found;
  }
  return null;
}

/** `?lang=`, else `gate_lang` cookie, else first tr/en in Accept-Language, else tr. */
export function pickLang(req) {
  const h = req.headers ?? {};
  return queryLang(req.url) ?? cookieLang(h.cookie) ?? headerLang(h['accept-language']) ?? 'tr';
}
