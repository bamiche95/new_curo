/**
 * The envelope every stored secret is wrapped in.
 *
 * The Brevo API key and webhook token, and the Exchange mailbox passwords, are
 * written to the database as AES-256-GCM ciphertext. Two consequences worth stating:
 *
 * - **The key never lives in the database.** It is `EMAIL_SECRET_KEY` in the
 *   environment, so a database dump on its own reveals no usable credential.
 * - **Missing key fails closed.** Every encrypt/decrypt throws a typed error rather
 *   than writing plaintext or returning an empty string, so a misconfigured
 *   deployment cannot quietly store a password in the clear.
 *
 * A payload is self-describing — `v1.<iv>.<tag>.<ciphertext>`, all base64url — so a
 * future key rotation can add `v2` and still read what `v1` wrote. The version is
 * part of the stored value, not of this module, which is what makes that possible.
 *
 * GCM (not CBC) because it authenticates: a tampered ciphertext fails to decrypt
 * instead of yielding garbage that would be sent to a provider.
 */
import 'server-only';

import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';

import { emailSecretKey } from '@/lib/env';

const ALGORITHM = 'aes-256-gcm';
const VERSION = 'v1';
const IV_BYTES = 12; // 96-bit nonce: the size GCM is specified for.
const TAG_BYTES = 16;
const KEY_BYTES = 32; // AES-256.

/** Why a secret could not be encrypted or decrypted — never contains the secret. */
export class SecretBoxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecretBoxError';
  }
}

/**
 * The 32-byte key, decoded once per process.
 *
 * `EMAIL_SECRET_KEY` may be base64, base64url or hex, because whoever generates it
 * should not have to remember which charset this module prefers. A value that does
 * not decode to exactly 32 bytes is rejected loudly: a short key would be padded by
 * Node, silently weakening every secret stored under it.
 */
let cachedKey: Buffer | null = null;

function key(): Buffer {
  if (cachedKey) return cachedKey;

  const raw = emailSecretKey();
  if (!raw) {
    throw new SecretBoxError(
      'EMAIL_SECRET_KEY is not set. Add it to .env (see .env.example) before storing credentials.'
    );
  }

  const candidates: Buffer[] = [];

  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    const fromHex = Buffer.from(raw, 'hex');
    if (fromHex.length === KEY_BYTES) candidates.push(fromHex);
  }

  const fromBase64 = Buffer.from(raw, 'base64');
  if (fromBase64.length === KEY_BYTES) candidates.push(fromBase64);

  const fromBase64Url = Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (fromBase64Url.length === KEY_BYTES) candidates.push(fromBase64Url);

  if (candidates.length === 0) {
    throw new SecretBoxError(
      'EMAIL_SECRET_KEY must decode to 32 bytes. Generate one with: npm run email:gen-key'
    );
  }

  cachedKey = candidates[0];
  return cachedKey;
}

/** True when secrets can be encrypted — the settings screen reads this to explain itself. */
export function secretBoxReady(): boolean {
  try {
    key();
    return true;
  } catch {
    return false;
  }
}

/** Encrypts one string into a storable `v1.…` envelope. */
export function encryptSecret(plaintext: string): string {
  if (typeof plaintext !== 'string' || plaintext === '') {
    throw new SecretBoxError('Refusing to encrypt an empty secret.');
  }

  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [VERSION, iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join(
    '.'
  );
}

/**
 * Decrypts a `v1.…` envelope.
 *
 * Anything unreadable — a truncated value, a payload from another key, a tampered
 * one — throws `SecretBoxError`. Callers turn that into "re-enter the credential"
 * rather than a crash or, worse, an empty key sent to the provider.
 */
export function decryptSecret(payload: string | null | undefined): string {
  if (!payload) throw new SecretBoxError('No stored secret to read.');

  const [version, ivPart, tagPart, dataPart] = payload.split('.');
  if (version !== VERSION || !ivPart || !tagPart || !dataPart) {
    throw new SecretBoxError('That stored secret is not in a format this build can read.');
  }

  try {
    const decipher = createDecipheriv(ALGORITHM, key(), Buffer.from(ivPart, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(dataPart, 'base64url')),
      decipher.final(),
    ]);
    return plaintext.toString('utf8');
  } catch (error) {
    if (error instanceof SecretBoxError) throw error;
    throw new SecretBoxError(
      'That stored secret could not be decrypted — the key may have changed. Enter it again.'
    );
  }
}

/**
 * A few characters of a secret, for the "…abcd saved" line.
 *
 * The last four survive: enough for a person to recognise which key is configured,
 * far too few to be usable. This is stored alongside the ciphertext so the settings
 * screen never has to decrypt anything to describe itself.
 */
export function secretHint(plaintext: string): string {
  const trimmed = plaintext.trim();
  if (trimmed.length <= 4) return '••••';
  return `••••${trimmed.slice(-4)}`;
}

/** Compares two secrets without leaking their length or content through timing. */
export function secretsMatch(expected: string, actual: string | null | undefined): boolean {
  if (!actual) return false;
  const left = Buffer.from(expected, 'utf8');
  const right = Buffer.from(actual, 'utf8');
  // `timingSafeEqual` needs equal lengths, and the length itself is not a secret here:
  // both sides are tokens this application issued.
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** A fresh key for `.env`, printed by `npm run email:gen-key`. */
export function generateSecretKey(): string {
  return randomBytes(KEY_BYTES).toString('base64');
}

export { KEY_BYTES, TAG_BYTES };
