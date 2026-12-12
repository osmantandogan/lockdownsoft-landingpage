// Prints a GATE_USERS hash for a password read from stdin (never from argv,
// so it does not end up in shell history or process listings).
// Usage: echo -n 'password' | npm run -s hash-password
import { hashPassword } from '../src/passwords.js';

if (process.stdin.isTTY) {
  process.stderr.write('Şifre bekleniyor: yazıp Enter, ardından Ctrl+D ile bitirin (Windows: Ctrl+Z, Enter). '
    + '/ Waiting for the password: type it, press Enter, then Ctrl+D to finish (Windows: Ctrl+Z, Enter).\n');
}

let input = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) input += chunk;

const password = input.replace(/\r?\n$/, '');
if (password === '') {
  process.stderr.write('No password on stdin. Usage: echo -n "password" | npm run -s hash-password\n');
  process.exit(1);
}
process.stdout.write(`${await hashPassword(password)}\n`);
