// Prints a GATE_USERS hash for a password read from stdin (never from argv,
// so it does not end up in shell history or process listings).
// Usage: echo -n 'password' | npm run -s hash-password
// On a terminal the password is typed without being shown.
import { hashPassword } from '../src/passwords.js';

const HINT = 'Şifreyi yazın (ekranda görünmez) ve Enter\'a basın; vazgeçmek için Ctrl+C. '
  + '/ Type the password (it is not shown) and press Enter; Ctrl+C to cancel.\n';

/** Reads one line from a terminal with echo off. Resolves null on Ctrl-C. */
function readHidden(stdin) {
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  process.stderr.write(HINT);
  return new Promise((resolve) => {
    const chars = [];
    // Escape sequences (arrow keys, Delete, ...) are skipped entirely:
    // ESC [ params final, ESC O x, or ESC x.
    let escape = null;
    const done = (value) => {
      stdin.removeListener('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stderr.write('\n');
      resolve(value);
    };
    function onData(text) {
      for (const ch of text) {
        if (escape === 'start') {
          escape = ch === '[' ? 'csi' : ch === 'O' ? 'ss3' : null;
          continue;
        }
        if (escape === 'csi') {
          if (ch >= '@' && ch <= '~') escape = null;
          continue;
        }
        if (escape === 'ss3') {
          escape = null;
          continue;
        }
        if (ch === '\u001b') {
          escape = 'start';
          continue;
        }
        if (ch === '\r' || ch === '\n' || ch === '\u0004') return done(chars.join(''));
        if (ch === '\u0003') return done(null);
        if (ch === '\u007f' || ch === '\b') chars.pop();
        else if (ch >= ' ') chars.push(ch);
      }
      return undefined;
    }
    stdin.on('data', onData);
  });
}

async function readPiped(stdin) {
  let input = '';
  stdin.setEncoding('utf8');
  for await (const chunk of stdin) input += chunk;
  return input.replace(/\r?\n$/, '');
}

const password = process.stdin.isTTY ? await readHidden(process.stdin) : await readPiped(process.stdin);
if (password === null) process.exit(130);
if (password === '') {
  process.stderr.write('No password on stdin. Usage: echo -n "password" | npm run -s hash-password\n');
  process.exit(1);
}
process.stdout.write(`${await hashPassword(password)}\n`);
