/**
 * The IMAP half of the mail client: one place that opens a connection, and one place that
 * explains why opening it failed.
 *
 * Free of `server-only` and of every `@/` import on purpose, so the Next.js app and the
 * plain-Node worker that keeps mailboxes in sync load the same module — the same reason
 * `lib/crypto/secret-box-core.ts` exists next to `lib/crypto/secret-box.ts`.
 *
 * Nothing here knows about the database. It takes settings, returns folders, and turns an
 * exception into a sentence a person can act on.
 */
import { ImapFlow, type ListResponse } from 'imapflow';

/** How long to wait for a socket and for the server's greeting. */
const CONNECT_TIMEOUT_MS = 15_000;

/**
 * How long any single command may take. Generous because a first sync of a full Inbox
 * legitimately downloads thousands of envelopes; the connect timeouts above are what
 * catch a wrong host or a blocked port.
 */
const SOCKET_TIMEOUT_MS = 120_000;

/** Everything needed to open one mailbox. The password is decrypted by the caller. */
export type ImapConnectionSettings = {
  host: string;
  port: number;
  /** true for implicit TLS (993). false lets the server offer STARTTLS instead. */
  secure: boolean;
  /** `rcm\jane` and `jane@recman.com` both work against Exchange; store what the user types. */
  username: string;
  password: string;
  /** false accepts a self-signed certificate for this mailbox only. */
  verifyTls: boolean;
};

/**
 * A folder as the mirror stores it.
 *
 * The two UID values are strings, not `bigint`: a Server Component may not pass a bigint
 * to the client, and UIDVALIDITY is compared for equality rather than arithmetic.
 */
export type MailFolder = {
  path: string;
  name: string;
  delimiter: string | null;
  specialUse: string | null;
  messageCount: number | null;
  unreadCount: number | null;
  uidValidity: string | null;
  uidNext: string | null;
  /**
   * False for a folder the server refuses to open (`\Noselect`) — a hierarchy node such as
   * `[Gmail]` rather than somewhere messages live. The mirror lists nothing it cannot `SELECT`.
   */
  selectable: boolean;
};

/** The `special_use` vocabulary in `mail_folders`, in the order a sidebar shows them. */
const SPECIAL_USE_FLAGS: Record<string, string> = {
  '\\inbox': 'inbox',
  '\\sent': 'sent',
  '\\drafts': 'drafts',
  '\\archive': 'archive',
  '\\junk': 'junk',
  '\\trash': 'trash',
  '\\flagged': 'flagged',
  '\\all': 'all',
};

/**
 * What Exchange calls the Sent Items folder if it reports no `\Sent` flag.
 *
 * Lower-case, because servers are inconsistent about capitalisation. The last resort is
 * the value stored on the mailbox row, so a translated folder name costs nothing: the
 * administrator types it once.
 */
const SENT_FOLDER_NAMES = [
  'sent items',
  'sent',
  'sent mail',
  'sent messages',
  'sent elements',
  'verzonden items',
  'gesendete objekte',
];

/**
 * Timing overrides for the one caller that idles: `scripts/mail-listen.mjs`.
 *
 * Both values are deliberately not options on the settings screen, because neither is a fact
 * about the mailbox — they are facts about what the connection is being used for.
 */
export type ImapClientOverrides = {
  /** How long a quiet socket may stay quiet. The default is right for run-a-command callers. */
  socketTimeout?: number;
  /**
   * How often the client breaks and re-arms IDLE, in milliseconds. Unset means never, and a
   * server is then free to close a session that has idled for around half an hour (RFC 9051,
   * and Exchange does exactly that).
   */
  maxIdleTime?: number;
};

/** Builds the client. Nothing is sent until `connect()` is called. */
export function createImapClient(
  settings: ImapConnectionSettings,
  overrides: ImapClientOverrides = {}
): ImapFlow {
  return new ImapFlow({
    host: settings.host,
    port: settings.port,
    secure: settings.secure,
    // Sent for SNI, and required when `host` is an IP address whose certificate names a
    // hostname instead.
    servername: settings.host,
    auth: { user: settings.username, pass: settings.password },
    tls: { rejectUnauthorized: settings.verifyTls },
    logger: false,
    // The worker starts IDLE deliberately and for long stretches. A connection that idles
    // automatically between commands has to break that IDLE to run the next one, which
    // costs two round-trips on a mailbox that is polled synchronously.
    disableAutoIdle: true,
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: CONNECT_TIMEOUT_MS,
    socketTimeout: overrides.socketTimeout ?? SOCKET_TIMEOUT_MS,
    // Passed through as `undefined` for every caller that does not idle, which is imapflow's
    // own default ("never break IDLE").
    maxIdleTime: overrides.maxIdleTime,
  });
}

/**
 * Opens a connection, runs `work`, and closes it whatever happens.
 *
 * `logout()` sends the IMAP LOGOUT command, which is what lets Exchange release the
 * session; `close()` is the fallback when the connection never came up and there is no
 * session to end politely.
 */
export async function withImapClient<T>(
  settings: ImapConnectionSettings,
  work: (client: ImapFlow) => Promise<T>
): Promise<T> {
  const client = createImapClient(settings);
  try {
    await client.connect();
    return await work(client);
  } finally {
    await closeImapClient(client);
  }
}

/**
 * Ends the session: LOGOUT when there is one to end, `close()` when the connection never
 * came up.
 *
 * Exported because `probeMailbox` keeps its own client in scope after a failure — it has to
 * ask that client which mechanisms the server advertised, which is the fact that turns
 * "wrong password" into "the server never offered the mechanism you used".
 */
export async function closeImapClient(client: ImapFlow): Promise<void> {
  try {
    await client.logout();
  } catch {
    try {
      client.close();
    } catch {
      // Already gone.
    }
  }
}

/** The folder's role, from its SPECIAL-USE flag or its name. */
export function specialUseOf(folder: { path: string; specialUse?: string | null }): string | null {
  const reported = folder.specialUse?.toLowerCase();
  if (reported && SPECIAL_USE_FLAGS[reported]) return SPECIAL_USE_FLAGS[reported];

  // INBOX exists in every mailbox by definition and is reported without a SPECIAL-USE flag
  // by IMAP4rev1 servers, so it is recognised by name.
  if (folder.path.toUpperCase() === 'INBOX') return 'inbox';

  return null;
}

/**
 * The folder a submitted message is APPENDed to.
 *
 * Prefers the server's own `\Sent` flag, falls back to the well-known names. `null` means
 * "this mailbox has no Sent folder we can recognise", which the settings screen has to say
 * out loud: sending still works, but the copy will not appear in Outlook.
 */
export function pickSentFolder(folders: MailFolder[]): string | null {
  const flagged = folders.find((folder) => folder.specialUse === 'sent');
  if (flagged) return flagged.path;

  const named = folders.find((folder) =>
    SENT_FOLDER_NAMES.includes(folder.name.trim().toLowerCase())
  );
  return named ? named.path : null;
}

function toCountString(value: bigint | number | undefined): string | null {
  return value === undefined ? null : value.toString();
}

function toMailFolder(folder: ListResponse): MailFolder {
  return {
    path: folder.path,
    name: folder.name,
    delimiter: folder.delimiter ?? null,
    specialUse: specialUseOf(folder),
    messageCount: folder.status?.messages ?? null,
    unreadCount: folder.status?.unseen ?? null,
    uidValidity: toCountString(folder.status?.uidValidity),
    uidNext: toCountString(folder.status?.uidNext),
    // IMAP flags arrive lower-cased by some servers and capitalised by others, so the check is
    // case-insensitive rather than a `Set.has`.
    selectable: ![...(folder.flags ?? [])].some(
      (flag) => String(flag).toLowerCase() === '\\noselect'
    ),
  };
}

/**
 * Every folder, with the counts and UIDVALIDITY the mirror needs.
 *
 * Two round-trips, not one: imapflow first sends `LIST "" ""` to learn the hierarchy
 * delimiter and root name, then `LIST "" "*"`, then one STATUS per folder (STATUS does not
 * disturb the selected mailbox, so nothing is re-selected). A server that answers the
 * `LIST "" ""` probe with a real folder makes imapflow treat that folder's path as a prefix
 * for everything after it — so if folders ever come back mysteriously prefixed, that probe
 * is where to look.
 */
export async function listFolders(client: ImapFlow): Promise<MailFolder[]> {
  const listed = await client.list({
    statusQuery: { messages: true, unseen: true, uidValidity: true, uidNext: true },
  });

  return listed.map(toMailFolder);
}

/** Why a connection or a command failed, in the terms the settings screen uses. */
export type ImapFailureKind = 'auth' | 'tls' | 'network' | 'protocol';

export type ImapFailure = { kind: ImapFailureKind; error: string };

export type ImapFailureContext = {
  host?: string;
  port?: number;
  /** How the socket was opened, which decides what a missing greeting means. */
  secure?: boolean;
  /** What the server advertised, when it got far enough to advertise anything. */
  capabilities?: string[];
};

/** What a probe found, or why it found nothing. */
export type MailboxProbe =
  | { ok: true; folders: MailFolder[]; sentFolder: string | null; capabilities: string[] }
  | ({ ok: false } & ImapFailure);

/**
 * Opens the mailbox, lists its folders and names the Sent folder: the whole of "does this
 * credential work, and can we file a copy of what we send" in one call.
 *
 * The password never appears in the result, including on failure — that message is written
 * to `exchange_mailboxes.last_check_message` and read back on the settings screen.
 */
export async function probeMailbox(settings: ImapConnectionSettings): Promise<MailboxProbe> {
  const client = createImapClient(settings);

  try {
    await client.connect();

    const folders = await listFolders(client);
    return {
      ok: true,
      folders,
      sentFolder: pickSentFolder(folders),
      capabilities: [...client.capabilities.keys()],
    };
  } catch (error) {
    // Read after the failure, not before: the CAPABILITY exchange happens between the
    // greeting and LOGIN, so by the time sign-in is refused the list is known.
    return {
      ok: false,
      ...describeImapFailure(error, {
        host: settings.host,
        port: settings.port,
        secure: settings.secure,
        capabilities: [...client.capabilities.keys()],
      }),
    };
  } finally {
    await closeImapClient(client);
  }
}

type ImapError = {
  code?: string;
  message?: string;
  response?: string;
  responseText?: string;
  serverResponseCode?: string;
  authenticationFailed?: boolean;
};

const TLS_CODES = new Set([
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

/** Ports that expect TLS from the first byte: a plaintext client can only stall on these. */
const TLS_FIRST_PORTS = new Set([465, 993]);

/** Codes that mean "the socket never became usable", with the usual cause spelled out. */
const NETWORK_EXPLANATIONS: Record<string, string> = {
  ENOTFOUND: 'that server name does not resolve, so check its spelling',
  EAI_AGAIN: 'the name lookup timed out, which usually means DNS is unreachable from this server',
  ECONNREFUSED: 'nothing is listening on that address and port',
  ETIMEDOUT: 'the connection timed out before the server answered',
  EHOSTUNREACH: 'the route to that host is blocked',
  ENETUNREACH: 'the network this server is on cannot reach that address',
  ECONNRESET: 'the connection was dropped before the server greeted us',
};

/**
 * The IMAP counterpart of `describeUnauthorized` in `lib/email/exchange-ews.ts`: it names
 * the cause instead of blaming the password.
 *
 * That distinction earned its keep on this very server — EWS answered 401 with
 * `www-authenticate: Negotiate, NTLM` because Basic auth was disabled, and no password
 * would ever have worked. The IMAP equivalent is a refusal that advertises no `AUTH=`
 * mechanism, so this message names the mechanisms the server did offer.
 */
export function describeImapFailure(
  error: unknown,
  context: ImapFailureContext = {}
): ImapFailure {
  const err = (error ?? {}) as ImapError;
  const code = (err.code ?? '').toUpperCase();
  const message = err.message ?? '';
  const serverText = (err.response ?? err.responseText ?? '').trim();
  const endpoint = context.host
    ? `${context.host}${context.port ? `:${context.port}` : ''}`
    : 'the mail server';

  if (
    err.authenticationFailed === true ||
    /authentication failed|login failed|logon failure|invalid credentials/i.test(
      `${message} ${serverText}`
    )
  ) {
    return {
      kind: 'auth',
      error: authFailureMessage(serverText || message, context.capabilities ?? []),
    };
  }

  // Speaking TLS to a plaintext port surfaces as EPROTO, and deserves its own sentence: it
  // is a wrong-port answer rather than a certificate answer. Port 465 on this server is
  // exactly that case.
  if (code === 'EPROTO' || code === 'ERR_SSL_WRONG_VERSION_NUMBER') {
    return {
      kind: 'tls',
      error:
        `${endpoint} did not answer with TLS - the connection was made in the clear. ` +
        'IMAP with implicit TLS is port 993. For SMTP, this Exchange starts plain and upgrades ' +
        'on 2525; 465 and 587 answer in plaintext here, so neither can be an implicit-TLS port.',
    };
  }

  if (
    TLS_CODES.has(code) ||
    code.startsWith('ERR_TLS') ||
    /certificate|self[- ]signed/i.test(message)
  ) {
    return {
      kind: 'tls',
      error:
        `The secure connection to ${endpoint} could not be trusted${code ? ` (${code})` : ''}. ` +
        'The certificate has probably lapsed, or it names a different host than the one in ' +
        'the host field. Clearing "verify certificate" for this mailbox accepts it anyway, ' +
        'at the cost of losing protection against a spoofed server.',
    };
  }

  if (NETWORK_EXPLANATIONS[code]) {
    return { kind: 'network', error: `Could not reach ${endpoint}: ${NETWORK_EXPLANATIONS[code]}.` };
  }

  // A greeting timeout means one thing on a port that expects TLS from the first byte and
  // another on a port that is meant to start in the clear, so it is answered by port and by
  // how the socket was opened rather than by the wording of the failure.
  if (code === 'GREETING_TIMEOUT' || /greeting.*required time/i.test(message)) {
    if (context.secure === false && TLS_FIRST_PORTS.has(context.port ?? 0)) {
      return {
        kind: 'tls',
        error:
          `${endpoint} accepted the connection but never said anything: the socket was opened ` +
          'without TLS, and a server that expects TLS from the first byte stays silent until a ' +
          `handshake arrives, so both ends waited ${CONNECT_TIMEOUT_MS / 1000} seconds. Tick TLS ` +
          'from the first byte for this mailbox, or use port 143 if the server really starts ' +
          'plain and upgrades itself.',
      };
    }

    return {
      kind: 'network',
      error:
        `${endpoint} was reached but sent no greeting within ${CONNECT_TIMEOUT_MS / 1000} ` +
        'seconds. ' +
        (context.secure
          ? 'The handshake completed, so the fault is past TLS: the IMAP service is not running behind that address, or a firewall or load balancer is holding the session open without passing anything through.'
          : 'The socket was opened in the clear, so the server itself is silent, or something in front of it is. A firewall on that port is the usual reason.'),
    };
  }

  // imapflow words its greeting timer as "in required time" and never says "timeout", so the
  // code is the reliable signal and the sentence is only a second one.
  if (
    code.endsWith('TIMEOUT') ||
    code === 'ETIMEDOUT' ||
    /timeout|timed out|required time/i.test(message)
  ) {
    return {
      kind: 'network',
      error:
        `No answer from ${endpoint} within ${CONNECT_TIMEOUT_MS / 1000} seconds. ` +
        'A firewall blocking that port is the usual reason.',
    };
  }

  if (/no supported authentication|unsupported authentication/i.test(message)) {
    return { kind: 'auth', error: authFailureMessage(message, context.capabilities ?? []) };
  }

  // The trailing full stop is added here, not inherited: imapflow's own sentences often end
  // in one already, and "Maybe should use TLS?." is the seam that makes a message look
  // machine-written.
  const detail = (serverText || message || String(error)).trim().replace(/[.?!\s]+$/, '');
  const portIsImap = context.port === 993 || context.port === 143;

  return {
    kind: 'protocol',
    error:
      `${endpoint} answered, but not with anything this client understands: ` +
      `${detail || 'no detail was given'}. ` +
      (portIsImap
        ? `${context.port} is the port IMAP uses, so whatever answered is not speaking IMAP - a web proxy or a TLS terminator in front of the server does this.`
        : 'A wrong port does this - 25, 465, 587 and 2525 are SMTP ports, and IMAP is 993.'),
  };
}

/** Names the mechanisms the server offered, so "wrong password" is not assumed. */
function authFailureMessage(serverText: string, capabilities: string[]): string {
  const offered = capabilities.filter((name) => name.toUpperCase().startsWith('AUTH='));
  const mechanism = offered.length
    ? `The server offers ${offered.join(', ')}.`
    : capabilities.length
      ? 'The server advertises no AUTH= mechanism at all, only the plain LOGIN command.'
      : 'What mechanisms the server offers could not be read before it refused.';
  const said = serverText ? ` The server said: ${serverText}` : '';

  return (
    `The server refused the sign-in. ${mechanism} That is an answer about the username, the ` +
    `password or what this mailbox may do - not a mismatch in the protocol.${said}`
  );
}
