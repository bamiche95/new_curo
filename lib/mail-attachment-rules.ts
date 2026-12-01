/**
 * How big a message's attachments may be, and what to say when they are too big.
 *
 * These numbers used to live inside `lib/mail-actions.ts`, which is a `'use server'` module: a
 * server file may only export async actions, so nothing outside it could read them. The record's
 * "Email" window (`lib/record-mail-actions`) needs the same ceilings, and so do the two compose
 * windows that refuse an oversized file before uploading 25 MB to be told no — so the numbers, the
 * file-name cleaning and the refusal sentences are here, with no imports at all, which keeps the
 * module loadable by a browser bundle and by a plain-Node test alike.
 *
 * THE SENTENCES ARE THE POINT
 *
 * The browser checks first, so a person learns about an 11 MB file instantly; the action checks
 * again, because a form can be posted without the browser. If the two checks spoke differently
 * nobody would trust either, so both call `checkAttachmentBatch` and the action only ever reports
 * what this module wrote.
 *
 * WHY THESE NUMBERS
 *
 * The mail server accepts 36 MB of message. Base64 turns 25 MB of files into 34 MB, which is
 * already close to that, and the Server Action carrying the upload is capped at 26 MB by
 * `next.config.ts`. So the ceilings are about failing in this application's own words, one field
 * away from the file that caused it, rather than a framework 413 or an Exchange refusal nobody can
 * act on.
 */

/** One file. Above this, the message is likely to be refused by the recipient's server. */
export const ATTACHMENT_ONE_MAX = 10 * 1024 * 1024;

/** All files together, which is what base64 inflation is measured against. */
export const ATTACHMENT_TOTAL_MAX = 25 * 1024 * 1024;

/** More files than this in one message means somebody selected a folder by accident. */
export const ATTACHMENTS_MAX = 20;

/** `10485760` reads as `10 MB`, which is what the sentences below need to say. */
function megabytes(bytes: number): number {
  return Math.round(bytes / (1024 * 1024));
}

/** The name a file is carried under: no folders, no control characters, nothing absurd. */
export function safeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const clean = base.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '').trim().slice(0, 150);
  return clean || 'attachment';
}

/** The least a file has to offer for the checks below: a `File` and a listed row both qualify. */
export type WeighableFile = {
  /** What the browser called it; the person needs their own file's name in the sentence. */
  name: string;
  size: number;
};

/**
 * Whether these files may travel together, and if not, the one sentence that says why.
 *
 * Everything is measured, not just the last file added: a list that was fine at nineteen files is
 * not fine at twenty-one, and a drop of five small files onto a near-full list is the case this
 * exists for. The order of the checks matches how a person reads the refusal — the count first
 * (it is visible at a glance), then the single file, then the total, because the total is the only
 * one whose cause is not obvious from the list.
 */
export function checkAttachmentBatch(
  files: readonly WeighableFile[]
): { ok: true } | { ok: false; error: string } {
  if (files.length > ATTACHMENTS_MAX) {
    return {
      ok: false,
      error: `That is ${files.length} parts; one message may carry ${ATTACHMENTS_MAX}.`,
    };
  }

  let total = 0;
  for (const file of files) {
    const size = file.size > 0 ? file.size : 0;
    const name = safeFilename(file.name);

    if (size > ATTACHMENT_ONE_MAX) {
      return {
        ok: false,
        error: `"${name}" is larger than the ${megabytes(ATTACHMENT_ONE_MAX)} MB a single attachment may be.`,
      };
    }

    total += size;
    if (total > ATTACHMENT_TOTAL_MAX) {
      return {
        ok: false,
        error: `The attachments together are larger than the ${megabytes(ATTACHMENT_TOTAL_MAX)} MB one message may carry.`,
      };
    }
  }

  return { ok: true };
}
