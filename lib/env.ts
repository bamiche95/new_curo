/**
 * Centralised environment access.
 *
 * Values are read lazily (inside functions) so that a missing variable only
 * fails at the point of use, with a clear message, instead of breaking builds.
 */

const DEFAULT_DB_PORT = 3307;
const DEFAULT_SESSION_TTL_DAYS = 7;
const DEFAULT_COOKIE_NAME = 'curo_session';
/** A minute: long enough that clicking around the list does not open an IMAP session each time. */
const DEFAULT_MAIL_VIEW_SYNC_SECONDS = 60;

function required(name: string): string {
  const value = process.env[name];
  if (!value || value.trim() === '') {
    throw new Error(
      `Missing required environment variable "${name}". Add it to .env (see .env.example).`
    );
  }
  return value;
}

export type DatabaseConfig = {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
};

/** Connection settings for the new application database (`curo_next_db`). */
export function databaseConfig(): DatabaseConfig {
  return {
    host: process.env.NEW_DB_HOST ?? '127.0.0.1',
    port: Number(process.env.NEW_DB_PORT ?? DEFAULT_DB_PORT),
    user: process.env.NEW_DB_USER ?? 'root',
    password: process.env.NEW_DB_PASSWORD ?? '',
    database: process.env.NEW_DB_NAME ?? 'curo_next_db',
  };
}

export type AuthConfig = {
  cookieName: string;
  sessionTtlSeconds: number;
  isProduction: boolean;
};

export function authConfig(): AuthConfig {
  const ttlDays = Number(process.env.SESSION_TTL_DAYS ?? DEFAULT_SESSION_TTL_DAYS);
  return {
    cookieName: process.env.SESSION_COOKIE_NAME ?? DEFAULT_COOKIE_NAME,
    sessionTtlSeconds: (Number.isFinite(ttlDays) && ttlDays > 0 ? ttlDays : DEFAULT_SESSION_TTL_DAYS) * 86_400,
    isProduction: process.env.NODE_ENV === 'production',
  };
}

/** HS256 signing key, derived from `JWT_SECRET`. */
export function jwtSigningKey(): Uint8Array {
  return new TextEncoder().encode(required('JWT_SECRET'));
}

/**
 * The key stored secrets are encrypted with, or `null` when it is not configured.
 *
 * Deliberately *not* `required()`: a deployment that never uses email must still boot,
 * and the settings screen has to be able to say "no key configured" instead of
 * crashing. The encryption layer (`lib/crypto/secret-box.ts`) is what refuses to
 * write or read a secret without it, which is the point at which it actually matters.
 */
export function emailSecretKey(): string | null {
  const value = process.env.EMAIL_SECRET_KEY;
  return value && value.trim() !== '' ? value.trim() : null;
}

/**
 * The bearer token the scheduled `/api/mail/sync` route demands, or `null` when unset.
 *
 * `null` means the route answers 503 rather than 401: a deployment that has not configured a
 * token has not turned the schedule on, and saying "wrong token" would send somebody looking for
 * a typo in a value that does not exist yet.
 */
export function mailSyncToken(): string | null {
  const value = process.env.MAIL_SYNC_TOKEN;
  return value && value.trim() !== '' ? value.trim() : null;
}

/**
 * The bearer token the scheduled `/api/email/reconcile` route demands, or `null` when unset.
 *
 * One token can serve both schedules, because a Task Scheduler job that already holds
 * `MAIL_SYNC_TOKEN` should not need a second secret to pull campaign statistics — but a
 * deployment that wants the two jobs separated can set `EMAIL_STATS_SYNC_TOKEN` and that
 * wins. `null` means neither is configured, and the route answers `503` rather than
 * `401`: "not switched on" is a different answer from "wrong token", exactly as
 * `/api/mail/sync` reasons.
 */
export function emailStatsSyncToken(): string | null {
  for (const name of ['EMAIL_STATS_SYNC_TOKEN', 'MAIL_SYNC_TOKEN'] as const) {
    const value = process.env[name];
    if (value && value.trim() !== '') return value.trim();
  }
  return null;
}

/**
 * Where the application reaches itself, for the one internal fetch it makes.
 *
 *
 * A quote email carries the quote as a PDF, and the PDF is the print route rendered by a headless
 * browser. That browser has to fetch `/quotes/<id>/print` from this same process, with the
 * signed-in person's own cookie — so it needs an address, and the public one (`APP_URL`) is the
 * wrong address for it: behind a reverse proxy the request would leave the machine, re-enter
 * through IIS and land back here, and a proxy that rewrites `Host` would make the app's own
 * cookie rules disagree with it. The loopback address never leaves the box.
 *
 * The default matches how this deployment runs: the transport bridge keeps port 3000 and the CRM
 * runs on 3001 (`TRANSPORT_API_URL` in `.env.example` says the same).
 */
export function appInternalOrigin(): string {
  const value = process.env.APP_INTERNAL_ORIGIN;
  if (value && value.trim() !== '') return value.trim().replace(/\/+$/, '');
  return `http://127.0.0.1:${process.env.PORT ?? 3001}`;
}

/**
 * The Chromium-family browser that prints a quote to PDF, or `null` when none was found.
 *
 * `QUOTE_PDF_BROWSER` wins when it is set, because the one thing this cannot guess is where an
 * administrator installed Edge. The candidates below are the usual places on Windows and on the
 * Linux images a deployment might use; the caller reports the missing browser as a sentence
 * rather than crashing, and `lib/quote-pdf` is the only thing that reads this.
 */
export function quotePdfBrowser(): string | null {
  const configured = process.env.QUOTE_PDF_BROWSER;
  return configured && configured.trim() !== '' ? configured.trim() : null;
}

/**
 * How long a folder may sit unvisited before opening it in /mail syncs it first.
 *
 * Zero would sync on every render, including every click in the message list — the mirror is
 * read on each of those, so the throttle is what keeps page views cheap. A negative or
 * unparsable value falls back to the default rather than disabling the feature silently.
 */
export function mailViewSyncSeconds(): number {
  const raw = Number(process.env.MAIL_VIEW_SYNC_SECONDS ?? DEFAULT_MAIL_VIEW_SYNC_SECONDS);
  return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_MAIL_VIEW_SYNC_SECONDS;
}

