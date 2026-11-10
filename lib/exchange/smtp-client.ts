/**
 * The SMTP half of the mail client: one place that builds a transport, and one place that
 * explains why a message could not be sent.
 *
 * Free of `server-only` and of every `@/` import on purpose, so the Next.js app and a
 * plain-Node script load the same module — the same reason `lib/exchange/imap-client.ts`
 * exists next to this file.
 *
 * Nothing here builds a message. Two facts decide that split. The first is that a submitted
 * message is not filed anywhere: Exchange accepts it over SMTP and keeps no record of the
 * copy the sender would look for in Sent Items. The second is that the copy which *does*
 * appear there has to be the identical bytes, or a reader who opens both sees two different
 * messages. So `lib/mail-send.ts` composes once, hands the buffer here to deliver, and
 * APPENDs that same buffer over IMAP — and this module never touches a MIME tree.
 */
import nodemailer from 'nodemailer';

/** How long to wait for the socket and for the server's greeting. */
const CONNECT_TIMEOUT_MS = 15_000;

/**
 * How long one command may take. Generous, and for one reason: `DATA` is the whole message,
 * so a 25 MB attachment on a slow uplink is minutes rather than seconds. The connect timeouts
 * above are what catch a wrong host or a blocked port; this one only has to survive a send.
 */
const SOCKET_TIMEOUT_MS = 180_000;

/** Everything needed to submit one message. The password is decrypted by the caller. */
export type SmtpConnectionSettings = {
  host: string;
  port: number;
  /** true for implicit TLS (465). false lets the server offer STARTTLS, which 2525 does. */
  secure: boolean;
  /** The same account IMAP signs in with: `rcm\jane` or `jane@recman.com`. */
  username: string;
  password: string;
  /** false accepts a self-signed certificate for this mailbox only. */
  verifyTls: boolean;
};

/** Builds the transport. Nothing is sent until `sendMail()` is called. */
export function createSmtpTransport(settings: SmtpConnectionSettings) {
  return nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.secure,

    // Never hand a password to an unencrypted connection. On 587 this makes STARTTLS
    // mandatory, so a server that does not offer it fails here with a sentence about TLS
    // instead of quietly accepting `AUTH` in the clear — which is the whole reason to
    // prefer 587 over 25. One message per connection, so there is no pool to configure.
    requireTLS: !settings.secure,
    ignoreTLS: false,

    auth: { user: settings.username, pass: settings.password },

    // `servername` is sent for SNI, and is required when `host` is an IP address whose
    // certificate names a hostname instead — the same pair IMAP is given.
    tls: { rejectUnauthorized: settings.verifyTls, servername: settings.host },

    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: CONNECT_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
  });
}

export type SmtpFailureContext = {
  host?: string;
  port?: number;
  secure?: boolean;
};

export type SmtpFailure = { error: string };

type SmtpError = {
  code?: string;
  message?: string;
  /** The server's own sentence, e.g. `550 5.7.60 SMTP; Client does not have permissions`. */
  response?: string;
  responseCode?: number;
  command?: string;
  /** Recipients the server refused at `RCPT TO`. */
  rejected?: string[];
  rejectedErrors?: { recipient?: string; response?: string }[];
};

/** Codes that mean the TLS handshake itself was refused, not the sign-in. */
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

/** Codes that mean "the socket never became usable", with the usual cause spelled out. */
const NETWORK_EXPLANATIONS: Record<string, string> = {
  ENOTFOUND: 'that server name does not resolve, so check its spelling',
  EAI_AGAIN: 'the name lookup timed out, which usually means DNS is unreachable from this server',
  ECONNREFUSED: 'nothing is listening on that address and port',
  ETIMEDOUT: 'the connection timed out before the server answered',
  EHOSTUNREACH: 'the route to that host is blocked',
  ENETUNREACH: 'the network this server is on cannot reach that address',
  ESOCKET: 'the connection was closed before the message could be sent',
  ECONNECTION: 'no connection could be opened, or it was dropped while the message was being sent',
  EDNS: 'the server name could not be resolved',
};

/**
 * The SMTP counterpart of `describeImapFailure`: it names the cause instead of saying
 * "sending failed".
 *
 * The cases are worth separating because each one is fixed in a different place. A refused
 * recipient is a typo in the To field; a refused sender is a mailbox permission; a refused
 * sign-in is the account; a TLS refusal is the certificate. One "could not send" leaves a
 * person guessing which of them they are looking at.
 */
export function describeSmtpFailure(
  error: unknown,
  context: SmtpFailureContext = {}
): SmtpFailure {
  const err = (error ?? {}) as SmtpError;
  const code = (err.code ?? '').toUpperCase();
  const message = err.message ?? '';
  const serverText = (err.response ?? '').trim();
  const status = err.responseCode ?? 0;
  const endpoint = context.host
    ? `${context.host}${context.port ? `:${context.port}` : ''}`
    : 'the mail server';
  const said = serverText ? ` The server said: ${serverText}` : '';

  // 535 is bad credentials, 534 is "a stronger mechanism is required", 530 is "authenticate
  // first". All three arrive as EAUTH, and all three are answered in the account settings.
  if (code === 'EAUTH' || status === 535 || status === 534 || status === 530) {
    return {
      error:
        `The server refused the sign-in for sending.${said} ` +
        'Exchange refuses SMTP sign-in when "Authenticated SMTP" is off for the mailbox, even ' +
        'while IMAP lets the same account read the mail, so that setting is the first thing to ' +
        'check. The username and password are the ones the mailbox was saved with, so a ' +
        'password changed in Outlook has to be saved here again.',
    };
  }

  // A refused envelope: the server accepted the login and then said no to an address. The
  // rejected list is what makes this actionable, so it is named rather than summarised.
  if (code === 'EENVELOPE' || [501, 550, 551, 553, 554].includes(status)) {
    const refused = [
      ...(err.rejected ?? []),
      ...(err.rejectedErrors ?? []).map((entry) => entry.recipient ?? ''),
    ]
      .map((address) => address.trim())
      .filter(Boolean);

    return {
      error: refused.length
        ? `The server accepted the sign-in and then refused ${refused.join(', ')}.${said} A ` +
          'recipient on another domain is the usual reason: this account may only send from ' +
          'its own address.'
        : `The server accepted the sign-in and then refused the message.${said} ` +
          'That is an answer about the sender or a recipient address, not about the connection.',
    };
  }

  // 552 is "over quota" or "message too large", depending on what the server says next.
  if (status === 552 || code === 'EMESSAGE') {
    return {
      error:
        `The server refused the message itself.${said} ` +
        'A message larger than the server allows, or a mailbox over its quota, is the usual ' +
        'reason: this server accepts 36 MB in total, and this app refuses to build anything ' +
        'over 25 MB.',
    };
  }

  if (TLS_CODES.has(code)) {
    return {
      error:
        `The certificate ${endpoint} presented was not accepted (${code}). ` +
        'If this mailbox uses a self-signed certificate, untick "verify the certificate" in ' +
        'its settings; otherwise the certificate has expired or belongs to another host.',
    };
  }

  // The refusal that reads like a protocol problem but is not: a server that will not speak
  // TLS cannot be trusted with a password, so `requireTLS` turns "STARTTLS not offered" into
  // this message instead of into a plaintext AUTH.
  if (/starttls/i.test(`${message} ${serverText}`)) {
    return {
      error:
        `${endpoint} does not offer STARTTLS, and a password will not be sent over an ` +
        'unencrypted connection. This Exchange upgrades on port 2525; from the CRM server 587 ' +
        'is answered by a mail server that refuses the upgrade, and 465 is the port that would ' +
        'speak TLS from the first byte.',
    };
  }

  if (NETWORK_EXPLANATIONS[code]) {
    return {
      error:
        `Cannot reach ${endpoint}: ${NETWORK_EXPLANATIONS[code]}. ` +
        (context.secure === false
          ? 'This Exchange starts plain and upgrades with STARTTLS on 2525; 465 is the port that speaks TLS from the first byte.'
          : '465 is the port that speaks TLS from the first byte; 2525 is the one that starts plain and upgrades.'),
    };
  }

  const detail = (serverText || message || String(error)).trim().replace(/[.?!\s]+$/, '');

  return {
    error:
      `${endpoint} answered, but not with anything this client understands: ` +
      `${detail || 'no detail was given'}. ` +
      (err.command
        ? `It happened at ${err.command}, so the connection itself worked and the message was not accepted.`
        : 'The message was not accepted.'),
  };
}
