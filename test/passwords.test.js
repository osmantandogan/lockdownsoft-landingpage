import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hashPassword, verifyPassword } from '../src/passwords.js';

const SCRIPT = fileURLToPath(new URL('../scripts/hash-password.js', import.meta.url));
// `script` (util-linux) gives the child a terminal as stdin.
const hasScript = spawnSync('script', ['--version'], { encoding: 'utf8' }).status === 0;

test('hashPassword produces scrypt.<salt>.<key> in base64url', async () => {
  const hash = await hashPassword('secret');
  assert.match(hash, /^scrypt\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  const [, salt, key] = hash.split('.');
  assert.equal(Buffer.from(salt, 'base64url').length, 16);
  assert.equal(Buffer.from(key, 'base64url').length, 32);
});

test('same password hashes differently each time (random salt)', async () => {
  assert.notEqual(await hashPassword('secret'), await hashPassword('secret'));
});

test('verifyPassword round-trip is true', async () => {
  const hash = await hashPassword('şifre-Ğüç 123');
  assert.equal(await verifyPassword('şifre-Ğüç 123', hash), true);
});

test('verifyPassword with wrong password is false', async () => {
  const hash = await hashPassword('secret');
  assert.equal(await verifyPassword('Secret', hash), false);
  assert.equal(await verifyPassword('', hash), false);
});

test('verifyPassword with malformed hash is false and never throws', async () => {
  const good = await hashPassword('x');
  const [, salt, key] = good.split('.');
  for (const bad of [
    'garbage',
    '',
    'scrypt..',
    `scrypt.${salt}`,
    `bcrypt.${salt}.${key}`,
    `scrypt.${salt}.${key}.extra`,
    `scrypt.${salt}.${key.slice(0, 10)}`,
    `scrypt.!!!.${key}`,
    null,
    undefined,
    42,
  ]) {
    assert.equal(await verifyPassword('x', bad), false, `hash: ${String(bad)}`);
  }
  assert.equal(await verifyPassword(undefined, good), false);
});

/**
 * Runs the script on a terminal (via `script`), typing `keys` once the hint
 * has appeared. Resolves with {status, output} (terminal output, both streams).
 */
function runOnTerminal(keys) {
  return new Promise((resolve, reject) => {
    const child = spawn('script', ['-qec', `"${process.execPath}" "${SCRIPT}"`, '/dev/null'], {
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    let output = '';
    let typed = false;
    const timer = setTimeout(() => child.kill(), 15000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      output += d;
      if (!typed && output.includes('Enter')) {
        typed = true;
        child.stdin.write(keys);
      }
    });
    child.on('error', reject);
    child.on('close', (status) => {
      clearTimeout(timer);
      child.stdin.destroy();
      resolve({ status, output });
    });
  });
}

const terminal = { skip: !hasScript, timeout: 20000 };

test('hash-password: on a terminal it hints in TR/EN, hides the typed password, prints the hash', terminal, async () => {
  const { status, output } = await runOnTerminal('gizli şifre\r');
  assert.equal(status, 0);
  assert.ok(!output.includes('gizli'), 'password not echoed');
  const lines = output.split(/\r?\n/);
  const hint = lines.filter((l) => l.includes('Enter'));
  assert.equal(hint.length, 1, 'one hint line');
  assert.match(hint[0], /Şifre/);
  assert.match(hint[0], /password/i);
  const hash = lines.find((l) => l.startsWith('scrypt.'));
  assert.ok(await verifyPassword('gizli şifre', hash));
});

test('hash-password: backspace removes the last character on a terminal', terminal, async () => {
  const { status, output } = await runOnTerminal('gizli şifreXY\u007f\b\r');
  assert.equal(status, 0);
  const hash = output.split(/\r?\n/).find((l) => l.startsWith('scrypt.'));
  assert.ok(await verifyPassword('gizli şifre', hash));
});

test('hash-password: terminal escape sequences (arrow keys etc.) are ignored', terminal, async () => {
  const { status, output } = await runOnTerminal('gizli \u001b[A\u001b[D\u001b[1;5Cşifre\u001bOB\u001b[3~\r');
  assert.equal(status, 0);
  const hash = output.split(/\r?\n/).find((l) => l.startsWith('scrypt.'));
  assert.ok(await verifyPassword('gizli şifre', hash));
});

test('hash-password: Ctrl-C on a terminal cancels without a hash', terminal, async () => {
  const { status, output } = await runOnTerminal('gizli\u0003');
  assert.equal(status, 130);
  assert.ok(!output.includes('scrypt.'));
  assert.ok(!output.includes('gizli'));
});

test('hash-password: from a pipe it prints only the hash, no hint', async () => {
  const run = spawnSync(process.execPath, [SCRIPT], { input: 'gizli şifre', encoding: 'utf8', timeout: 15000 });
  assert.equal(run.status, 0);
  assert.equal(run.stderr, '');
  assert.ok(await verifyPassword('gizli şifre', run.stdout.trim()));
});
