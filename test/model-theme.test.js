import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadTheme, render } from '../src/theme.js';

const THEME_DIR = fileURLToPath(new URL('../theme/', import.meta.url));

// Variables the core supplies besides `t_<key>` (theme contract).
const CONTRACT = [
  'lang', 'other_lang', 'project_name', 'contact_email', 'locations_html', 'accent_color',
  'default_scheme', 'launch_date', 'show_login', 'form_ts', 'turnstile_site_key', 'flash',
  'login_error', 'year',
];

const theme = loadTheme(THEME_DIR);

function vars(lang = 'tr', extra = {}) {
  const v = {};
  for (const [k, val] of Object.entries(theme.texts[lang])) v[`t_${k}`] = val;
  return Object.assign(v, {
    lang,
    other_lang: lang === 'tr' ? 'en' : 'tr',
    project_name: 'Lockdown Software Technology',
    contact_email: 'info@lockdownsoft.tech',
    locations_html: '<span>İstanbul, Türkiye</span><span>Welwyn Garden City, UK</span>',
    accent_color: '',
    default_scheme: 'auto',
    launch_date: '',
    show_login: '1',
    form_ts: 'TS-TOKEN',
    turnstile_site_key: '',
    flash: '',
    login_error: '',
    year: '2026',
  }, extra);
}

const page = (extra, lang) => render(theme.page, vars(lang, extra));
const login = (extra, lang) => render(theme.login, vars(lang, extra));

/** The opening tag of the element carrying `name="<field>"`. */
function fieldTag(html, field) {
  const m = html.match(new RegExp(`<(input|textarea)\\b[^>]*\\bname="${field}"[^>]*>`));
  return m ? m[0] : null;
}

function formBlock(html, action) {
  const m = html.match(new RegExp(`<form\\b[^>]*action="${action}"[^>]*>[\\s\\S]*?</form>`));
  return m ? m[0] : null;
}

test('theme loads', () => {
  assert.equal(typeof theme.page, 'string');
  assert.equal(typeof theme.login, 'string');
});

test('tr and en have identical, non-empty keys', () => {
  const tr = Object.keys(theme.texts.tr).sort();
  const en = Object.keys(theme.texts.en).sort();
  assert.deepEqual(tr, en);
  for (const lang of ['tr', 'en']) {
    for (const [k, v] of Object.entries(theme.texts[lang])) {
      assert.equal(typeof v, 'string', `${lang}.${k}`);
      assert.notEqual(v.trim(), '', `${lang}.${k}`);
    }
  }
});

test('templates use only contract variables and existing text keys', () => {
  const allowed = new Set([...CONTRACT, ...Object.keys(theme.texts.tr).map((k) => `t_${k}`)]);
  for (const [file, tpl] of [['page.html', theme.page], ['login.html', theme.login]]) {
    const names = [...tpl.matchAll(/\{\{\{?\s*[#/]?(\w+)\s*\}?\}\}/g)].map((m) => m[1]);
    assert.ok(names.length > 0);
    for (const n of names) assert.ok(allowed.has(n), `${file} uses undefined variable ${n}`);
  }
});

test('every text key is used by a template', () => {
  const both = theme.page + theme.login;
  for (const k of Object.keys(theme.texts.tr)) {
    assert.ok(both.includes(`t_${k}`), `texts.json key ${k} is never used`);
  }
});

test('page has the contact form posting to /_gate/form', () => {
  const html = page();
  const form = formBlock(html, '/_gate/form');
  assert.ok(form, 'form missing');
  assert.match(form, /method="post"/);
  for (const f of ['name', 'email', 'message', 'website', 'ts']) {
    assert.ok(fieldTag(form, f), `field ${f} missing`);
  }
  assert.match(fieldTag(form, 'ts'), /type="hidden"/);
  assert.match(fieldTag(form, 'ts'), /value="TS-TOKEN"/);
  assert.match(fieldTag(form, 'email'), /type="email"/);
  assert.equal(fieldTag(form, 'message').startsWith('<textarea'), true);
});

test('honeypot is out of tab order, autocomplete off and hidden from assistive tech', () => {
  const html = page();
  const tag = fieldTag(html, 'website');
  assert.match(tag, /tabindex="-1"/);
  assert.match(tag, /autocomplete="off"/);
  assert.match(tag, /value=""/);
  // The wrapper around the honeypot hides it from screen readers.
  const wrap = html.match(/<div\b[^>]*aria-hidden="true"[^>]*>(?:(?!<\/div>)[\s\S])*name="website"/);
  assert.ok(wrap, 'honeypot is not inside an aria-hidden wrapper');
});

test('visible inputs are labelled', () => {
  const html = page();
  for (const f of ['name', 'email', 'message']) {
    const id = fieldTag(html, f).match(/\bid="([^"]+)"/)?.[1];
    assert.ok(id, `${f} has no id`);
    assert.match(html, new RegExp(`<label\\b[^>]*for="${id}"`));
    assert.match(fieldTag(html, f), /\brequired\b/);
  }
  const lhtml = login();
  for (const f of ['username', 'password']) {
    const id = fieldTag(lhtml, f).match(/\bid="([^"]+)"/)?.[1];
    assert.ok(id, `${f} has no id`);
    assert.match(lhtml, new RegExp(`<label\\b[^>]*for="${id}"`));
  }
});

test('privacy note sits inside the contact form in both languages', () => {
  for (const lang of ['tr', 'en']) {
    const note = theme.texts[lang].privacy_note;
    assert.equal(typeof note, 'string', `${lang}.privacy_note missing`);
    const html = page({}, lang);
    assert.ok(formBlock(html, '/_gate/form').includes(render('{{n}}', { n: note })), `${lang} note not in form`);
  }
  assert.notEqual(theme.texts.tr.privacy_note, theme.texts.en.privacy_note);
});

test('login link only when show_login is set', () => {
  assert.match(page({ show_login: '1' }), /href="\/_gate\/login"/);
  assert.doesNotMatch(page({ show_login: '' }), /\/_gate\/login/);
});

test('Turnstile only when a site key is set', () => {
  const off = page({ turnstile_site_key: '' });
  assert.doesNotMatch(off, /turnstile/i);
  assert.doesNotMatch(off, /challenges\.cloudflare\.com/);
  const on = page({ turnstile_site_key: 'SITE-KEY' });
  assert.match(on, /data-sitekey="SITE-KEY"/);
  assert.match(on, /<script\b[^>]*src="https:\/\/challenges\.cloudflare\.com\/turnstile\/v0\/api\.js/);
  // The widget sits inside the form so its token is submitted with it.
  assert.match(formBlock(on, '/_gate/form'), /data-sitekey="SITE-KEY"/);
});

test('no-JS note for Turnstile only when a site key is set', () => {
  for (const lang of ['tr', 'en']) {
    const on = formBlock(page({ turnstile_site_key: 'SITE-KEY' }, lang), '/_gate/form');
    const note = on.match(/<noscript>[\s\S]*?<\/noscript>/);
    assert.ok(note, `${lang}: noscript note missing inside the form`);
    assert.ok(note[0].includes(render('{{n}}', { n: theme.texts[lang].turnstile_noscript })));
    assert.match(note[0], /href="mailto:info@lockdownsoft\.tech"/);
    assert.doesNotMatch(page({ turnstile_site_key: '' }, lang), /<noscript>/);
  }
});

test('completed success step carries a hidden "done" label', () => {
  for (const lang of ['tr', 'en']) {
    const done = theme.texts[lang].sent_step_done;
    assert.equal(typeof done, 'string', `${lang}.sent_step_done missing`);
    const li = page({}, lang).match(/<li class="is-done">[\s\S]*?<\/li>/);
    assert.ok(li);
    assert.ok(li[0].includes(`<span class="visually-hidden">${render('{{n}}', { n: done })}`));
  }
});

test('no third-party requests besides Turnstile', () => {
  for (const tpl of [page({ turnstile_site_key: '' }), login()]) {
    const urls = [...tpl.matchAll(/(?:src|href)="(https?:)?\/\/[^"]*"/g)].map((m) => m[0]);
    assert.deepEqual(urls, []);
  }
  const css = readFileSync(new URL('../theme/assets/klasik.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /url\(\s*['"]?(https?:)?\/\//);
  assert.doesNotMatch(css, /@import/);
});

test('flash state is rendered and every state has a message', () => {
  for (const flash of ['sent', 'error_invalid', 'error_rate', 'error_verify']) {
    const html = page({ flash });
    assert.match(html, new RegExp(`data-flash="${flash}"`));
    assert.match(html, new RegExp(`data-msg="${flash}"`));
  }
  assert.match(page(), /data-msg="error_network"/);
});

test('form status is a persistent, addressable live region', () => {
  const html = page({ flash: 'error_rate' });
  assert.match(html, /<p class="form-status" id="form-status" role="status"/);
  // Hiding the empty region would drop it from the accessibility tree,
  // and text inserted into it later would not be announced.
  const css = readFileSync(new URL('../theme/assets/klasik.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /\.form-status:empty/);
  assert.doesNotMatch(css, /\.form-status\s*\{[^}]*display:\s*none/);
});

test('form panel carries the gate-form anchor used by the no-JS redirect', () => {
  const html = page({ flash: 'sent' });
  const panel = html.match(/<section\b[^>]*\bid="gate-form"[^>]*>[\s\S]*?<\/section>/);
  assert.ok(panel, 'no element with id="gate-form"');
  assert.ok(formBlock(panel[0], '/_gate/form'), 'form is not inside #gate-form');
  assert.match(panel[0], /data-msg="sent"/);
  assert.equal((html.match(/\bid="gate-form"/g) ?? []).length, 1);
});

test('language switch links to the other language', () => {
  assert.match(page({}, 'tr'), /href="\/\?lang=en"/);
  assert.match(page({}, 'en'), /href="\/\?lang=tr"/);
  assert.match(page({}, 'en'), /<html lang="en"/);
});

test('accent colour override only when set', () => {
  assert.doesNotMatch(page({ accent_color: '' }), /--accent:\s*;/);
  assert.match(page({ accent_color: '#ff6600' }), /--accent:\s*#ff6600/);
});

test('default scheme is exposed for the pre-paint script', () => {
  assert.match(page({ default_scheme: 'light' }), /data-default-scheme="light"/);
  assert.match(login({ default_scheme: 'dark' }), /data-default-scheme="dark"/);
});

test('footer carries year and project name; contact e-mail and locations present', () => {
  const html = page();
  assert.match(html, /2026/);
  assert.match(html, /href="mailto:info@lockdownsoft\.tech"/);
  assert.ok(html.includes('<span>İstanbul, Türkiye</span>'));
});

test('login page posts username and password to /_gate/login', () => {
  const form = formBlock(login(), '/_gate/login');
  assert.ok(form);
  assert.match(form, /method="post"/);
  assert.match(fieldTag(form, 'username'), /autocomplete="username"/);
  assert.match(fieldTag(form, 'password'), /type="password"/);
  assert.match(fieldTag(form, 'password'), /autocomplete="current-password"/);
});

test('login errors render a message for invalid and locked', () => {
  assert.doesNotMatch(login({ login_error: '' }), /role="alert"/);
  for (const e of ['invalid', 'locked']) {
    const html = login({ login_error: e });
    assert.match(html, new RegExp(`data-error="${e}"`));
    assert.match(html, /role="alert"/);
  }
  assert.match(login(), /href="\/"/);
});

test('canvas is aria-hidden', () => {
  assert.match(page(), /<canvas\b[^>]*aria-hidden="true"/);
});

test('every asset the templates and CSS reference exists', () => {
  const css = readFileSync(new URL('../theme/assets/klasik.css', import.meta.url), 'utf8');
  const refs = new Set();
  for (const src of [page({ turnstile_site_key: 'k' }), login()]) {
    for (const m of src.matchAll(/\/_gate\/assets\/([^"')\s]+)/g)) refs.add(m[1]);
  }
  for (const m of css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) {
    refs.add(m[1].replace(/^\/_gate\/assets\//, '').replace(/^\.\//, ''));
  }
  assert.ok(refs.size >= 4);
  for (const r of refs) assert.ok(theme.assetPath(r), `asset ${r} does not exist`);
});

test('font licences ship with the fonts', () => {
  for (const f of ['fonts/DM-Sans-OFL.txt', 'fonts/Instrument-Serif-OFL.txt']) {
    assert.ok(theme.assetPath(f), `${f} missing`);
  }
});
