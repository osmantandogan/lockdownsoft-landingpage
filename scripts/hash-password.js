// Prints a GATE_USERS hash for a password read from stdin (never from argv,
// so it does not end up in shell history or process listings).
// Usage: echo -n 'password' | npm run -s hash-password
import { hashPassword } from '../src/passwords.js';

let input = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) input += chunk;

const password = input.replace(/\r?\n$/, '');
if (password === '') {
  process.stderr.write('No password on stdin. Usage: echo -n "password" | npm run -s hash-password\n');
  process.exit(1);
}
process.stdout.write(`${await hashPassword(password)}\n`);
