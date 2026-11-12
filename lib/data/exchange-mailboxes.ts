/**
 * Mailboxes: the credentials this CRM reads mail with, and will send mail with.
 *
 * Reading is IMAP, sending will be SMTP, and both halves keep their settings in one row per
 * mailbox. Passwords are written encrypted and never leave the database except through
 * `mailboxCredentials`, which returns settings for exactly one protocol.
 *
 * EWS survives here for a single state: mailboxes saved before the switch are `protocol =
 * 'ews'` and are still checked over SOAP until an administrator opens one and saves it. A
 * save always writes `protocol = 'imap'`, so that state cannot be entered again.
 *
 * The signature is the one thing on this row that is mail rather than plumbing: it is what the
 * mailbox's messages say about the sender (`signature_html`), it is written by hand, and it is
 * read where a message is composed rather than where a message is fetched.
 */
import 'server-only';

import { v4 as uuidv4 } from 'uuid';

import { verifySession } from '@/lib/auth/dal';
import { decryptSecret, encryptSecret, secretBoxReady, secretHint } from '@/lib/crypto/secret-box';
import { queryOne, queryRows, run } from '@/lib/db';
import type { EwsCredentials } from '@/lib/email/exchange-ews';
import { DEFAULT_IMAP_PORT, DEFAULT_SMTP_PORT } from '@/lib/exchange/mail-ports';
import type { ImapConnectionSettings } from '@/lib/exchange/imap-client';
import type { SmtpConnectionSettings } from '@/lib/exchange/smtp-client';

export type MailboxProtocol = 'imap' | 'ews';

export type MailboxRow = {
  id: string;
  name: string;
  email: string;
  username: string;
  passwordHint: string | null;
  protocol: MailboxProtocol;
  /** Null only for a mailbox saved over EWS and not yet switched to IMAP. */
  imapHost: string | null;
  imapPort: number;
  /** true is implicit TLS on 993; false lets the server offer STARTTLS instead. */
  imapSecure: boolean;
  smtpHost: string | null;
  smtpPort: number;
  /** false is STARTTLS, which this Exchange answers on 2525; 587 refuses the upgrade. */
  smtpSecure: boolean;
  /** Where a sent copy is filed. Learned by the check, so the sync never has to guess. */
  sentFolder: string | null;
  /** Read only while `protocol` is 'ews'. Empty for an IMAP mailbox. */
  ewsUrl: string;
  verifyTls: boolean;
  /**
   * The signature mail composed from this mailbox carries, as HTML — `null` when it has none.
   *
   * Read by the compose window and by the send action's "did you write anything?" check, and by
   * nothing else: the settings screen is the only place that writes it (`saveMailboxSignature`).
   */
  signatureHtml: string | null;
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
  protocol: string;
  imap_host: string | null;
  imap_port: number;
  imap_secure: number;
  smtp_host: string | null;
  smtp_port: number;
  smtp_secure: number;
  sent_folder: string | null;
  ews_url: string;
  verify_tls: number;
  signature_html: string | null;
  is_active: number;
  last_checked_at: Date | null;
  last_check_status: string | null;
  last_check_message: string | null;
};

const MAILBOX_SELECT = `SELECT id, name, email, username, password_hint, protocol,
       imap_host, imap_port, imap_secure, smtp_host, smtp_port, smtp_secure, sent_folder,
       ews_url, verify_tls, signature_html, is_active, last_checked_at, last_check_status,
       last_check_message
  FROM exchange_mailboxes`;

function toMailbox(row: RawMailbox): MailboxRow {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    username: row.username,
    passwordHint: row.password_hint,
    protocol: row.protocol === 'ews' ? 'ews' : 'imap',
    imapHost: row.imap_host,
    imapPort: Number(row.imap_port) || DEFAULT_IMAP_PORT,
    imapSecure: Boolean(row.imap_secure),
    smtpHost: row.smtp_host,
    smtpPort: Number(row.smtp_port) || DEFAULT_SMTP_PORT,
    smtpSecure: Boolean(row.smtp_secure),
    sentFolder: row.sent_folder,
    ewsUrl: row.ews_url,
    verifyTls: Boolean(row.verify_tls),
    signatureHtml: row.signature_html,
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
  /** Bare host name or IP: the form says so and `readHost` enforces it. */
  imapHost: string;
  imapPort: string;
  imapSecure: boolean;
  /** Blank means "the same server as IMAP", which is what one Exchange box is. */
  smtpHost: string;
  smtpPort: string;
  smtpSecure: boolean;
  verifyTls: boolean;
  isActive: boolean;
};

export type MailboxWriteResult = { ok: true; id: string } | { ok: false; error: string };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * A host name — `mail.recman.com`, `10.0.0.4` — and nothing else.
 *
 * The field this replaces asked for a full URL, so the mistake to expect now is a URL pasted
 * into a host box. That surfaces as a DNS failure a long way from its cause, so it is caught
 * at save time and answered with the host the administrator meant.
 */
const HOST_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i;

/** The bare host, or a sentence saying what to type instead. */
function readHost(
  raw: string,
  label: string
): { ok: true; host: string } | { ok: false; error: string } {
  const host = raw.trim().replace(/\/+$/, '');
  if (!host) return { ok: false, error: `The ${label} server name is required, e.g. mail.recman.com.` };

  if (/^[a-z]+:\/\//i.test(host) || host.includes('/')) {
    // The host is inside whatever was pasted — say it back rather than making them retype it.
    let hostname = '';
    try {
      hostname = new URL(/^[a-z]+:\/\//i.test(host) ? host : `https://${host}`).hostname;
    } catch {
      hostname = '';
    }
    return {
      ok: false,
      error: `That is an address, not a server name. Enter just the host${
        hostname ? ` — ${hostname}.` : ', e.g. mail.recman.com.'
      }`,
    };
  }

  if (host.length > 190) return { ok: false, error: `That ${label} server name is too long.` };
  if (!HOST_PATTERN.test(host)) {
    return {
      ok: false,
      error: `That ${label} server name does not look like one. Enter it without spaces, e.g. mail.recman.com.`,
    };
  }

  return { ok: true, host: host.toLowerCase() };
}

/** A port a socket can use, with the usual one filling in for a blank field. */
function readPort(
  raw: string,
  label: string,
  fallback: number
): { ok: true; port: number } | { ok: false; error: string } {
  const text = raw.trim();
  if (!text) return { ok: true, port: fallback };

  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: `${label} must be a whole number between 1 and 65535.` };
  }

  return { ok: true, port };
}

/** The ports each protocol owns, so a value typed in the wrong box is named rather than saved. */
const IMAP_PORTS = new Set([143, 993]);
const SMTP_PORTS = new Set([25, 465, 587]);

/**
 * The port and TLS combinations that cannot both be true, or null when the pair makes sense.
 *
 * Two kinds of nonsense are refused here. The first is a port typed into the wrong field: 143
 * and 993 carry IMAP, 25, 465 and 587 carry SMTP, and a mailbox saved with one of them in the
 * other field is a mailbox whose check or whose sending can never succeed. The second is a TLS
 * switch that contradicts the port: 993 expects TLS from the first byte and 143 starts plain and
 * upgrades, so saved the other way round the check opens a socket nobody speaks on - the server
 * waits for a handshake, the client waits for a greeting, and fifteen seconds later the failure
 * is blamed on the port, which was right all along. Refusing the pair turns that into one
 * sentence beside the field that caused it.
 *
 * 465 with TLS from the first byte is accepted, because that is correct everywhere else; only
 * 465 in plaintext is refused, since this server answers 465 in plaintext rather than with
 * implicit TLS. From the CRM server's own address 587 cannot be used either: that port is
 * answered there by CUROCRM.recman.local, which refuses STARTTLS. So the combination that
 * works for this deployment is `DEFAULT_SMTP_PORT` (2525) with the switch off - see
 * `lib/exchange/mail-ports.ts`, which the form reads its defaults from.
 */
function readEndpointContract(input: {
  imapPort: number;
  imapSecure: boolean;
  smtpPort: number;
  smtpSecure: boolean;
}): string | null {
  // A port in the other protocol's field is caught first, because it makes the TLS switch
  // beside it meaningless: there is no combination of the two that would work.
  if (IMAP_PORTS.has(input.smtpPort)) {
    return (
      `Port ${input.smtpPort} carries IMAP, not SMTP, so outgoing mail cannot be sent through ` +
      `it. Use ${DEFAULT_SMTP_PORT}, which starts plain and upgrades with STARTTLS.`
    );
  }

  if (SMTP_PORTS.has(input.imapPort)) {
    return (
      `Port ${input.imapPort} carries SMTP, not IMAP, so incoming mail cannot be read on it. ` +
      'Use 993 for a server that speaks TLS from the first byte, or 143 for one that starts ' +
      'plain and upgrades itself.'
    );
  }

  if (input.imapPort === 993 && !input.imapSecure) {
    return (
      'Port 993 is IMAP over TLS from the first byte, but TLS from the first byte is unticked - ' +
      'the server would wait for a handshake this client never sends. Tick it, or use port 143 ' +
      'for a server that starts plain and upgrades itself.'
    );
  }

  if (input.imapPort === 143 && input.imapSecure) {
    return (
      'Port 143 starts in the clear and upgrades with STARTTLS, so it cannot be used with TLS ' +
      'from the first byte ticked. Untick it, or use port 993 for a server that speaks TLS from ' +
      'the first byte.'
    );
  }

  if (input.smtpPort === 465 && !input.smtpSecure) {
    return (
      'Port 465 answers in plaintext on this server rather than with implicit TLS, so it cannot ' +
      `be used. Use ${DEFAULT_SMTP_PORT}, which starts plain and upgrades with STARTTLS.`
    );
  }

  return null;
}

/**
 * Creates or updates a mailbox.
 *
 * An empty password means "keep the stored one", the same rule the Brevo screen follows,
 * so renaming a mailbox or correcting its server name never forces the password to be typed
 * again. Saving always writes `protocol = 'imap'`, which is what turns a legacy EWS row into
 * an IMAP one.
 */
export async function saveMailbox(input: MailboxInput): Promise<MailboxWriteResult> {
  const user = await verifySession();
  if (!user.isAdmin) return { ok: false, error: 'Only an administrator can manage mailboxes.' };

  const name = String(input.name ?? '').trim();
  const email = String(input.email ?? '').trim().toLowerCase();
  const username = String(input.username ?? '').trim();
  const password = String(input.password ?? '').trim();

  if (!name) return { ok: false, error: 'A mailbox name is required.' };
  if (name.length > 150) return { ok: false, error: 'Mailbox names are limited to 150 characters.' };
  if (!EMAIL_PATTERN.test(email)) {
    return { ok: false, error: 'A valid mailbox email address is required.' };
  }
  if (!username) return { ok: false, error: 'A username is required (DOMAIN\\user or user@domain).' };

  const imapHost = readHost(String(input.imapHost ?? ''), 'IMAP');
  if (!imapHost.ok) return imapHost;

  const imapPort = readPort(String(input.imapPort ?? ''), 'The IMAP port', DEFAULT_IMAP_PORT);
  if (!imapPort.ok) return imapPort;

  // One Exchange box serves both halves, so a blank SMTP host means "the same server" rather
  // than an error: the person configuring the mailbox should not have to type it twice.
  const smtpHost = readHost(String(input.smtpHost ?? '').trim() || imapHost.host, 'SMTP');
  if (!smtpHost.ok) return smtpHost;

  const smtpPort = readPort(String(input.smtpPort ?? ''), 'The SMTP port', DEFAULT_SMTP_PORT);
  if (!smtpPort.ok) return smtpPort;

  // The port and the TLS switch are one setting in two fields, and a port can belong to the
  // other protocol entirely, so the combinations that cannot work are refused here rather than
  // discovered fifteen seconds into a check or at the first send.
  const endpointConflict = readEndpointContract({
    imapPort: imapPort.port,
    imapSecure: input.imapSecure,
    smtpPort: smtpPort.port,
    smtpSecure: input.smtpSecure,
  });
  if (endpointConflict) return { ok: false, error: endpointConflict };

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
         (id, name, email, username, protocol, imap_host, imap_port, imap_secure,
          smtp_host, smtp_port, smtp_secure, password_cipher, password_hint, ews_url,
          auth_type, verify_tls, is_active, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'imap', ?, ?, ?, ?, ?, ?, ?, ?, '', 'basic', ?, ?, ?, ?, ?)`,
      [
        id,
        name,
        email,
        username,
        imapHost.host,
        imapPort.port,
        input.imapSecure ? 1 : 0,
        smtpHost.host,
        smtpPort.port,
        input.smtpSecure ? 1 : 0,
        encryptSecret(password),
        secretHint(password),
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
    "protocol = 'imap'",
    'imap_host = ?',
    'imap_port = ?',
    'imap_secure = ?',
    'smtp_host = ?',
    'smtp_port = ?',
    'smtp_secure = ?',
    // The EWS endpoint is written empty on save: this row is IMAP now, and leaving a stale
    // service URL behind would suggest the old path still works.
    "ews_url = ''",
    'verify_tls = ?',
    'is_active = ?',
    'updated_at = ?',
  ];
  const params: (string | number | Date)[] = [
    name,
    email,
    username,
    imapHost.host,
    imapPort.port,
    input.imapSecure ? 1 : 0,
    smtpHost.host,
    smtpPort.port,
    input.smtpSecure ? 1 : 0,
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

/** What one signature may weigh, in characters of HTML. */
export const MAILBOX_SIGNATURE_MAX = 200_000;

export type SignatureWriteResult = { ok: true; saved: boolean } | { ok: false; error: string };

/**
 * Writes — or clears — the signature the mail from one mailbox carries.
 *
 * Its own write rather than a field on `saveMailbox`, for the same reason sending has its own
 * reader: saving a host name and writing a page of HTML with pictures in it are different acts,
 * and the second must not be able to fail because the first was incomplete. A form that carried
 * both would also post a 100 KB signature back every time somebody corrected a port number.
 *
 * An emptied field clears it, stored as `NULL` rather than `''`, so "this mailbox has a
 * signature" is one test everywhere it is asked.
 *
 * The cap is 200 KB because the body it is pasted into is capped at 1 MB by the send action
 * (`BODY_MAX` in `lib/mail-actions`), and a signature carrying four `data:` pictures is about
 * 100 KB. Much more than that is a photograph of a leaflet rather than a sign-off, and it would
 * be paid for on every message sent.
 *
 * `affectedRows` is deliberately not checked: MySQL reports the rows an `UPDATE` *changed*, so
 * saving an unchanged signature would come back as zero and be reported as a missing mailbox.
 */
export async function saveMailboxSignature(input: {
  id: string;
  html: string;
}): Promise<SignatureWriteResult> {
  const user = await verifySession();
  if (!user.isAdmin) return { ok: false, error: 'Only an administrator can change a signature.' };

  const id = String(input.id ?? '').trim();
  if (!id) return { ok: false, error: 'No mailbox was named, so there is no signature to save.' };

  const html = String(input.html ?? '').trim();
  if (html.length > MAILBOX_SIGNATURE_MAX) {
    return {
      ok: false,
      error:
        `That signature is ${Math.round(html.length / 1024)} KB, and one may be ` +
        `${MAILBOX_SIGNATURE_MAX / 1024} KB. Its pictures are almost always what makes it grow: ` +
        'use a smaller copy of them, or point them at a picture that is already on the web site.',
    };
  }

  await run('UPDATE exchange_mailboxes SET signature_html = ?, updated_at = ? WHERE id = ?', [
    html || null,
    new Date(),
    id,
  ]);

  return { ok: true, saved: html.length > 0 };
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

/**
 * The decrypted connection settings for one mailbox, or a reason they cannot be read.
 *
 * A discriminated union rather than one shape with nullable fields: a caller holding
 * `protocol === 'imap'` cannot hand `ImapConnectionSettings` to the SOAP client, and the
 * reverse — which is the mistake that would post a password to the wrong protocol.
 */
export type MailboxCredentialResult =
  | { ok: true; protocol: 'imap'; settings: ImapConnectionSettings }
  | { ok: true; protocol: 'ews'; credentials: EwsCredentials }
  | { ok: false; error: string };

export async function mailboxCredentials(id: string): Promise<MailboxCredentialResult> {
  const row = await queryOne<{
    protocol: string;
    imap_host: string | null;
    imap_port: number;
    imap_secure: number;
    username: string;
    password_cipher: string;
    ews_url: string;
    verify_tls: number;
  }>(
    `SELECT protocol, imap_host, imap_port, imap_secure, username, password_cipher, ews_url,
            verify_tls
       FROM exchange_mailboxes WHERE id = ? LIMIT 1`,
    [id]
  );

  if (!row) return { ok: false, error: 'That mailbox no longer exists.' };

  let password: string;
  try {
    password = decryptSecret(row.password_cipher);
  } catch {
    return { ok: false, error: 'The stored password could not be decrypted. Enter it again.' };
  }

  if (row.protocol === 'ews') {
    return {
      ok: true,
      protocol: 'ews',
      credentials: {
        ewsUrl: row.ews_url,
        username: row.username,
        password,
        verifyTls: Boolean(row.verify_tls),
      },
    };
  }

  if (!row.imap_host) {
    return { ok: false, error: 'This mailbox has no IMAP server saved. Open it and add one.' };
  }

  return {
    ok: true,
    protocol: 'imap',
    settings: {
      host: row.imap_host,
      port: Number(row.imap_port) || DEFAULT_IMAP_PORT,
      secure: Boolean(row.imap_secure),
      username: row.username,
      password,
      verifyTls: Boolean(row.verify_tls),
    },
  };
}

/** Remembers the last check, so the list can show it without re-running it. */
export async function recordMailboxCheck(input: {
  id: string;
  status: 'ok' | 'error';
  message: string;
  /** The folder a sent copy would be filed to, when the check got far enough to find one. */
  sentFolder?: string | null;
}): Promise<void> {
  const assignments = ['last_checked_at = ?', 'last_check_status = ?', 'last_check_message = ?'];
  const params: (string | number | Date | null)[] = [
    new Date(),
    input.status,
    input.message.slice(0, 500),
  ];

  // Written only when the check actually looked: a transport failure must not erase the
  // folder a previous check discovered.
  if (input.sentFolder !== undefined) {
    assignments.push('sent_folder = ?');
    params.push(input.sentFolder);
  }

  params.push(input.id);
  await run(
    `UPDATE exchange_mailboxes SET ${assignments.join(', ')} WHERE id = ?`,
    params
  );
}


/**
 * The decrypted settings for *sending* from one mailbox, with the addresses to send as.
 *
 * A sibling of `mailboxCredentials` rather than an extra field on it, because the two answer
 * different questions: reading needs IMAP, sending needs SMTP, and a mailbox can legitimately
 * have one saved and not the other while an administrator is halfway through setting it up.
 * The password is the same secret; only the endpoint differs.
 *
 * `from` is the mailbox's own name and address — the address a message must come from to pass
 * the server's sender check, and the name a reader sees beside it.
 */
export type MailboxSmtpResult =
  | {
      ok: true;
      settings: SmtpConnectionSettings;
      from: { name: string; email: string };
      /** The folder a copy is filed to, as the last check learned it. Null until one is known. */
      sentFolder: string | null;
    }
  | { ok: false; error: string };

export async function mailboxSmtpSettings(id: string): Promise<MailboxSmtpResult> {
  const row = await queryOne<{
    name: string;
    email: string;
    username: string;
    password_cipher: string;
    smtp_host: string | null;
    smtp_port: number;
    smtp_secure: number;
    sent_folder: string | null;
    verify_tls: number;
  }>(
    `SELECT name, email, username, password_cipher, smtp_host, smtp_port, smtp_secure,
            sent_folder, verify_tls
       FROM exchange_mailboxes WHERE id = ? LIMIT 1`,
    [id]
  );

  if (!row) return { ok: false, error: 'That mailbox no longer exists.' };

  if (!row.smtp_host) {
    return {
      ok: false,
      error:
        'This mailbox has no outgoing (SMTP) server saved, so nothing can be sent from it. ' +
        'An administrator can add one where the mailbox is edited.',
    };
  }

  let password: string;
  try {
    password = decryptSecret(row.password_cipher);
  } catch {
    return { ok: false, error: 'The stored password could not be decrypted. Enter it again.' };
  }

  return {
    ok: true,
    settings: {
      host: row.smtp_host,
      port: Number(row.smtp_port) || DEFAULT_SMTP_PORT,
      secure: Boolean(row.smtp_secure),
      username: row.username,
      password,
      verifyTls: Boolean(row.verify_tls),
    },
    from: { name: row.name, email: row.email },
    sentFolder: row.sent_folder,
  };
}

