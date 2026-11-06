/**
 * How a message becomes bytes.
 *
 * Kept apart from `lib/mail-send.ts` for the same reason `imap-client.ts` and `smtp-client.ts`
 * are apart from the database: this file is pure. It reads no settings, opens no socket and
 * touches no table — it takes what somebody wrote and returns one MIME buffer. That makes it
 * the one part of sending that a plain-Node script can prove without a mail server, and it
 * keeps the interesting decisions (a `Bcc` header, a `Content-ID`, a bracketed `Message-ID`)
 * in one readable place.
 *
 * No `server-only` and no `@/` imports, so `scripts/` can load it exactly as the app does.
 */
import MailComposer from 'nodemailer/lib/mail-composer';

/** A file that travels with a message, already read into memory. */
export type OutgoingAttachment = {
  filename: string;
  contentType: string;
  content: Buffer;
  /**
   * Set for a picture the HTML refers to as `cid:<value>`, which files it as an inline part
   * rather than a paperclip. Unset means an ordinary attachment.
   */
  cid?: string | null;
};

export type ComposeInput = {
  from: { name: string; email: string };
  to: string[];
  cc: string[];
  subject: string;
  /** The plain-text half. Always sent, because it is what a phone shows. */
  text: string;
  html: string;
  /** The `Message-ID` being answered, without angle brackets, as the mirror stores it. */
  inReplyTo: string | null;
  /** The conversation so far, oldest first, without angle brackets. */
  references: string[];
  attachments: OutgoingAttachment[];
};

/**
 * Builds the message once, as bytes.
 *
 * `bcc` is deliberately absent from the options. MailComposer would write a `Bcc:` header into
 * the message — and that message is the copy filed in Sent Items, so every blind recipient
 * would be readable by whoever opens that folder. The blind copies travel in the SMTP envelope
 * instead (`lib/mail-send.ts`), which is the only place they are ever needed.
 */
export function composeMessage(input: ComposeInput): Promise<Buffer> {
  const attachments = input.attachments.map((attachment) => ({
    filename: attachment.filename,
    content: attachment.content,
    contentType: attachment.contentType,
    // An inline part with a Content-ID is a picture the HTML shows; anything else is a file.
    contentDisposition: attachment.cid ? 'inline' : 'attachment',
    cid: attachment.cid ?? undefined,
  }));

  const references = input.references
    .map((reference) => bracketed(reference))
    .filter((reference): reference is string => reference !== undefined);

  const composer = new MailComposer({
    from: { name: input.from.name || undefined, address: input.from.email },
    to: input.to,
    cc: input.cc.length > 0 ? input.cc : undefined,
    subject: input.subject,
    text: input.text,
    html: input.html,
    date: new Date(),
    inReplyTo: bracketed(input.inReplyTo),
    references: references.length > 0 ? references : undefined,
    attachments: attachments.length > 0 ? attachments : undefined,
  });

  // `build()` without a callback resolves with the whole message as one buffer, which is
  // exactly what is needed: the same bytes go to SMTP and to the IMAP `APPEND`.
  return composer.compile().build();
}

/**
 * `<id@host>`, which is what RFC 5322 wants in `In-Reply-To` and `References`.
 *
 * The mirror stores message-ids lower-cased and without the angle brackets
 * (`normalizeMessageId` in `mail-sync.ts`), so they are put back here rather than at every
 * call site. A value that already carries them is left alone.
 */
function bracketed(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return trimmed.startsWith('<') ? trimmed : `<${trimmed}>`;
}
