/**
 * The reading half of the mail mirror.
 *
 * Given an open IMAP session, one folder, and what the database already holds for it, this
 * returns the messages that are not mirrored yet — as rows ready to be written. No database
 * handle appears anywhere in this file, which is what lets both the app and the maintenance
 * script run exactly this code.
 *
 * Two deliberate constraints, both inherited from `imap-client.ts`:
 *
 *   * No `server-only` and no `@/` imports, so `scripts/mail-sync.mjs` can load it in plain
 *     Node and the Next.js bundler can load it in the app.
 *   * The client is a parameter, never created here, and every relative import is
 *     `import type` — which is erased before a line executes. Node's ESM resolver does not
 *     add the `.ts` extension the way webpack does, so a runtime `import './imap-client'`
 *     would load in the app and fail in the script. Types only, therefore.
 *
 * WHY UIDS AND UIDVALIDITY, AND WHY NOT `SINCE`
 *
 * The client this replaces kept a per-folder `lastscan` timestamp. A timestamp misses a
 * message that arrives carrying an older `Date` header (a delayed delivery, a restored
 * mailbox, a mail-merge run), re-fetches a whole day on every run, and cannot tell "the
 * server renumbered this folder" from "nothing is new". A UID is monotonically increasing
 * within a UIDVALIDITY generation, so "everything above the highest UID I stored" is exact.
 * When UIDVALIDITY changes the server has renumbered the folder and every stored UID now
 * points at a different message: the mirror has to forget that folder and start again. That
 * is the one case this module asks the caller to delete rows, through `onReset`.
 */
import type { FetchMessageObject, ImapFlow, MessageStructureObject } from 'imapflow';
import type { MailFolder } from './imap-client';

/**
 * Messages held in memory before they are handed to the caller. Large enough that a full
 * Inbox costs about a hundred INSERTs rather than twenty thousand, small enough that a
 * failed batch loses nothing that cannot be re-fetched.
 */
const DEFAULT_BATCH_SIZE = 200;

/**
 * How much of each message is downloaded for the snippet: the header block plus the first
 * lines of the body. The headers come free with it — `References` lives there, which is the
 * only way to know the root of a conversation without opening the message — and `BODY.PEEK`
 * means this walk never marks anything `\Seen`: the sync records the flag the server already
 * holds, and only `lib/mail-read` ever changes one.
 *
 * 12 kB rather than 2 kB because the window has to hold the headers *and* something readable:
 * a message that has been through five relays spends 9 kB on `Received` and `Authentication-
 * Results` before the body starts, and one that carries a stylesheet spends the next kilobyte
 * on CSS. The extra bytes are paid once per message, when it is first mirrored, and never
 * again — the sync skips rows it already has.
 */
const SNIPPET_BYTES = 12_288;

/** The partial-fetch window a mirror row needs, exported so a single-message fetch matches. */
export const MIRROR_SOURCE_WINDOW = SNIPPET_BYTES;

/** Characters kept in `mail_messages.snippet` (the column holds 500). */
const SNIPPET_CHARS = 400;

/** Column widths, so a long subject or an absurd `Cc` list cannot fail an INSERT. */
const SUBJECT_MAX = 998;
const MESSAGE_ID_MAX = 255;
const THREAD_KEY_MAX = 255;
const NAME_MAX = 255;
const EMAIL_MAX = 320;
const ADDRESS_LIST_MAX = 4_000;
const FILENAME_MAX = 255;
const CONTENT_TYPE_MAX = 190;
const PART_ID_MAX = 20;
const CONTENT_ID_MAX = 255;

/** A file carried by a message: one `mail_attachments` row. */
export type MirroredAttachment = {
  /** IMAP body-part path ('2.1'), which is what a later download asks the server for. */
  partId: string;
  filename: string | null;
  contentType: string | null;
  sizeBytes: number | null;
  /** A part the message body references inline, not a paperclip. */
  isInline: boolean;
  contentId: string | null;
};

/**
 * One `mail_messages` row as the sync produces it.
 *
 * The bodies are absent on purpose: they are fetched when somebody opens the message, so a
 * first sync of twenty-three thousand messages reads twenty-three thousand envelopes and
 * almost no message content.
 */
export type MirroredMessage = {
  uid: number;
  messageId: string | null;
  threadKey: string | null;
  inReplyTo: string | null;
  fromName: string | null;
  fromEmail: string | null;
  /** Comma-separated, as `mail_messages.to_emails` stores it. */
  toEmails: string | null;
  ccEmails: string | null;
  subject: string | null;
  snippet: string | null;
  /** The `Date` header the sender wrote. */
  sentAt: Date | null;
  /** When the server received it — the value the list is ordered by. */
  internalAt: Date | null;
  sizeBytes: number | null;
  isSeen: boolean;
  isFlagged: boolean;
  isDraft: boolean;
  hasAttachments: boolean;
  attachments: MirroredAttachment[];
};

/** What the mirror already holds for one folder, read from `mail_folders` / `mail_messages`. */
export type MirroredFolder = {
  id: string;
  path: string;
  uidValidity: string | null;
  /** The largest UID stored for this folder, or 0 when nothing is stored. */
  highestUid: number;
};


export type FolderSyncOptions = {
  /** Re-read every UID instead of starting above the watermark. Refreshes flags too. */
  full?: boolean;
  /** Stop after this many messages. Keeps the watermark contiguous: it reads the oldest first. */
  limit?: number;
  /** false skips the 12 kB per message needed for snippets and `References`. */
  snippets?: boolean;
  batchSize?: number;
  /**
   * Called once, after the folder is selected, when UIDVALIDITY has changed: the stored rows
   * describe a folder that no longer exists and must go before the first batch arrives.
   */
  onReset?: (folder: MailFolder, uidValidity: string) => Promise<void>;
  /** Called with every batch of messages, in UID order. Awaited, so writes apply backpressure. */
  onBatch?: (messages: MirroredMessage[], folder: MailFolder) => Promise<void>;
};

export type FolderSyncOutcome = {
  /** Path as the server reports it. */
  folder: string;
  uidValidity: string;
  /** The UID the server will hand out next; the watermark to store. */
  uidNext: string;
  /** Messages the server reports in the folder (IMAP `EXISTS`). */
  messageCount: number;
  /** True when the caller was asked to delete this folder's messages first. */
  reset: boolean;
  /**
   * How many messages sit above the watermark. Known only when `limit` forced a SEARCH,
   * because that is the only time the caller needs the count anyway.
   */
  waiting: number | null;
  /** How many messages this run read. Zero means the folder was already up to date. */
  fetched: number;
};


/**
 * Reads one folder and hands each batch to `onBatch`.
 *
 * The lock is what makes the reads coherent: `getMailboxLock` queues behind any other caller
 * and keeps the selected folder from being swapped underneath a running FETCH. Errors are
 * not caught — the caller records them against the folder and moves on to the next one.
 */
export async function syncFolder(
  client: ImapFlow,
  folder: MailFolder,
  mirrored: MirroredFolder | undefined,
  options: FolderSyncOptions = {}
): Promise<FolderSyncOutcome> {
  const batchSize = Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE);
  const lock = await client.getMailboxLock(folder.path);

  try {
    const box = client.mailbox;
    if (!box) {
      throw new Error(`IMAP selected ${folder.path} but reported no mailbox state for it.`);
    }

    const uidValidity = box.uidValidity.toString();
    const uidNext = box.uidNext;

    // A different UIDVALIDITY means the server renumbered the folder: every UID we stored now
    // belongs to some other message, so the rows are deleted and the read starts at 1.
    const reset = Boolean(mirrored?.uidValidity && mirrored.uidValidity !== uidValidity);
    if (reset) await options.onReset?.(folder, uidValidity);

    // The highest UID the server can have handed out is `uidNext - 1`.
    const highestOnServer = uidNext - 1;
    const start = reset || options.full || !mirrored?.highestUid ? 1 : mirrored.highestUid + 1;

    const outcome: FolderSyncOutcome = {
      folder: folder.path,
      uidValidity,
      uidNext: String(uidNext),
      messageCount: box.exists,
      reset,
      waiting: null,
      fetched: 0,
    };

    // Nothing above the watermark: the folder is up to date. This also covers the empty
    // folder, where `uidNext` is 1 because no message was ever delivered.
    if (start > highestOnServer) return outcome;

    // `--limit` means "the oldest n that are not mirrored yet", which a plain range cannot say:
    // a UID belongs to a message, not to a position, so a folder that was restored or expunged
    // has holes and its first UIDs can be far from 1. `start:start + n - 1` would then match
    // nothing, or the wrong messages. One SEARCH answers it exactly.
    let end = highestOnServer;
    if (options.limit) {
      const window = await waitingWindow(client, start, options.limit);
      outcome.waiting = window.waiting;
      end = window.end;
    }
    if (end < start) return outcome;

    // An explicit range instead of `start:*`: IMAP's `n:*` returns the *last* message even
    // when n is above it, which would re-read one message on every single run.
    const range = `${start}:${end}`;
    const readSnippets = options.snippets !== false;

    let batch: MirroredMessage[] = [];
    for await (const message of client.fetch(
      range,
      {
        uid: true,
        envelope: true,
        flags: true,
        internalDate: true,
        size: true,
        bodyStructure: true,
        // A partial BODY.PEEK[], so the server sends headers plus the start of the body and
        // marks nothing as read.
        source: readSnippets ? { start: 0, maxLength: SNIPPET_BYTES } : undefined,
      },
      { uid: true }
    )) {
      const row = toMirroredMessage(message, readSnippets);
      if (!row) continue;

      batch.push(row);
      outcome.fetched += 1;

      // Writing to the database between messages is safe — imapflow forbids *IMAP commands*
      // inside this loop, not a paused consumer. The batches are small, so the socket never
      // idles long enough for the server to drop it.
      if (batch.length >= batchSize) {
        await options.onBatch?.(batch, folder);
        batch = [];
      }
    }

    if (batch.length > 0) await options.onBatch?.(batch, folder);

    return outcome;
  } finally {
    lock.release();
  }
}

/**
 * Where a `--limit`ed run should stop, and how much is actually waiting.
 *
 * `uid: '<start>:*'` in a SEARCH means "every UID from start up" — unlike a FETCH sequence
 * range, where `n:*` collapses to the last message when n is past the end. So the returned
 * list is exactly the messages the watermark has not covered, lowest first.
 */
async function waitingWindow(
  client: ImapFlow,
  start: number,
  limit: number
): Promise<{ end: number; waiting: number }> {
  const found = await client.search({ uid: `${start}:*` }, { uid: true });
  const uids = Array.isArray(found) ? found : [];
  if (uids.length === 0) return { end: start - 1, waiting: 0 };

  const stopAt = Math.min(Math.max(1, limit), uids.length) - 1;
  return { end: uids[stopAt] as number, waiting: uids.length };
}

/**
 * One fetched message as a row, or `null` when the server sent nothing usable.
 *
 * Exported because a message does not only arrive through a folder sync: a message this app
 * sends is APPENDed to Sent Items over IMAP, fetched back by UID, and stored through the same
 * mapping (`lib/mail-send.ts`). That is the only way the copy a person opens here can be
 * identical to the one Outlook shows.
 *
 * Every field has a fallback: a message with no `From`, no `Subject` and unreadable headers
 * still gets a row, because a missing envelope is not a reason to hide a message from the
 * list. Only a message without a UID (which the server should never send) is skipped.
 */
export function toMirroredMessage(
  message: FetchMessageObject,
  readSnippets: boolean
): MirroredMessage | null {
  if (typeof message.uid !== 'number') return null;

  const envelope = message.envelope ?? {};
  const sender = envelope.from?.[0];
  const flags = message.flags ?? new Set<string>();

  // The header block of the partial fetch, when it was asked for. Everything below treats it
  // as optional: a message whose headers did not fit in the window still gets a row.
  const headers = message.source ? parseHeaders(headerBlock(message.source)) : null;

  const ownId = normalizeMessageId(pick(envelope.messageId, headers?.get('message-id')));
  const inReplyTo = normalizeMessageId(pick(envelope.inReplyTo, headers?.get('in-reply-to')));

  // The conversation root: the first entry of `References` is where RFC 5322 says a reply
  // chain starts. Without it, a reply is filed under the message it answers, which is the
  // closest a two-level key gets without walking the chain.
  const threadKey =
    normalizeMessageId(firstReference(headers?.get('references'))) ?? inReplyTo ?? ownId;

  const attachments = collectAttachments(message.bodyStructure);

  return {
    uid: message.uid,
    messageId: ownId,
    threadKey: threadKey ? clip(threadKey, THREAD_KEY_MAX) : null,
    inReplyTo,
    fromName: clip(sender?.name, NAME_MAX),
    fromEmail: clip(sender?.address, EMAIL_MAX),
    toEmails: clip(addressList(envelope.to), ADDRESS_LIST_MAX),
    ccEmails: clip(addressList(envelope.cc), ADDRESS_LIST_MAX),
    subject: clip(envelope.subject, SUBJECT_MAX),
    snippet: readSnippets && message.source ? snippetFromSource(message.source) : null,
    sentAt: toDate(envelope.date),
    internalAt: toDate(message.internalDate),
    sizeBytes: typeof message.size === 'number' ? message.size : null,
    isSeen: flags.has('\\Seen'),
    isFlagged: flags.has('\\Flagged'),
    isDraft: flags.has('\\Draft'),
    hasAttachments: attachments.length > 0,
    attachments,
  };
}

/**
 * Every part of a message that is a file.
 *
 * A multipart container is walked, not reported: the container itself carries `multipart/mixed`
 * and no filename, and only its leaves can be downloaded. A leaf counts as a file when it has a
 * filename, when the server labelled it `attachment`, or when it is an inline part with a
 * `Content-ID` — the last case is what Outlook does with a pasted screenshot, and the reader
 * still wants it in the attachment list even though it renders inside the body.
 */
export function collectAttachments(
  structure: MessageStructureObject | undefined
): MirroredAttachment[] {
  if (!structure) return [];

  const found: MirroredAttachment[] = [];
  const seen = new Set<string>();

  const walk = (node: MessageStructureObject): void => {
    const children = node.childNodes;
    if (children && children.length > 0) {
      for (const child of children) walk(child);
      return;
    }

    const disposition = (node.disposition ?? '').toLowerCase();
    const filename = node.dispositionParameters?.filename ?? node.parameters?.name;
    const contentId = node.id;
    const isFile = Boolean(filename) || disposition === 'attachment' || (disposition === 'inline' && Boolean(contentId));
    if (!isFile || !node.part) return;

    const partId = clip(node.part, PART_ID_MAX);
    if (!partId || seen.has(partId)) return;
    seen.add(partId);

    found.push({
      partId,
      filename: clip(filename, FILENAME_MAX),
      contentType: clip(node.type, CONTENT_TYPE_MAX),
      sizeBytes: typeof node.size === 'number' ? node.size : null,
      isInline: disposition === 'inline',
      contentId: clip(contentId, CONTENT_ID_MAX),
    });
  };

  walk(structure);
  return found;
}

/* ------------------------------------------------------------------------------------------
 * Reading a partial message
 *
 * Everything below works on the 12 kB window `syncFolder` asks for, which is why it tolerates
 * being cut off mid-header, mid-base64 or mid-HTML: a snippet is a convenience, and a message
 * with an unreadable snippet is still a message. The real body decode (both text and HTML,
 * with the charset honoured) belongs to the screen that opens the message.
 * ------------------------------------------------------------------------------------------ */

/** Lower-cased header name → unfolded value. Later duplicates lose to the first, as RFC says. */
type HeaderMap = Map<string, string>;

/**
 * Where the body starts, or -1 when the window ended inside the headers.
 *
 * Both line endings are accepted because Exchange and older servers disagree about which one
 * they send, and the window can be cut anywhere, so every index read is bounds-checked by the
 * loop condition rather than by trusting the buffer.
 */
function headerEnd(source: Buffer): number {
  const limit = Math.min(source.length, SNIPPET_BYTES);
  for (let index = 0; index < limit - 1; index += 1) {
    if (source[index] !== 0x0a) continue;
    if (source[index + 1] === 0x0a) return index + 2;
    if (source[index + 1] === 0x0d && index + 2 < limit && source[index + 2] === 0x0a) {
      return index + 3;
    }
  }
  return -1;
}

/** The header block alone, or everything there is when the body never started. */
function headerBlock(source: Buffer): Buffer {
  const bodyStart = headerEnd(source);
  return bodyStart < 0 ? source : source.subarray(0, bodyStart);
}

/**
 * Parses a header block.
 *
 * `latin1` on purpose: headers are supposed to be ASCII and are full of UTF-8 in practice, and
 * latin1 is the one decoding that maps every byte to one character and back without guessing or
 * throwing. The values used here (`References`, `Content-Type`) are pure ASCII in every message
 * this mirrors; the readable text comes from the body, which is decoded with its own charset.
 */
function parseHeaders(block: Buffer): HeaderMap {
  const headers: HeaderMap = new Map();
  let current = '';

  for (const line of block.toString('latin1').split(/\r?\n/)) {
    if (line === '') break;
    // A line starting with a space or tab continues the previous one (header folding).
    if (/^[ \t]/.test(line) && current) {
      const unfolded = headers.get(current);
      if (unfolded !== undefined) headers.set(current, `${unfolded} ${line.trim()}`);
      continue;
    }
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (headers.has(name)) continue;
    headers.set(name, line.slice(colon + 1).trim());
    current = name;
  }

  return headers;
}

const CHARSET_PATTERN = /charset\s*=\s*"?([^";\s]+)"?/i;

function charsetOf(contentType: string): string {
  return CHARSET_PATTERN.exec(contentType)?.[1]?.trim() ?? 'utf-8';
}

/** One MIME part: its own headers, and its bytes. */
type Part = { headers: HeaderMap; body: Buffer };

/** The two ways a message can carry its words: its plain-text parts, and its HTML ones. */
type PartCandidates = { plain: Part | null; html: Part | null };

/**
 * The first readable text part of a multipart body, plain and HTML each.
 *
 * `multipart/alternative` lists the same message twice (text, then HTML) and
 * `multipart/mixed` puts the text first, so the plain part is preferred wherever it appears and
 * HTML is only the fallback. Both are collected rather than just the winner, because the plain
 * part is empty often enough — a notification whose plain alternative is a run of tabs — that
 * stopping at it would leave a message with a perfectly good HTML body without a snippet. A
 * nested multipart is walked again, and the first part of each kind wins.
 */
function textParts(body: Buffer, contentType: string): PartCandidates {
  const found: PartCandidates = { plain: null, html: null };
  const boundary = /boundary\s*=\s*"?([^";]+)"?/i.exec(contentType)?.[1];
  if (!boundary) return found;

  // A latin1 string keeps byte ↔ character at 1:1, so slicing around ASCII markers cannot
  // split a multi-byte character, and `Buffer.from(…, 'latin1')` gives the bytes back exactly.
  const text = body.toString('latin1');
  const marker = `--${boundary}`;
  let cursor = text.indexOf(marker);

  while (cursor !== -1) {
    const next = text.indexOf(marker, cursor + marker.length);
    // A window that ends inside a part is the ordinary case, not an error: Outlook's HTML is
    // several kilobytes of markup and its closing marker sits past the cut. The part up to the
    // cut still previews fine, and it is the *only* part in the window — dropping it is how a
    // mailbox of Word-generated mail ends up with no snippets at all.
    const raw = text.slice(cursor + marker.length, next === -1 ? undefined : next);
    cursor = next;

    // RFC 2046: the CRLF that closes the delimiter line belongs to the delimiter, not to the
    // part. Leaving it in makes the part's first line empty, which every header parser reads as
    // "the headers are over" — and the part then loses its Content-Type.
    const chunk = raw.startsWith('\r\n') ? raw.slice(2) : raw.startsWith('\n') ? raw.slice(1) : raw;

    const split = headerEnd(Buffer.from(chunk, 'latin1'));
    if (split < 0) continue;

    const part: Part = {
      headers: parseHeaders(Buffer.from(chunk.slice(0, split), 'latin1')),
      body: Buffer.from(chunk.slice(split), 'latin1'),
    };
    // Original case again: a nested boundary is just as case-sensitive as the outer one.
    const partTypeRaw = part.headers.get('content-type') ?? 'text/plain';
    const partType = partTypeRaw.toLowerCase();

    if (partType.startsWith('multipart/')) {
      const nested = textParts(part.body, partTypeRaw);
      found.plain ??= nested.plain;
      found.html ??= nested.html;
      continue;
    }
    if (partType.startsWith('text/plain')) found.plain ??= part;
    else if (partType.startsWith('text/html')) found.html ??= part;
  }

  return found;
}

/**
 * A short preview of a message, for the list.
 *
 * One break per line the message had: `tidy` keeps them, because the customer's Emails tab splits
 * this string back into a body, a signature and a quoted reply (`lib/mail-preview`).
 *
 * `null` when the window holds nothing readable — a body that is entirely an attachment, a
 * base64 part cut off mid-stream, a message whose headers and stylesheet alone filled the
 * window. The list then shows the sender and the subject, which is what it would show if the
 * server had sent nothing but an envelope anyway.
 */
export function snippetFromSource(source: Buffer): string | null {
  const bodyStart = headerEnd(source);
  if (bodyStart < 0 || bodyStart >= source.length) return null;

  const parts = readableParts(parseHeaders(source.subarray(0, bodyStart)), source.subarray(bodyStart));

  for (const part of [parts.plain, parts.html]) {
    if (!part) continue;
    const snippet = tidy(renderPart(part));
    if (snippet) return snippet;
  }

  return null;
}

/** What a reading pane needs: the plain body and the HTML one, as the sender wrote them. */
export type MessageBodies = { text: string | null; html: string | null };

/**
 * The whole body of a message, decoded — not a preview.
 *
 * The mirror stores envelopes; opening a message is what downloads its body, and this is the
 * half that turns those bytes into two strings. Markup is left alone here, because the HTML
 * is what the reading pane shows in a sandboxed frame, whereas `snippetFromSource` is the
 * caller that wants it reduced to a preview.
 */
export function bodyFromSource(source: Buffer): MessageBodies {
  const bodyStart = headerEnd(source);
  if (bodyStart < 0 || bodyStart >= source.length) return { text: null, html: null };

  const parts = readableParts(parseHeaders(source.subarray(0, bodyStart)), source.subarray(bodyStart));

  return {
    text: parts.plain ? decodePart(parts.plain).trim() || null : null,
    html: parts.html ? decodePart(parts.html).trim() || null : null,
  };
}

/**
 * The candidate text parts of a message body, plain and HTML each.
 *
 * `Content-Type` keeps its original case when the multipart is walked: a MIME boundary is
 * case-sensitive, and Mailchimp sends `boundary="_av-Xgzz..."`. Lower-casing the header to
 * test the type — as easy as it looks — makes every one of those messages preview as nothing.
 */
function readableParts(headers: HeaderMap, body: Buffer): PartCandidates {
  const contentType = headers.get('content-type') ?? 'text/plain';
  const type = contentType.toLowerCase();
  const single: Part = { headers, body };

  if (type.startsWith('multipart/')) return textParts(body, contentType);
  if (type.startsWith('text/html')) return { plain: null, html: single };
  if (type.startsWith('text/plain')) return { plain: single, html: null };

  // Anything else at the top level is an attachment — a PDF a scanner mailed on, a bounce
  // report — and rendering its bytes as text is how a preview turns into noise.
  return { plain: null, html: null };
}

/** A part's bytes as text: transfer encoding off, charset honoured, markup untouched. */
function decodePart(part: Part): string {
  const contentType = (part.headers.get('content-type') ?? 'text/plain').toLowerCase();
  const encoding = (part.headers.get('content-transfer-encoding') ?? '').toLowerCase().trim();
  return decodeCharset(decodeTransfer(part.body, encoding), charsetOf(contentType));
}

/** A part as one readable block: an HTML part has its markup taken off. */
function renderPart(part: Part): string {
  const text = decodePart(part);
  const contentType = (part.headers.get('content-type') ?? 'text/plain').toLowerCase();
  return contentType.startsWith('text/html') ? stripHtml(text) : text;
}

function decodeTransfer(body: Buffer, encoding: string): Buffer {
  if (encoding.startsWith('base64')) {
    // A truncated base64 stream decodes to rubbish rather than to nothing, which `tidy` then
    // rejects. `latin1` first so the whitespace joining the lines can be removed byte-safely.
    return Buffer.from(body.toString('latin1').replace(/\s+/g, ''), 'base64');
  }
  if (encoding.startsWith('quoted-printable')) return decodeQuotedPrintable(body);
  return body;
}

/**
 * `=XX` escapes resolved and soft line breaks (`=\r\n`) removed.
 *
 * Written out rather than pulled from a package: it is twelve lines, it is defined by RFC 2045,
 * and this is the only place in the application that needs it — the full body fetch decodes with
 * imapflow's own `download()`, which does this properly for the whole message.
 */
function decodeQuotedPrintable(body: Buffer): Buffer {
  const text = body.toString('latin1').replace(/=\r?\n/g, '');
  const decoded = text.replace(/=([0-9A-Fa-f]{2})/g, (_match, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16))
  );
  return Buffer.from(decoded, 'latin1');
}

function decodeCharset(body: Buffer, charset: string): string {
  try {
    return new TextDecoder(charset).decode(body);
  } catch {
    // An unknown label — `ks_c_5601-1987`, a typo, a vendor extension. UTF-8 with replacement
    // characters is a better preview than no preview, and `tidy` rejects it if it is unreadable.
    return body.toString('utf8');
  }
}

/** Enough HTML handling to read a preview: drop the noise, keep the words. */
function stripHtml(html: string): string {
  return (
    html
      // Conditional comments are markup wrappers, not comments: `<!--[if mso]><table>…<![endif]-->`
      // hides a whole table from every client but Outlook. Dropping them the way the comment
      // below is dropped would take the message with them, so only the markers go.
      .replace(/<!--\s*<!\[endif\]\s*-->/gi, ' ')
      .replace(/<!\[endif\]\s*-->/gi, ' ')
      .replace(/<!--\s*\[if[^\]]*\]\s*>/gi, ' ')
      .replace(/<!--\s*\[if[^\]]*\]\s*(?=<!-->)/gi, ' ')
      // Word and Outlook hide a kilobyte of CSS in `<style>`, and the window cuts it off often
      // enough that the closing marker has to be optional — otherwise the stylesheet itself
      // becomes the preview. The same is true of a script, and of a comment whose `-->` the
      // window cut in half.
      .replace(/<(script|style)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
      .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
      // `<head>` and `<title>` are wrappers: only a closed one is noise, because an unclosed one
      // may still be followed by the body. `<xml>` is Outlook's metadata block and its content is
      // not text — `<o:PixelsPerInch>96</o:PixelsPerInch>` inside a conditional comment would
      // otherwise leave a bare "96" as the preview.
      .replace(/<head\b[\s\S]*?<\/head\s*>/gi, ' ')
      .replace(/<xml\b[\s\S]*?<\/xml\s*>/gi, ' ')
      .replace(/<title\b[\s\S]*?<\/title\s*>/gi, ' ')
      // A break is kept, not flattened: it is the only thing in an HTML part that says where the
      // body ended and the signature began, and `tidy` now preserves it. `<br>` and a closing
      // block tag are the two ways a mail client writes one.
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|tr|li|h[1-6]|table|blockquote)\s*>/gi, '\n')
      .replace(/<[^>]*>/g, ' ')
      // A tag the window cut in half — `<span style="font-size:12.0p` has no `>` to close it, so
      // the rule above cannot match it and the attribute list would become the preview — and the
      // same for an entity cut in half, like `&quo`.
      .replace(/<[^>]*$/, ' ')
      .replace(/&[a-z#0-9]{1,8}$/i, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&amp;/gi, '&')
      .replace(/&#(\d{1,7});/g, (_match, code: string) => entityChar(Number(code)))
      .replace(/&#x([0-9a-f]{1,6});/gi, (_match, code: string) => entityChar(Number.parseInt(code, 16)))
  );
}

/**
 * One numeric HTML entity as a character, or a space when the number is not one.
 *
 * Surrogates are refused on purpose: a lone one is not text, and it would reach MySQL as bytes
 * that are not valid UTF-8.
 */
function entityChar(point: number): string {
  const usable =
    Number.isFinite(point) && point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff);
  return usable ? String.fromCodePoint(point) : ' ';
}

/**
 * Collapses a decoded part into a short preview, or rejects it.
 *
 * Line breaks survive, spaces do not. A preview that keeps no breaks is one run-on sentence — the
 * body, the sign-off and the quoted reply underneath all run together, which is what the customer's
 * Emails tab used to show. One break per line is enough for `buildMailPreview` to tell the blocks
 * apart, and runs of breaks collapse because a 400-character preview cannot afford two characters
 * per paragraph. This applies to mail mirrored from now on; rows already in the table keep the flat
 * string they were stored with and are split from the words alone.
 *
 * The rejection matters as much as the tidying: a base64 part cut off mid-stream, or a text
 * part whose charset was mislabelled, decodes to replacement characters, and a snippet of
 * `����` is worse than no snippet at all. Punctuation on its own is rejected too — that is what
 * markup looks like after the tags have been taken off — but a body is allowed to be short: "Hi"
 * with a scanned PDF attached is a real message, and its preview is the word.
 */
function tidy(text: string): string | null {
  const clean = text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();

  if (!/[\p{L}\p{N}]/u.test(clean)) return null;

  const garbled = (clean.match(/\uFFFD/g) ?? []).length;
  if (garbled / clean.length > 0.02) return null;

  const cut = clean.length <= SNIPPET_CHARS ? clean : clean.slice(0, SNIPPET_CHARS);
  // The cut can land on a break, and a value that ends in whitespace is a value MySQL pads.
  return cut.trim();
}

/* ------------------------------------------------------------------------------------------
 * Small conversions the row needs
 * ------------------------------------------------------------------------------------------ */

/** Trims, drops the empty string, and cuts to the column width — MySQL rejects an overlong value. */
function clip(value: string | null | undefined, max: number): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return trimmed.length <= max ? trimmed : trimmed.slice(0, max);
}

/** The first of two header sources that actually has something in it. */
function pick(
  primary: string | null | undefined,
  fallback: string | null | undefined
): string | null {
  const first = primary?.trim();
  return first ? first : fallback ?? null;
}

/**
 * A usable timestamp, or `null`.
 *
 * `Date` headers are sender-written and therefore sometimes nonsense (`year 0001`, a timezone
 * that does not exist). MySQL's `DATETIME` starts at 1000-01-01 and a value outside that range
 * fails the INSERT for the whole batch, so an impossible date becomes no date at all.
 */
function toDate(value: Date | string | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const year = date.getUTCFullYear();
  return year < 1_000 || year > 9_999 ? null : date;
}

/**
 * A Message-ID as it is compared: lower-cased, without the angle brackets.
 *
 * Lower-cased because `Message-ID` and `In-Reply-To` are written by different servers and case
 * is the one difference that means nothing; matching them is what lets `thread_key` fold a
 * conversation together.
 */
function normalizeMessageId(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const bracketed = /<([^>]+)>/.exec(trimmed);
  return clip((bracketed ? bracketed[1] : trimmed).trim().toLowerCase(), MESSAGE_ID_MAX);
}

/** The first Message-ID of a `References` header: the root of the conversation. */
function firstReference(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const bracketed = /<[^>]+>/.exec(trimmed);
  return bracketed ? bracketed[0] : (trimmed.split(/\s+/)[0] ?? null);
}

/** Addresses only, in the order the header lists them, without repeats. */
function addressList(
  addresses: Array<{ name?: string; address?: string }> | undefined
): string | null {
  if (!addresses || addresses.length === 0) return null;

  const seen = new Set<string>();
  for (const entry of addresses) {
    const email = entry.address?.trim();
    if (email) seen.add(email);
  }

  return seen.size === 0 ? null : [...seen].join(', ');
}




