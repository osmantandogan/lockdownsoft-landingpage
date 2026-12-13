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

// ---- launch date format (kept identical in the boot scripts and gate.js) ----

const LAUNCH_MARKER = /\/\*launch-format\*\/\s*\/(\^.*?\$)\//;

function launchSources() {
  const theme = load();
  const js = readFileSync(join(THEME_DIR, 'assets', 'gate.js'), 'utf8');
  return { 'page.html': theme.page, 'login.html': theme.login, 'gate.js': js };
}

function launchFormat() {
  const m = launchSources()['gate.js'].match(LAUNCH_MARKER);
  assert.ok(m, 'gate.js marks its launch-date regex with /*launch-format*/');
  return new RegExp(m[1]);
}

/** parseLaunch from gate.js, evaluated on its own (it is a pure function). */
function parseLaunch() {
  const js = launchSources()['gate.js'];
  const start = js.indexOf('// launch-parse-start');
  const end = js.indexOf('// launch-parse-end');
  assert.ok(start !== -1 && end > start, 'gate.js marks parseLaunch');
  // eslint-disable-next-line no-new-func
  return new Function(`${js.slice(start, end)}\nreturn parseLaunch;`)();
}

test('launch-date regex is identical in both boot scripts and gate.js', () => {
  const found = Object.entries(launchSources()).map(([name, src]) => {
    const all = [...src.matchAll(new RegExp(LAUNCH_MARKER.source, 'g'))];
    assert.equal(all.length, 1, `${name} has exactly one marked launch-date regex`);
    return all[0][1];
  });
  assert.equal(new Set(found).size, 1, found.join('\n'));
});

const ACCEPTED = [
  '2027-01-21T10:00:00+03:00',
  '2027-01-21T07:00:00Z',
  '2027-01-21T07:00:00.000Z',
  '2027-01-21T10:00:00.500-05:30',
  '2027-01-21T10:00+03:00',
];
const REJECTED = [
  '', '2027-01-21', '2027-01-21T10:00:00', '2027-01-21T10:00', '2027-01-21 10:00:00+03:00',
  '2027-01-21T10:00:00+0300', '2027-01-21T10:00:00+03', '2027-1-21T10:00:00Z', '2027-01-21t10:00:00z',
  '2027-01-21T07:00:00.5Z', '2027-01-21T07:00:00.12Z', '2027-01-21T07:00:00.1234Z',
  '2027-01-21T10:00.000+03:00', 'March 1, 2027', 'Thu, 21 Jan 2027 07:00:00 GMT', '1800000000000', ' 2027-01-21T07:00:00Z',
];

test('launch-date format accepts only full timestamps with an explicit offset', () => {
  const re = launchFormat();
  for (const s of ACCEPTED) assert.ok(re.test(s), `accepts ${s}`);
  for (const s of REJECTED) assert.ok(!re.test(s), `rejects ${JSON.stringify(s)}`);
});

test('parseLaunch returns the instant for valid input and NaN otherwise', () => {
  const parse = parseLaunch();
  assert.equal(parse('2027-01-21T10:00:00+03:00'), Date.UTC(2027, 0, 21, 7));
  assert.equal(parse('2027-01-21T07:00:00Z'), Date.UTC(2027, 0, 21, 7));
  for (const s of [...REJECTED, '2027-13-40T10:00:00Z', null, undefined, 42]) {
    assert.ok(Number.isNaN(parse(s)), `NaN for ${JSON.stringify(s)}`);
  }
});

test('a page whose script never renders falls back to "soon" on load, without a timer', () => {
  const { 'page.html': page, 'login.html': login } = launchSources();
  for (const tpl of [page, login]) {
    const boot = tpl.match(/<script>([\s\S]*?)<\/script>/)[1];
    assert.match(boot, /addEventListener\('load'/);
  }
  const css = readFileSync(join(THEME_DIR, 'assets', 'gate.css'), 'utf8');
  assert.doesNotMatch(css, /@keyframes|animation:/);
  const js = launchSources()['gate.js'];
  assert.match(js, /catch \(e\) \{\s*root\.setAttribute\('data-state', 'soon'\)/);
});

test('boot scripts never show the counter: only gate.js switches to counting', () => {
  const { 'page.html': page, 'login.html': login } = launchSources();
  for (const [name, tpl] of [['page.html', page], ['login.html', login]]) {
    const boot = tpl.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(boot, `${name} has an inline boot script`);
    assert.match(boot[1], /'pending'/);
    assert.doesNotMatch(boot[1], /'count'/);
  }
  assert.match(launchSources()['gate.js'], /'data-state', 'count'/);
});

// ---- texts ----

test('every text key is used by a template', () => {
  const theme = load();
  const both = theme.page + theme.login;
  for (const k of Object.keys(theme.texts.tr)) {
    assert.ok(both.includes(`{{t_${k}}}`), `unused text key ${k}`);
  }
});

test('screen-reader sentence takes whole unit phrases', () => {
  const theme = load();
  for (const lang of ['tr', 'en']) {
    const s = theme.texts[lang].remaining_sr;
    for (const p of ['{days}', '{hours}', '{minutes}']) assert.ok(s.includes(p), `${lang} ${p}`);
    assert.doesNotMatch(s, /\{(days|hours|minutes)\} (gün|saat|dakika|days?|hours?|minutes?)\b/);
  }
});

test('login card has its own heading', () => {
  const theme = load();
  for (const lang of ['tr', 'en']) {
    const form = formHtml(render(theme.login, vars(theme, lang)), '/_gate/login');
    assert.match(form, new RegExp(`<h2[^>]*>${theme.texts[lang].login_form_title}</h2>`));
  }
});

test('short language label comes from texts.json', () => {
  const theme = load();
  for (const lang of ['tr', 'en']) {
    const html = render(theme.page, vars(theme, lang));
    const short = theme.texts[lang].other_lang_short;
    assert.ok(short, `${lang}.other_lang_short`);
    assert.match(html, new RegExp(`<span class="tool__short"[^>]*>${short}</span>`));
  }
  const css = readFileSync(join(THEME_DIR, 'assets', 'gate.css'), 'utf8');
  assert.doesNotMatch(css, /text-transform:\s*uppercase/);
});

test('form section is the #gate-form target with a scroll margin', () => {
  const theme = load();
  for (const flash of ['', 'sent']) {
    const html = render(theme.page, vars(theme, 'tr', { flash }));
    const ids = [...html.matchAll(/\bid="gate-form"/g)];
    assert.equal(ids.length, 1);
    const at = html.indexOf('id="gate-form"');
    const open = html.lastIndexOf('<section', at);
    const close = html.indexOf('</section>', at);
    const section = html.slice(open, close);
    assert.ok(open !== -1 && html.slice(open, at).indexOf('>') === -1, 'id is on the section tag');
    assert.match(section, /action="\/_gate\/form"/);
    assert.match(section, /data-status/);
  }
  const css = readFileSync(join(THEME_DIR, 'assets', 'gate.css'), 'utf8');
  assert.match(css, /#gate-form\s*\{[^}]*scroll-margin-top/);
});

test('screen-reader sentence has a last-minute form', () => {
  const theme = load();
  for (const lang of ['tr', 'en']) {
    const last = theme.texts[lang].remaining_sr_last;
    assert.ok(last && !/\d/.test(last), `${lang}.remaining_sr_last`);
    assert.ok(render(theme.page, vars(theme, lang)).includes(`data-last="${last}"`));
  }
});

test('gate.js switches figure alignment at the same breakpoint as the two-column clock', () => {
  const js = launchSources()['gate.js'];
  const css = readFileSync(join(THEME_DIR, 'assets', 'gate.css'), 'utf8');
  const q = js.match(/matchMedia\('(\(max-width: \d+px\))'\)/);
  assert.ok(q, 'gate.js has a max-width media query');
  const block = css.slice(css.indexOf(`@media ${q[1]}`));
  assert.ok(css.includes(`@media ${q[1]}`), `CSS has @media ${q[1]}`);
  assert.match(block.slice(0, block.indexOf('\n}')), /\.count__clock\s*\{[^}]*grid-template-columns/);
});

test('no-JS note with the contact e-mail appears only when Turnstile is configured', () => {
  const theme = load();
  for (const lang of ['tr', 'en']) {
    const note = theme.texts[lang].needs_js;
    assert.ok(note, `${lang}.needs_js`);
    const on = formHtml(render(theme.page, vars(theme, lang)), '/_gate/form');
    const ns = on.match(/<noscript>([\s\S]*?)<\/noscript>/);
    assert.ok(ns, `${lang}: noscript inside the form`);
    assert.ok(ns[1].includes(note));
    assert.match(ns[1], /<a href="mailto:info@lockdownsoft\.tech">info@lockdownsoft\.tech<\/a>/);
    const off = render(theme.page, vars(theme, lang, { turnstile_site_key: '' }));
    assert.doesNotMatch(off, /<noscript>/);
    assert.ok(!off.includes(note));
  }
});
