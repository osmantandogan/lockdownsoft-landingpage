import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTheme, render, pickLang, normalizeLang } from '../src/theme.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/theme/', import.meta.url));

function tmp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'gate-theme-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// ---- render ----

test('render escapes {{x}}', () => {
  assert.equal(render('<p>{{x}}</p>', { x: `<a href="y">&'` }),
    '<p>&lt;a href=&quot;y&quot;&gt;&amp;&#39;</p>');
});

test('render inserts {{{x}}} raw', () => {
  assert.equal(render('{{{x}}}|{{x}}', { x: '<b>' }), '<b>|&lt;b&gt;');
});

test('render shows {{#x}} blocks only for non-empty strings', () => {
  const tpl = 'a{{#x}}[{{x}}]{{/x}}b';
  assert.equal(render(tpl, { x: 'v' }), 'a[v]b');
  assert.equal(render(tpl, { x: '' }), 'ab');
  assert.equal(render(tpl, {}), 'ab');
});

test('render handles several and multi-line blocks', () => {
  const tpl = '{{#a}}A\n{{b}}\n{{/a}}{{#b}}B{{/b}}{{#c}}C{{/c}}';
  assert.equal(render(tpl, { a: '1', b: '2', c: '' }), 'A\n2\nB');
});

test('render handles nested blocks', () => {
  const tpl = '{{#a}}<{{#b}}B{{/b}}>{{/a}}';
  assert.equal(render(tpl, { a: '1', b: '1' }), '<B>');
  assert.equal(render(tpl, { a: '1', b: '' }), '<>');
  assert.equal(render(tpl, { a: '', b: '1' }), '');
});

test('render leaves unknown variables empty', () => {
  assert.equal(render('[{{nope}}][{{{nope}}}]', {}), '[][]');
  assert.equal(render('[{{constructor}}][{{toString}}]', {}), '[][]');
});

test('render never re-scans substituted values', () => {
  const vars = { x: '{{y}}', r: '{{{y}}}', s: '{{#y}}z{{/y}}', y: 'SECRET' };
  assert.equal(render('{{x}}', vars), '{{y}}');
  assert.equal(render('{{{r}}}', vars), '{{{y}}}');
  assert.equal(render('{{x}}{{s}}', vars), '{{y}}{{#y}}z{{/y}}');
});

test('render tolerates whitespace inside tags and stringifies numbers', () => {
  assert.equal(render('{{ x }}{{{ x }}}', { x: 7 }), '77');
});

// ---- loadTheme ----

test('loadTheme reads the fixture theme', () => {
  const theme = loadTheme(FIXTURE);
  assert.match(theme.page, /FIXTURE-PAGE/);
  assert.match(theme.login, /FIXTURE-LOGIN/);
  assert.equal(typeof theme.texts.tr.title, 'string');
  assert.equal(typeof theme.texts.en.title, 'string');
  assert.equal(theme.assetPath('a.txt'), resolve(FIXTURE, 'assets/a.txt'));
});

test('fixture theme exercises the whole contract', () => {
  const { page, login } = loadTheme(FIXTURE);
  for (const s of ['{{t_title}}', '{{{locations_html}}}', '{{#flash}}', 'name="name"',
    'name="email"', 'name="message"', 'name="website"', 'name="ts"', '{{form_ts}}',
    'name="cf-turnstile-response"', 'action="/_gate/form"', '{{#show_login}}', 'id="gate-form"']) {
    assert.ok(page.includes(s), `page.html missing ${s}`);
  }
  for (const s of ['action="/_gate/login"', 'name="username"', 'name="password"', '{{#login_error}}']) {
    assert.ok(login.includes(s), `login.html missing ${s}`);
  }
});

test('loadTheme on an empty dir throws naming the missing file', (t) => {
  const dir = tmp(t);
  assert.throws(() => loadTheme(dir), /page\.html/);
});

test('loadTheme names each missing file', (t) => {
  const dir = tmp(t);
  writeFileSync(join(dir, 'page.html'), 'p');
  assert.throws(() => loadTheme(dir), /login\.html/);
  writeFileSync(join(dir, 'login.html'), 'l');
  assert.throws(() => loadTheme(dir), /texts\.json/);
});

test('loadTheme rejects invalid texts.json', (t) => {
  const dir = tmp(t);
  writeFileSync(join(dir, 'page.html'), 'p');
  writeFileSync(join(dir, 'login.html'), 'l');
  writeFileSync(join(dir, 'texts.json'), '{ nope');
  assert.throws(() => loadTheme(dir), /texts\.json/);
  writeFileSync(join(dir, 'texts.json'), '{"tr":{}}');
  assert.throws(() => loadTheme(dir), /texts\.json.*"en"/);
});

test('assetPath rejects traversal and anything outside assets/', () => {
  const theme = loadTheme(FIXTURE);
  for (const name of ['../texts.json', '/etc/passwd', '..', '.', '', 'x/../../page.html',
    'missing.txt', 'a.txt\0', undefined, null]) {
    assert.equal(theme.assetPath(name), null, String(name));
  }
});

test('assetPath rejects a symlink pointing out of assets/', (t) => {
  const dir = tmp(t);
  writeFileSync(join(dir, 'page.html'), 'p');
  writeFileSync(join(dir, 'login.html'), 'l');
  writeFileSync(join(dir, 'texts.json'), '{"tr":{},"en":{}}');
  mkdirSync(join(dir, 'assets'));
  symlinkSync(join(dir, 'texts.json'), join(dir, 'assets', 'link.json'));
  const theme = loadTheme(dir);
  assert.equal(theme.assetPath('link.json'), null);
});

test('assetPath is null when the theme has no assets dir', (t) => {
  const dir = tmp(t);
  writeFileSync(join(dir, 'page.html'), 'p');
  writeFileSync(join(dir, 'login.html'), 'l');
  writeFileSync(join(dir, 'texts.json'), '{"tr":{},"en":{}}');
  assert.equal(loadTheme(dir).assetPath('a.txt'), null);
});

// ---- pickLang ----

function req({ url = '/', cookie, al } = {}) {
  const headers = {};
  if (cookie !== undefined) headers.cookie = cookie;
  if (al !== undefined) headers['accept-language'] = al;
  return { url, headers };
}

test('pickLang: query beats cookie beats header', () => {
  assert.equal(pickLang(req({ url: '/?lang=en', cookie: 'gate_lang=tr', al: 'tr' })), 'en');
  assert.equal(pickLang(req({ url: '/?lang=tr', cookie: 'gate_lang=en', al: 'en' })), 'tr');
  assert.equal(pickLang(req({ cookie: 'x=1; gate_lang=en', al: 'tr' })), 'en');
  assert.equal(pickLang(req({ cookie: 'gate_lang=tr', al: 'en' })), 'tr');
});

test('pickLang: Accept-Language picks the first of tr/en found', () => {
  assert.equal(pickLang(req({ al: 'en-GB,tr;q=0.5' })), 'en');
  assert.equal(pickLang(req({ al: 'de-DE, tr-TR;q=0.8, en;q=0.5' })), 'tr');
  assert.equal(pickLang(req({ al: 'EN-us' })), 'en');
});

test('pickLang: defaults to tr', () => {
  assert.equal(pickLang(req()), 'tr');
  assert.equal(pickLang(req({ al: 'de, fr' })), 'tr');
});

test('pickLang: unsupported values are ignored', () => {
  assert.equal(pickLang(req({ url: '/?lang=de', cookie: 'gate_lang=en' })), 'en');
  assert.equal(pickLang(req({ url: '/?lang=de', cookie: 'gate_lang=fr', al: 'en' })), 'en');
  assert.equal(pickLang(req({ url: '/?lang=english' })), 'tr');
});

test('normalizeLang: trimmed, case-insensitive, tr/en only', () => {
  assert.equal(normalizeLang('en'), 'en');
  assert.equal(normalizeLang(' EN '), 'en');
  assert.equal(normalizeLang('Tr'), 'tr');
  assert.equal(normalizeLang('de'), null);
  assert.equal(normalizeLang(''), null);
  assert.equal(normalizeLang(null), null);
  assert.equal(normalizeLang(undefined), null);
});

test('pickLang: query and cookie values are matched case-insensitively and trimmed', () => {
  assert.equal(pickLang(req({ url: '/?lang=%20EN%20', cookie: 'gate_lang=tr' })), 'en');
  assert.equal(pickLang(req({ cookie: 'gate_lang= En ' })), 'en');
});

test('pickLang: never throws on odd input', () => {
  assert.equal(pickLang({ url: '//%zz?lang=%E0', headers: { cookie: 'gate_lang=%E0' } }), 'tr');
  assert.equal(pickLang({ headers: {} }), 'tr');
});
