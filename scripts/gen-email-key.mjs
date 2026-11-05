/**
 * Prints a fresh key for `EMAIL_SECRET_KEY`.
 *
 *   npm run email:gen-key
 *
 * 32 random bytes, base64 — the AES-256 key `lib/crypto/secret-box.ts` decrypts
 * stored credentials with. Run it once per deployment and paste the result into
 * `.env`; changing it afterwards makes every stored secret unreadable, by design.
 */
import { randomBytes } from 'node:crypto';

const key = randomBytes(32).toString('base64');

console.log('\nAdd this line to .env (and to your host\'s environment):\n');
console.log(`EMAIL_SECRET_KEY=${key}\n`);
console.log('Keep a copy somewhere safe — losing this key means re-entering every stored credential.');
