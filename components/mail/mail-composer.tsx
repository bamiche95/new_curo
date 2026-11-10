import { ComposeForm } from '@/components/mail/compose-form';
import type { MirrorAttachment, MirrorMessage } from '@/lib/data/mail-mirror';
import type { MessageBodyResult } from '@/lib/exchange/mail-body';
import { composeDefaults, composeSourceOf, type ComposeMode } from '@/lib/mail-compose';
import { inlineAttachmentUrl } from '@/lib/mail-inline';

/**
 * A compose window, filled in.
 *
 * The split between this and `compose-form.tsx` is the split between deciding and typing: the
 * recipients, the subject and the quoted body are worked out here, on the server, where the
 * mirrored message and its downloaded body already are; the client component receives them as
 * starting values and owns nothing but the editing.
 *
 * `message` is the one being answered or forwarded. It is null for a new message, and also for a
 * reply whose message has gone from the mirror — the window opens blank rather than refusing,
 * because a person who clicked Reply has somewhere to write.
 */
export function MailComposer({
  mode,
  mailbox,
  message,
  body,
  attachments,
  folderPath,
  page,
  search,
}: {
  mode: ComposeMode;
  mailbox: { id: string; email: string };
  /** The message being answered, or null for a new one. */
  message: MirrorMessage | null;
  /** Its body, which may have just been downloaded — a quote needs it. */
  body: MessageBodyResult | null;
  /** Its files, so a forward can offer to carry them along. */
  attachments: MirrorAttachment[];
  folderPath: string;
  page: number;
  search: string;
}) {
  const source = message
    ? composeSourceOf(message, body?.ok ? body.body : null)
    : null;

  // A quote is the original body, and its pictures are `cid:` references that mean something only
  // inside the message they arrived in. Each part the message carries is offered as a signed URL
  // instead, so the editor draws the picture while it is being answered. The send action maps each
  // URL back to its part (`lib/mail-actions`), so what leaves is a real part, not a link.
  const inline = attachments.flatMap((attachment) => {
    const contentId = attachment.contentId?.trim();
    return attachment.isInline && contentId
      ? [{ contentId, url: inlineAttachmentUrl(attachment.id) }]
      : [];
  });

  const defaults = composeDefaults({ mode, source, ownAddress: mailbox.email, inline });

  // Only a forward carries the original files: a reply already includes them in the quote, and
  // attaching them again would send the same PDF to everybody twice.
  const originalFiles =
    mode === 'forward'
      ? attachments
          .filter((attachment) => !attachment.isInline)
          .map((attachment) => ({
            id: attachment.id,
            filename: attachment.filename?.trim() || 'Unnamed part',
            sizeBytes: attachment.sizeBytes,
          }))
      : [];

  return (
    <ComposeForm
      mailboxId={mailbox.id}
      folderPath={folderPath}
      page={page}
      search={search}
      mode={mode}
      sourceMessageId={message?.id ?? null}
      from={mailbox.email}
      to={defaults.to}
      cc={defaults.cc}
      bcc={defaults.bcc}
      subject={defaults.subject}
      html={defaults.html}
      showCcBcc={defaults.showCcBcc}
      originalFiles={originalFiles}
    />
  );
}
