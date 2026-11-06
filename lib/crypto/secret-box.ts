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
 *
 * The envelope itself lives in `secret-box-core.ts`, which imports nothing but
 * `node:crypto` and takes the key as an argument. This module is the application's entry
 * point: it reads `EMAIL_SECRET_KEY` and carries `server-only`. The split is not tidiness
 * — `server-only` throws outside a Server Component graph, so the NSSM-hosted mailbox
 * sync worker and the `npm run mail:check` diagnostic cannot import this file, yet they
 * must read the same ciphertext from the same database. One implementation, two doors.
 */
import 'server-only';

import { emailSecretKey } from '@/lib/env';
import { decodeSecretKey, decryptSecretWith, encryptSecretWith } from '@/lib/crypto/secret-box-core';

// The format's constants and the helpers that need no key are defined once, in the core,
// and re-exported here so every existing `@/lib/crypto/secret-box` import keeps working.
export {
  KEY_BYTES,
  TAG_BYTES,
  SecretBoxError,
  generateSecretKey,
  secretHint,
  secretsMatch,
} from '@/lib/crypto/secret-box-core';

/**
 * The 32-byte key, decoded once per process.
 *
 * The decoding rules — base64, base64url or hex, decoded to exactly 32 bytes — live in the
 * core, which the worker calls too. A key this module accepts is therefore never one the
 * worker rejects, and the "a short key is padded by Node and quietly weakens everything"
 * guard exists in exactly one place.
 */
let cachedKey: Buffer | null = null;

function key(): Buffer {
  if (cachedKey) return cachedKey;
  cachedKey = decodeSecretKey(emailSecretKey());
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
  return encryptSecretWith(key(), plaintext);
}

/**
 * Decrypts a `v1.…` envelope.
 *
 * Anything unreadable — a truncated value, a payload from another key, a tampered
 * one — throws `SecretBoxError`. Callers turn that into "re-enter the credential"
 * rather than a crash or, worse, an empty key sent to the provider.
 */
export function decryptSecret(payload: string | null | undefined): string {
  return decryptSecretWith(key(), payload);
}

// `secretHint`, `secretsMatch` and `generateSecretKey` need no key, so they are
// implemented in the core and re-exported above.
