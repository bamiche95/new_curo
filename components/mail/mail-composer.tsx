import { ComposeForm } from '@/components/mail/compose-form';
import { verifySession } from '@/lib/auth/dal';
import { mailboxSignature, type MirrorAttachment, type MirrorMessage } from '@/lib/data/mail-mirror';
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
 *
 * The mailbox's signature is read here, at the one moment it is wanted, and resolved for the
 * person writing: the block on the mailbox is a company template with `{{name}}`,
 * `{{job_title}}` and `{{email}}` in it (`lib/mail-signature`), and what the editor opens with is
 * that template filled in with their details and this mailbox's address. Putting it on
 * `listMirrorMailboxes` instead would carry a `mediumtext` full of pictures through a query the
 * mail screen runs twice on every render, for a value it shows nowhere.
 */
export async function MailComposer({
  mode,
  mailbox,
  message,
  body,
  attachments,
  folderPath,
  page,
  search,
  customerId,
  contactId,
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
  /**
   * The record the window was opened from (`?customer=`/`?contact=`), which is who the copy of
   * what is sent is filed under. Null on a window opened from the mail screen itself, where the
   * recipients' addresses are the only clue and the send path works it out alone.
   */
  customerId?: string | null;
  contactId?: string | null;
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

  // Who is writing decides what the signature says: `{{name}}` is their first and last name and
  // `{{job_title}}` their title, both from the signed-in account, while `{{email}}` comes from the
  // mailbox this composer opened on. `verifySession()` is React-cached, so this is the same lookup
  // the page has already done.
  const user = await verifySession();

  const defaults = composeDefaults({
    mode,
    source,
    ownAddress: mailbox.email,
    inline,
    signature: await mailboxSignature(mailbox.id, {
      firstName: user.firstName,
      lastName: user.lastName,
      jobTitle: user.jobTitle,
    }),
  });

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
      customerId={customerId ?? null}
      contactId={contactId ?? null}
    />
  );
}
