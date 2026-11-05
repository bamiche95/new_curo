/**
 * Exchange mailboxes: the credentials this CRM may one day send or read through.
 *
 * Today the table exists for one purpose — the health check — so this module is
 * deliberately small: list, save, delete, and record a check. Passwords are written
 * encrypted and never leave the database except through `mailboxCredentials`, which only
 * the EWS client calls.
 */
import 'server-only';

import { v4 as uuidv4 } from 'uuid';

import { verifySession } from '@/lib/auth/dal';
import { decryptSecret, encryptSecret, secretBoxReady, secretHint } from '@/lib/crypto/secret-box';
import { queryOne, queryRows, run } from '@/lib/db';
import type { EwsCredentials } from '@/lib/email/exchange-ews';

export type MailboxRow = {
  id: string;
  name: string;
  email: string;
  username: string;
  passwordHint: string | null;
  ewsUrl: string;
  verifyTls: boolean;
  isActive: boolean;
  lastCheckedAt: Date | null;
  lastCheckStatus: string | null;
  lastCheckMessage: string | null;
};

type RawMailbox = {
  id: string;
  name: string;
  email: string;
  username: string;
  password_hint: string | null;
  ews_url: string;
  verify_tls: number;
  is_active: number;
  last_checked_at: Date | null;
  last_check_status: string | null;
  last_check_message: string | null;
};

const MAILBOX_SELECT = `SELECT id, name, email, username, password_hint, ews_url, verify_tls,
       is_active, last_checked_at, last_check_status, last_check_message
  FROM exchange_mailboxes`;

function toMailbox(row: RawMailbox): MailboxRow {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    username: row.username,
    passwordHint: row.password_hint,
    ewsUrl: row.ews_url,
    verifyTls: Boolean(row.verify_tls),
    isActive: Boolean(row.is_active),
    lastCheckedAt: row.last_checked_at,
    lastCheckStatus: row.last_check_status,
    lastCheckMessage: row.last_check_message,
  };
}

export async function listMailboxes(): Promise<MailboxRow[]> {
  await verifySession();
  const rows = await queryRows<RawMailbox>(`${MAILBOX_SELECT} ORDER BY name ASC`);
  return rows.map(toMailbox);
}

export type MailboxInput = {
  id?: string;
  name: string;
  email: string;
  username: string;
  password?: string;
  ewsUrl: string;
  verifyTls: boolean;
  isActive: boolean;
};

export type MailboxWriteResult = { ok: true; id: string } | { ok: false; error: string };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Creates or updates a mailbox.
 *
 * An empty password means "keep the stored one", the same rule the Brevo screen follows,
 * so renaming a mailbox or fixing its URL never forces the password to be typed again.
 */
export async function saveMailbox(input: MailboxInput): Promise<MailboxWriteResult> {
  const user = await verifySession();
  if (!user.isAdmin) return { ok: false, error: 'Only an administrator can manage mailboxes.' };

  const name = String(input.name ?? '').trim();
  const email = String(input.email ?? '').trim().toLowerCase();
  const username = String(input.username ?? '').trim();
  const ewsUrl = String(input.ewsUrl ?? '').trim();
  const password = String(input.password ?? '').trim();

  if (!name) return { ok: false, error: 'A mailbox name is required.' };
  if (name.length > 150) return { ok: false, error: 'Mailbox names are limited to 150 characters.' };
  if (!EMAIL_PATTERN.test(email)) {
    return { ok: false, error: 'A valid mailbox email address is required.' };
  }
  if (!username) return { ok: false, error: 'A username is required (DOMAIN\\user or user@domain).' };
  if (!/^https:\/\/.+/i.test(ewsUrl)) {
    return { ok: false, error: 'The EWS URL must start with https://.' };
  }
  if (ewsUrl.length > 300) return { ok: false, error: 'That EWS URL is too long.' };

  const existing = input.id
    ? await queryOne<{ id: string }>('SELECT id FROM exchange_mailboxes WHERE id = ? LIMIT 1', [
        input.id,
      ])
    : undefined;

  if (input.id && !existing) return { ok: false, error: 'That mailbox no longer exists.' };

  if (!existing && !password) {
    return { ok: false, error: 'A password is required for a new mailbox.' };
  }
  if (password && !secretBoxReady()) {
    return {
      ok: false,
      error:
        'EMAIL_SECRET_KEY is missing or invalid, so passwords cannot be encrypted. Run "npm run email:gen-key" and add the value to .env.',
    };
  }

  const now = new Date();

  if (!existing) {
    const id = uuidv4();
    await run(
      `INSERT INTO exchange_mailboxes
         (id, name, email, username, password_cipher, password_hint, ews_url, auth_type,
          verify_tls, is_active, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'basic', ?, ?, ?, ?, ?)`,
      [
        id,
        name,
        email,
        username,
        encryptSecret(password),
        secretHint(password),
        ewsUrl,
        input.verifyTls ? 1 : 0,
        input.isActive ? 1 : 0,
        user.id,
        now,
        now,
      ]
    );
    return { ok: true, id };
  }

  const assignments = [
    'name = ?',
    'email = ?',
    'username = ?',
    'ews_url = ?',
    'verify_tls = ?',
    'is_active = ?',
    'updated_at = ?',
  ];
  const params: (string | number | Date)[] = [
    name,
    email,
    username,
    ewsUrl,
    input.verifyTls ? 1 : 0,
    input.isActive ? 1 : 0,
    now,
  ];

  if (password) {
    assignments.push('password_cipher = ?', 'password_hint = ?');
    params.push(encryptSecret(password), secretHint(password));
  }

  params.push(existing.id);
  await run(`UPDATE exchange_mailboxes SET ${assignments.join(', ')} WHERE id = ?`, params);

  return { ok: true, id: existing.id };
}

export async function deleteMailbox(
  id: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = await verifySession();
  if (!user.isAdmin) return { ok: false, error: 'Only an administrator can manage mailboxes.' };

  const result = await run('DELETE FROM exchange_mailboxes WHERE id = ?', [id]);
  return result.affectedRows > 0
    ? { ok: true }
    : { ok: false, error: 'That mailbox no longer exists.' };
}

/** The decrypted credentials for one mailbox, or a reason they cannot be read. */
export async function mailboxCredentials(
  id: string
): Promise<{ ok: true; credentials: EwsCredentials } | { ok: false; error: string }> {
  const row = await queryOne<{
    ews_url: string;
    username: string;
    password_cipher: string;
    verify_tls: number;
  }>(
    'SELECT ews_url, username, password_cipher, verify_tls FROM exchange_mailboxes WHERE id = ? LIMIT 1',
    [id]
  );

  if (!row) return { ok: false, error: 'That mailbox no longer exists.' };

  try {
    return {
      ok: true,
      credentials: {
        ewsUrl: row.ews_url,
        username: row.username,
        password: decryptSecret(row.password_cipher),
        verifyTls: Boolean(row.verify_tls),
      },
    };
  } catch {
    return { ok: false, error: 'The stored password could not be decrypted. Enter it again.' };
  }
}

/** Remembers the last check, so the list can show it without re-running it. */
export async function recordMailboxCheck(input: {
  id: string;
  status: 'ok' | 'error';
  message: string;
}): Promise<void> {
  await run(
    `UPDATE exchange_mailboxes
        SET last_checked_at = ?, last_check_status = ?, last_check_message = ?
      WHERE id = ?`,
    [new Date(), input.status, input.message.slice(0, 500), input.id]
  );
}

