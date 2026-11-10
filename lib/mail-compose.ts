/**
 * What a compose window starts with, and how it is filled in.
 *
 * Pure string work: a mode, the message being answered, and the mailbox's own address go in;
 * recipients, a subject and a quoted body come out. Nothing here touches the database or a mail
 * server, so the same functions run on the page (to render the window) and in the action (to
 * work out `In-Reply-To` and `References`) and cannot disagree with each other.
 *
 * The quoting is deliberately plain. A reply is the sender's header line, a `<blockquote>` and
 * the original body — the shape every mail client produces, with the styles inline, because a
 * `class` name dies the moment the message leaves this application.
 *
 * The one thing the quote does not keep is a `cid:` reference: a picture inside an original body
 * is written as `<img src="cid:…">`, which means something only in the message that carried it.
 * The compose window is handed the URLs to show instead (`pointInlineImagesAtUrls`), and the send
 * action turns them back into parts (`lib/mail-actions`), so nothing in the editor points at a
 * scheme the browser cannot draw.
 */
import { cidResolver, rewriteCidReferences } from '@/lib/mail-cid';
import { escapeHtml, htmlToText } from '@/lib/email/render';
import { formatDateTime } from '@/lib/format';

/** The four ways a message can start, as the `?compose=` parameter spells them. */
export const COMPOSE_MODES = ['new', 'reply', 'reply-all', 'forward'] as const;

export type ComposeMode = (typeof COMPOSE_MODES)[number];

export function isComposeMode(value: string | null | undefined): value is ComposeMode {
  return COMPOSE_MODES.includes((value ?? '') as ComposeMode);
}

/**
 * The message a reply or a forward starts from.
 *
 * A structural subset of `MirrorMessage`, declared here rather than imported so this module
 * stays free of the `server-only` data layer — the quote builders are worth reading on their own.
 */
export type ComposeSource = {
  messageId: string | null;
  /** The conversation's first Message-ID, as the sync computed it. */
  threadKey: string | null;
  inReplyTo: string | null;
  subject: string | null;
  fromName: string | null;
  fromEmail: string | null;
  toEmails: string | null;
  ccEmails: string | null;
  sentAt: Date | null;
  text: string | null;
  html: string | null;
};

export type ComposeDefaults = {
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  html: string;
  /** A reply-all opens the Cc field, because it has something in it. */
  showCcBcc: boolean;
};

/** The inline styling a quoted block gets, since a stylesheet cannot travel with the message. */
const QUOTE_STYLE = 'margin:0;padding-left:12px;border-left:2px solid #d4d4d8;color:#52525b';

/** Where the attribution line sits above the quote. */
const ATTRIBUTION_STYLE = 'margin:16px 0 4px;color:#71717a';

/** `Re:`, `RE:`, and the German and Swedish spellings, which the same office uses. */
const REPLY_PREFIX = /^\s*(?:re|aw|sv|vs|antw)\s*:/i;

/** `Fw:`, `Fwd:`, and the two other words Outlook writes for the same thing. */
const FORWARD_PREFIX = /^\s*(?:fw|fwd|vb|wg|tr)\s*:/i;

export function replySubject(subject: string | null | undefined): string {
  const value = subject?.trim() ?? '';
  if (!value) return 'Re:';
  return REPLY_PREFIX.test(value) ? value : `Re: ${value}`;
}

export function forwardSubject(subject: string | null | undefined): string {
  const value = subject?.trim() ?? '';
  if (!value) return 'Fw:';
  return FORWARD_PREFIX.test(value) ? value : `Fw: ${value}`;
}

/** `Name <address>`, or whichever half there is. */
function addressLine(name: string | null, email: string | null): string {
  const cleanName = name?.trim();
  const cleanEmail = email?.trim();
  if (cleanName && cleanEmail) return `${cleanName} <${cleanEmail}>`;
  return cleanName || cleanEmail || '';
}

/** Plain text that arrived without an HTML half, as paragraphs. */
function paragraphsFromText(text: string | null): string {
  const value = text?.trim();
  if (!value) return '';
  return value
    .split(/\r?\n{2,}/)
    .map((paragraph) => `<p>${escapeHtml(paragraph.trim()).replace(/\r?\n/g, '<br>')}</p>`)
    .join('');
}

/** The original message as HTML: whatever it had, or its text rebuilt into paragraphs. */
function quotedBody(source: ComposeSource, inline: QuotedInlineImage[] = []): string {
  const body = source.html?.trim() || paragraphsFromText(source.text);
  return inline.length > 0 ? pointInlineImagesAtUrls(body, inline) : body;
}

/**
 * One of the message's own inline pictures, and the URL that shows it.
 *
 * The pair rather than the URL alone, because the URL is minted per render and signed
 * (`lib/mail-inline`), while the Content-ID is what the original body refers to.
 */
export type QuotedInlineImage = { contentId: string; url: string };

/**
 * The original body with every `cid:` reference pointed at a URL that serves those bytes.
 *
 * Without this the editor receives `<img src="cid:ii_abc123">`, which the browser refuses to load
 * (`net::ERR_UNKNOWN_URL_SCHEME`) and which a recipient cannot resolve either. The URL keeps the
 * picture visible while it is being answered; the send action maps the same URL back to the part
 * and rewrites the `src` to `cid:` again for the message that actually leaves.
 *
 * A reference no entry claims is left exactly as it was — see `rewriteCidReferences`.
 */
export function pointInlineImagesAtUrls(html: string, inline: QuotedInlineImage[]): string {
  if (inline.length === 0) return html;

  return rewriteCidReferences(
    html,
    cidResolver(inline.map(({ contentId, url }) => ({ contentId, value: url })))
  );
}

/** The attribution line and the quoted original, which is all a reply is. */
function replyHtml(source: ComposeSource, inline: QuotedInlineImage[] = []): string {
  const who = addressLine(source.fromName, source.fromEmail);
  const when = formatDateTime(source.sentAt);
  const attribution = [when, who].filter(Boolean).join(', ');

  return (
    '<p></p>' +
    `<p style="${ATTRIBUTION_STYLE}">${escapeHtml(attribution)} wrote:</p>` +
    `<blockquote style="${QUOTE_STYLE}">${quotedBody(source, inline)}</blockquote>`
  );
}

/** A forward keeps the header block, because that is what the new recipient replies to. */
function forwardHtml(source: ComposeSource, inline: QuotedInlineImage[] = []): string {
  const rows: [string, string][] = [
    ['From', addressLine(source.fromName, source.fromEmail)],
    ['Sent', formatDateTime(source.sentAt)],
    ['Subject', source.subject?.trim() ?? ''],
    ['To', source.toEmails?.trim() ?? ''],
    ['Cc', source.ccEmails?.trim() ?? ''],
  ];

  const header = rows
    .filter(([, value]) => Boolean(value))
    .map(([label, value]) => `<strong>${label}:</strong> ${escapeHtml(value)}`)
    .join('<br>');

  return (
    '<p></p>' +
    '<p style="margin:16px 0 4px"><strong>---------- Forwarded message ----------</strong></p>' +
    `<p style="margin:0 0 8px;color:#71717a">${header}</p>` +
    `<blockquote style="${QUOTE_STYLE}">${quotedBody(source, inline)}</blockquote>`
  );
}



/** Splits a recipient field on commas, semicolons and newlines, dropping blanks and repeats. */
export function entriesOf(value: string | null | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  for (const entry of (value ?? '').split(/[,;\r\n]+/)) {
    const address = entry.trim();
    if (!address) continue;
    const key = address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(address);
  }

  return out;
}

/** An address, or `Name <address>`, as a person or a mail client writes one. */
const ADDRESS_PATTERN = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/;

/**
 * The bare address inside an entry, or null when the entry is not one.
 *
 * `Jake <jake@recman.com>` and `jake@recman.com` both pass; `jake@recman`, `@recman.com` and a
 * name on its own do not. That is deliberately stricter than RFC 5322 and looser than nothing:
 * an address this refuses is one the server would have refused later, in a sentence written by
 * Exchange instead of by this screen.
 */
export function bareAddress(entry: string): string | null {
  const bracketed = /<([^>]+)>/.exec(entry);
  const candidate = (bracketed ? bracketed[1] : entry).trim();
  return ADDRESS_PATTERN.test(candidate) ? candidate : null;
}

/** The plain-text half every message carries: the HTML reduced to words. */
export function textAlternative(html: string): string {
  return htmlToText(html);
}

/**
 * One mirrored message, as a compose window needs it.
 *
 * A converter rather than a shared type, so this module keeps knowing nothing about the
 * database: the fields it reads are named the way the mirror names them (`bodyText`), and the
 * two the quote needs are renamed here and nowhere else.
 *
 * `body` is passed separately because the reading pane may have just downloaded it — the row's
 * copy is null until somebody opens the message, and a reply to a message with no body would
 * quote nothing.
 */
export function composeSourceOf(
  message: {
    messageId: string | null;
    threadKey: string | null;
    inReplyTo: string | null;
    subject: string | null;
    fromName: string | null;
    fromEmail: string | null;
    toEmails: string | null;
    ccEmails: string | null;
    sentAt: Date | null;
    bodyText: string | null;
    bodyHtml: string | null;
  },
  body: { text: string | null; html: string | null } | null = null
): ComposeSource {
  return {
    messageId: message.messageId,
    threadKey: message.threadKey,
    inReplyTo: message.inReplyTo,
    subject: message.subject,
    fromName: message.fromName,
    fromEmail: message.fromEmail,
    toEmails: message.toEmails,
    ccEmails: message.ccEmails,
    sentAt: message.sentAt,
    text: body?.text ?? message.bodyText,
    html: body?.html ?? message.bodyHtml,
  };
}

/**
 * What the window starts with.
 *
 * The rules a mail client applies, and the reasons for each:
 *
 * * A reply is addressed to the sender, not to everybody — unless it is a reply-all, where the
 *   other To and Cc entries come along.
 * * The mailbox's own address is never a recipient. A reply-all that Cc'd the person writing it
 *   is the most common way to send somebody their own message.
 * * A reply keeps a subject that already says `Re:`, and adds one that does not. Stacking
 *   `Re: Re: Re:` is what a home-made client does.
 * * A forward is addressed to nobody: it goes to whoever it is being forwarded to, and the
 *   subject gets `Fw:`.
 * * A quote keeps the original's pictures: `inline` is what turns each `cid:` reference in the
 *   quoted body into a URL this application serves, so the editor shows the picture instead of a
 *   broken image. A new message has no source and therefore nothing to rewrite.
 */
export function composeDefaults(input: {
  mode: ComposeMode;
  source: ComposeSource | null;
  /** The mailbox's own address: the sender, never a recipient. */
  ownAddress: string;
  /** The source message's inline pictures, ready to be pointed at. */
  inline?: QuotedInlineImage[];
}): ComposeDefaults {
  const { mode, source, ownAddress, inline = [] } = input;
  const blank: ComposeDefaults = { to: '', cc: '', bcc: '', subject: '', html: '', showCcBcc: false };

  if (mode === 'new' || !source) return blank;

  if (mode === 'forward') {
    return {
      ...blank,
      subject: forwardSubject(source.subject),
      html: forwardHtml(source, inline),
    };
  }

  const own = ownAddress.trim().toLowerCase();
  const sender = source.fromEmail?.trim() ?? '';
  const to = sender && sender.toLowerCase() !== own ? [sender] : [];

  const cc =
    mode === 'reply-all'
      ? entriesOf([source.toEmails, source.ccEmails].filter(Boolean).join(',')).filter((entry) => {
          const address = bareAddress(entry)?.toLowerCase() ?? '';
          return address !== '' && address !== own && address !== sender.toLowerCase();
        })
      : [];

  return {
    to: to.join(', '),
    cc: cc.join(', '),
    bcc: '',
    subject: replySubject(source.subject),
    html: replyHtml(source, inline),
    showCcBcc: cc.length > 0,
  };
}

/**
 * `In-Reply-To` and `References` for a reply, in the order RFC 5322 wants them.
 *
 * `References` is the chain from the conversation's first message down to the one being
 * answered, and `In-Reply-To` is its last entry. The mirror keeps the root (`thread_key`) and
 * each message's own id, which is enough for every mail client to file the answer in the same
 * conversation: a client only ever reads the head and the tail of the chain.
 */
export function threadingFor(source: ComposeSource): { inReplyTo: string | null; references: string[] } {
  const parent = source.messageId?.trim() || null;
  const root = source.threadKey?.trim() || source.inReplyTo?.trim() || null;

  const chain = [root, parent].filter((id): id is string => Boolean(id));
  const references = chain.filter((id, index) => chain.indexOf(id) === index);

  return { inReplyTo: parent ?? root, references };
}

