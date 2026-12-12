import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { loadTheme, render } from '../src/theme.js';

const THEME_DIR = fileURLToPath(new URL('../theme/', import.meta.url));

/** Variables the core supplies besides `t_<key>` (theme contract). */
const CONTRACT_VARS = [
  'lang', 'other_lang', 'project_name', 'contact_email', 'locations_html', 'accent_color',
  'default_scheme', 'launch_date', 'show_login', 'form_ts', 'turnstile_site_key', 'flash',
  'login_error', 'year',
];

function load() {
  return loadTheme(THEME_DIR);
}

function vars(theme, lang = 'tr', extra = {}) {
  const v = {};
  for (const [k, s] of Object.entries(theme.texts[lang])) v[`t_${k}`] = s;
  return Object.assign(v, {
    lang,
    other_lang: lang === 'tr' ? 'en' : 'tr',
    project_name: 'Lockdown Software Technology',
    contact_email: 'info@lockdownsoft.tech',
    locations_html: '<span>İstanbul, Türkiye</span><span>Welwyn Garden City, UK</span>',
    accent_color: '#ff8800',
    default_scheme: 'auto',
    launch_date: '2027-03-01T09:00:00+03:00',
    show_login: '1',
    form_ts: 'TS-TOKEN',
    turnstile_site_key: 'SITE-KEY',
    flash: '',
    login_error: '',
    year: '2026',
  }, extra);
}

/** Opening tag of the first element matching `re`, or null. */
function tag(html, re) {
  const m = html.match(re);
  return m ? m[0] : null;
}

function formHtml(html, action) {
  const start = html.indexOf(`action="${action}"`);
  assert.notEqual(start, -1, `form posting to ${action}`);
  const open = html.lastIndexOf('<form', start);
  const close = html.indexOf('</form>', start);
  assert.ok(open !== -1 && close !== -1);
  return html.slice(open, close);
}

function fieldNames(html) {
  return [...html.matchAll(/<(?:input|textarea|select)\b[^>]*\bname="([^"]+)"/g)].map((m) => m[1]);
}

test('theme loads and both languages have identical keys', () => {
  const theme = load();
  const tr = Object.keys(theme.texts.tr).sort();
  const en = Object.keys(theme.texts.en).sort();
  assert.deepEqual(tr, en);
  assert.ok(tr.length > 0);
});

test('every text is a non-empty string with a TEXT_<KEY> compatible key', () => {
  const theme = load();
  for (const lang of ['tr', 'en']) {
    for (const [k, v] of Object.entries(theme.texts[lang])) {
      assert.match(k, /^[a-z0-9_]+$/, `${lang}.${k}`);
      assert.equal(typeof v, 'string', `${lang}.${k}`);
      assert.ok(v.trim() !== '', `${lang}.${k} is empty`);
    }
  }
});

test('texts contain the countdown keys in both languages', () => {
  const theme = load();
  for (const lang of ['tr', 'en']) {
    for (const k of ['soon', 'days', 'hours', 'minutes', 'seconds']) {
      assert.ok(theme.texts[lang][k], `${lang}.${k}`);
    }
  }
  assert.equal(theme.texts.tr.soon, 'Çok yakında');
  assert.equal(theme.texts.en.soon, 'Coming soon');
});

test('page has the contact form with the contract fields', () => {
  const theme = load();
  const html = render(theme.page, vars(theme));
  const form = formHtml(html, '/_gate/form');
  assert.match(tag(form, /<form\b[^>]*>/), /method="post"/);
  const names = fieldNames(form);
  for (const f of ['name', 'email', 'message', 'website', 'ts']) assert.ok(names.includes(f), f);
  assert.match(form, /name="ts"[^>]*value="TS-TOKEN"|value="TS-TOKEN"[^>]*name="ts"/);
});

test('honeypot is out of tab order, autocomplete off and hidden from assistive tech', () => {
  const theme = load();
  const html = render(theme.page, vars(theme));
  const input = tag(html, /<input\b[^>]*name="website"[^>]*>/);
  assert.ok(input);
  assert.match(input, /tabindex="-1"/);
  assert.match(input, /autocomplete="off"/);
  const before = html.slice(0, html.indexOf(input));
  const wrapper = before.slice(before.lastIndexOf('<div'));
  assert.match(wrapper, /aria-hidden="true"/);
});

test('login link only when show_login is set', () => {
  const theme = load();
  assert.match(render(theme.page, vars(theme)), /href="\/_gate\/login/);
  assert.doesNotMatch(render(theme.page, vars(theme, 'tr', { show_login: '' })), /\/_gate\/login/);
});

test('Turnstile markup and script only when a site key is set', () => {
  const theme = load();
  const on = render(theme.page, vars(theme));
  assert.match(on, /class="cf-turnstile"[^>]*data-sitekey="SITE-KEY"/);
  assert.match(on, /challenges\.cloudflare\.com/);
  const off = render(theme.page, vars(theme, 'tr', { turnstile_site_key: '' }));
  assert.doesNotMatch(off, /turnstile/i);
});

test('page makes no third-party requests besides Turnstile', () => {
  const theme = load();
  const html = render(theme.page, vars(theme, 'en', { turnstile_site_key: '' }));
  const urls = [...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  for (const u of urls) {
    assert.ok(!/^(https?:)?\/\//.test(u) || u.startsWith('mailto:'), `external URL ${u}`);
  }
  const css = readFileSync(join(THEME_DIR, 'assets', 'gate.css'), 'utf8');
  assert.doesNotMatch(css, /https?:\/\//);
});

test('page renders without error when launch_date is empty', () => {
  const theme = load();
  for (const lang of ['tr', 'en']) {
    const html = render(theme.page, vars(theme, lang, { launch_date: '' }));
    assert.match(html, /<html\b[^>]*data-launch=""/);
    assert.ok(html.includes(theme.texts[lang].soon));
    assert.doesNotMatch(html, /\{\{|\}\}/);
  }
});

test('page carries launch date, scheme, accent and countdown strings', () => {
  const theme = load();
  const html = render(theme.page, vars(theme, 'en'));
  const root = tag(html, /<html\b[^>]*>/);
  assert.match(root, /lang="en"/);
  assert.match(root, /data-launch="2027-03-01T09:00:00\+03:00"/);
  assert.match(root, /data-scheme="auto"/);
  assert.match(html, /--accent:\s*#ff8800/);
  assert.doesNotMatch(render(theme.page, vars(theme, 'en', { accent_color: '' })), /--accent:\s*;/);
  for (const k of ['days', 'hours', 'minutes', 'seconds']) assert.ok(html.includes(theme.texts.en[k]), k);
  assert.match(html, /aria-live="polite"/);
});

test('privacy note is shown by the form in both languages', () => {
  const theme = load();
  for (const lang of ['tr', 'en']) {
    const note = theme.texts[lang].privacy_note;
    assert.match(note, /12/);
    const html = render(theme.page, vars(theme, lang));
    assert.ok(formHtml(html, '/_gate/form').includes(note), lang);
  }
  assert.match(theme.texts.tr.privacy_note, /yalnızca/);
});

test('flash state is rendered for no-JS form posts', () => {
  const theme = load();
  for (const flash of ['sent', 'error_invalid', 'error_rate', 'error_verify']) {
    const html = render(theme.page, vars(theme, 'tr', { flash }));
    assert.match(html, new RegExp(`data-flash="${flash}"`));
    assert.ok(html.includes(theme.texts.tr[flash]), flash);
  }
});

test('language switch points to the other language', () => {
  const theme = load();
  assert.match(render(theme.page, vars(theme, 'tr')), /href="\/\?lang=en"/);
  assert.match(render(theme.page, vars(theme, 'en')), /href="\/\?lang=tr"/);
});

test('login page posts username and password to /_gate/login', () => {
  const theme = load();
  const html = render(theme.login, vars(theme));
  const form = formHtml(html, '/_gate/login');
  assert.match(tag(form, /<form\b[^>]*>/), /method="post"/);
  const names = fieldNames(form);
  assert.ok(names.includes('username'));
  assert.ok(names.includes('password'));
  assert.match(form, /type="password"/);
});

test('login page shows invalid and locked errors', () => {
  const theme = load();
  assert.doesNotMatch(render(theme.login, vars(theme)), /data-error="/);
  for (const err of ['invalid', 'locked']) {
    const html = render(theme.login, vars(theme, 'en', { login_error: err }));
    assert.match(html, new RegExp(`data-error="${err}"`));
    assert.ok(html.includes(theme.texts.en[`login_${err}`]), err);
  }
});

test('templates use only variables the contract defines', () => {
  const theme = load();
  const allowed = new Set([...CONTRACT_VARS, ...Object.keys(theme.texts.tr).map((k) => `t_${k}`)]);
  for (const [name, tpl] of [['page.html', theme.page], ['login.html', theme.login]]) {
    const used = [...tpl.matchAll(/\{\{\{?\s*[#/]?(\w+)\s*\}?\}\}/g)].map((m) => m[1]);
    assert.ok(used.length > 0);
    for (const v of used) assert.ok(allowed.has(v), `${name} uses undefined variable ${v}`);
    // Raw insertion only for the core-generated locations list.
    const raw = [...tpl.matchAll(/\{\{\{\s*(\w+)\s*\}\}\}/g)].map((m) => m[1]);
    for (const v of raw) assert.equal(v, 'locations_html', `${name} inserts ${v} raw`);
  }
});

test('every asset the templates reference exists', () => {
  const theme = load();
  for (const tpl of [theme.page, theme.login]) {
    for (const m of tpl.matchAll(/\/_gate\/assets\/([^"')\s]+)/g)) {
      assert.ok(theme.assetPath(m[1]), `missing asset ${m[1]}`);
    }
  }
  const css = readFileSync(join(THEME_DIR, 'assets', 'gate.css'), 'utf8');
  for (const m of css.matchAll(/url\(["']?([^"')]+)["']?\)/g)) {
    assert.ok(existsSync(join(THEME_DIR, 'assets', m[1])), `missing ${m[1]} referenced by gate.css`);
  }
});

test('fonts ship with their licences', () => {
  const files = readdirSync(join(THEME_DIR, 'assets', 'fonts'));
  assert.ok(files.some((f) => /^dm-sans.*latin-ext.*\.woff2$/.test(f)));
  assert.ok(files.some((f) => /^instrument-serif.*latin-ext.*\.woff2$/.test(f)));
  for (const lic of ['OFL-DMSans.txt', 'OFL-InstrumentSerif.txt']) assert.ok(files.includes(lic), lic);
});
