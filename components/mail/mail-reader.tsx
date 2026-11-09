import Link from 'next/link';
import { Forward, Paperclip, Reply, ReplyAll } from 'lucide-react';
import type { ReactNode } from 'react';

import { MailActionButton } from '@/components/mail/pending-button';
import type { MirrorAttachment, MirrorMessage } from '@/lib/data/mail-mirror';
import type { MessageBodyResult } from '@/lib/exchange/mail-body';
import { formatBytes, formatDateTime } from '@/lib/format';
import { deleteMailAction, markUnreadMailAction, restoreMailAction } from '@/lib/mail-actions';
import { inlineAttachmentUrl } from '@/lib/mail-inline';
import { mailHref } from '@/lib/mail-links';
import type { ReadFlagResult } from '@/lib/mail-read';
import { holdEndsAtLabel } from '@/lib/mail-retention';

/**
 * Styling for a body that is a fragment. Mail written by a client almost always is one — the
 * envelope lives in the message, not in a `<body>` tag — and a frame with no styling of its own
 * would show it in Times New Roman on white in the middle of a dark screen.
 */
const FRAME_STYLE = `html,body{margin:0;padding:0}body{padding:16px;font:14px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;color:#18181b;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}a{color:#047857}`;

/** A whole document is framed as it is; a fragment gets the styling above. */
function frameDocument(html: string): string {
  if (/<html[\s>]|<body[\s>]/i.test(html)) return html;
  return `<!doctype html><html><head><meta charset="utf-8"><style>${FRAME_STYLE}</style></head><body>${html}</body></html>`;
}

/**
 * Every `cid:` reference in a body, pointed at the attachment route.
 *
 * A message that carries a pasted screenshot writes `<img src="cid:ii_abc123">` and ships the
 * bytes as a separate part with `Content-ID: <ii_abc123>`. A mail client resolves that against
 * the message; a browser has no idea what it means, so the src has to be replaced with a URL
 * this application serves — and signed, because the frame's requests carry no cookie
 * (`lib/mail-inline` explains why).
 *
 * Both spellings of a Content-ID turn up in the wild: with the angle brackets the header uses and
 * without. Each part is tried in both, and a reference that matches nothing is left exactly as it
 * was — an image that stays broken is a better failure than one that silently shows another
 * part.
 */
function withInlineImages(html: string, attachments: MirrorAttachment[]): string {
  let resolved = html;

  for (const attachment of attachments) {
    const contentId = attachment.contentId?.trim();
    if (!contentId) continue;

    const bare = contentId.replace(/^</, '').replace(/>$/, '');
    const url = inlineAttachmentUrl(attachment.id);

    for (const form of new Set([contentId, bare])) {
      if (!form) continue;
      resolved = resolved.split(`cid:${form}`).join(url);
    }
  }

  return resolved;
}

/** `Name <address>`, or whichever half exists. */
function address(name: string | null, email: string | null): string {
  const cleanName = name?.trim();
  const cleanEmail = email?.trim();
  if (cleanName && cleanEmail) return `${cleanName} <${cleanEmail}>`;
  return cleanName || cleanEmail || '—';
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="text-zinc-500 dark:text-zinc-400">{label}</dt>
      <dd className="min-w-0 break-words text-zinc-700 dark:text-zinc-300">{value}</dd>
    </>
  );
}

/**
 * One of the three links under Delete: Reply, Reply to all, Forward.
 *
 * A link rather than a button, because all three do the same small thing — open a compose window
 * in this pane, seeded from the message — and none of them changes anything on the server. The
 * subject is part of the accessible name, so a screen reader says which message is being
 * answered and not just "Reply" three times in a row.
 */
function ReplyLink({
  href,
  label,
  icon,
  subject,
}: {
  href: string;
  label: string;
  icon: ReactNode;
  subject: string | null;
}) {
  const name = subject?.trim() ? `${label} “${subject.trim()}”` : label;

  return (
    <Link
      href={href}
      title={name}
      aria-label={name}
      className="rounded-md p-1.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-100"
    >
      {icon}
    </Link>
  );
}

/**
 * The reading pane.
 *
 * A message body is HTML written by somebody else, so it is rendered inside `sandbox=""` — no
 * scripts, no forms, no navigation out of the frame, no access to this origin — which is the
 * same frame the campaign preview uses.
 *
 * Opening a message marks it read, and that has already happened by the time this pane renders:
 * the page sets `\Seen` on the server (`lib/mail-read`) before it reads the row this pane is
 * given, so the flag and the unread count are facts about the mailbox rather than about this
 * component. `read` is what the page has to say about it — the refusal, if the server gave one,
 * or nothing at all when there was nothing to do.
 *
 * The actions this pane offers change the message where it is: Delete is the same `MOVE` to
 * Deleted Items the row button sends, Restore appears in its place for a message already held
 * there, and Mark as unread clears the flag that opening it set. Under them are Reply, Reply to
 * all and Forward, which change nothing and only open the compose window with the message quoted.
 */
export function MailReader({
  message,
  body,
  attachments,
  mailboxId,
  folderPath,
  page,
  search,
  read,
}: {
  message: MirrorMessage;
  body: MessageBodyResult;
  /** What the page's own mark-as-read did, or null when it did not try: already read, or answering a press. */
  read: ReadFlagResult | null;
  attachments: MirrorAttachment[];
  mailboxId: string;
  /** The folder the screen is showing, which is where the action returns to. */
  folderPath: string;
  page: number;
  search: string;
}) {
  const files = attachments.filter((attachment) => !attachment.isInline);
  const inline = attachments.length - files.length;
  const held = Boolean(message.deletedAt);

  return (
    <article className="crm-panel flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border">
      <header className="shrink-0 space-y-2 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
        <div className="flex items-start justify-between gap-3">
          <h2 className="min-w-0 text-base font-semibold text-zinc-900 dark:text-zinc-50">
            {message.subject?.trim() || '(no subject)'}
          </h2>

          <div className="flex shrink-0 flex-col items-end gap-1">
            <form action={held ? restoreMailAction : deleteMailAction} className="shrink-0">
              <input type="hidden" name="messageId" value={message.id} />
              <input type="hidden" name="mailbox" value={mailboxId} />
              <input type="hidden" name="folder" value={folderPath} />
              <input type="hidden" name="page" value={page} />
              <input type="hidden" name="q" value={search} />
              <MailActionButton
                action={held ? 'restore' : 'delete'}
                subject={message.subject}
                placement="inline"
              />
            </form>

            {/*
              Only for a message the mailbox holds as read. An unread one has nothing to undo,
              and a button that would be a no-op is a button that teaches people not to trust it.
              Its own form, because the two actions post different server commands: this one is a
              `STORE` of the flag, not a `MOVE`.
            */}
            {message.isSeen ? (
              <form action={markUnreadMailAction} className="shrink-0">
                <input type="hidden" name="messageId" value={message.id} />
                <input type="hidden" name="mailbox" value={mailboxId} />
                <input type="hidden" name="folder" value={folderPath} />
                <input type="hidden" name="page" value={page} />
                <input type="hidden" name="q" value={search} />
                <MailActionButton action="unread" subject={message.subject} placement="inline" />
              </form>
            ) : null}

            {/*
              Under the two buttons, because they are the three things a person does to a message
              they have just read: answer it, answer everybody, or pass it on. Links and not forms:
              each one only opens a compose window seeded from this message, and nothing is
              changed on the server until Send is pressed there.
            */}
            <div className="flex items-center gap-0.5">
              <ReplyLink
                href={mailHref({ mailboxId, folderPath, search, page, messageId: message.id, compose: 'reply' })}
                label="Reply"
                icon={<Reply aria-hidden="true" size={15} strokeWidth={1.9} />}
                subject={message.subject}
              />
              <ReplyLink
                href={mailHref({ mailboxId, folderPath, search, page, messageId: message.id, compose: 'reply-all' })}
                label="Reply to all"
                icon={<ReplyAll aria-hidden="true" size={15} strokeWidth={1.9} />}
                subject={message.subject}
              />
              <ReplyLink
                href={mailHref({ mailboxId, folderPath, search, page, messageId: message.id, compose: 'forward' })}
                label="Forward"
                icon={<Forward aria-hidden="true" size={15} strokeWidth={1.9} />}
                subject={message.subject}
              />
            </div>
          </div>
        </div>

        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
          <Field label="From" value={address(message.fromName, message.fromEmail)} />
          <Field label="To" value={message.toEmails?.trim() || '—'} />
          {message.ccEmails?.trim() ? <Field label="Cc" value={message.ccEmails} /> : null}
          <Field label="Date" value={formatDateTime(message.sentAt ?? message.internalAt)} />
          <Field label="Folder" value={message.folderPath} />
        </dl>

        {held && message.deletedAt ? (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
            Deleted {formatDateTime(message.deletedAt)} and held in Deleted Items —{' '}
            {holdEndsAtLabel(message.deletedAt)}. Emptying Deleted Items in Outlook removes it for
            good, and this screen stops offering it.
          </p>
        ) : null}
      </header>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {body.ok ? (
          body.body.html ? (
            <iframe
              title="Message body"
              sandbox=""
              srcDoc={frameDocument(withInlineImages(body.body.html, attachments))}
              className="h-[70vh] min-h-80 w-full rounded-lg border border-zinc-200 bg-white dark:border-zinc-800"
            />
          ) : body.body.text ? (
            <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-relaxed text-zinc-800 dark:text-zinc-200">
              {body.body.text}
            </pre>
          ) : (
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              This message has no readable text of its own — it is most likely a file mailed on its
              own. The envelope above and the attachment list below are all the server sent.
            </p>
          )
        ) : (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
            <p className="font-medium">The body could not be downloaded.</p>
            <p className="mt-1">{body.error}</p>
            {message.snippet ? (
              <p className="mt-2 text-xs">
                What the mirror has of it: <span className="italic">{message.snippet}</span>
              </p>
            ) : null}
          </div>
        )}

        {files.length > 0 ? (
          <section className="rounded-lg border border-zinc-200 px-3 py-2 dark:border-zinc-800">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              {files.length} attachment{files.length === 1 ? '' : 's'}
            </h3>
            <ul className="mt-1.5 space-y-1">
              {files.map((file) => (
                <li key={file.id} className="flex items-center gap-2 text-sm">
                  <Paperclip aria-hidden="true" size={14} className="shrink-0 text-zinc-400" />
                  <a
                    href={`/api/mail/attachments/${file.id}`}
                    className="min-w-0 flex-1 truncate text-zinc-800 underline decoration-zinc-300 underline-offset-2 hover:decoration-zinc-600 dark:text-zinc-200 dark:decoration-zinc-700 dark:hover:decoration-zinc-400"
                    title={`Download ${file.filename?.trim() || 'this part'}`}
                  >
                    {file.filename?.trim() || 'Unnamed part'}
                  </a>
                  <span className="shrink-0 text-xs text-zinc-500 dark:text-zinc-400">
                    {formatBytes(file.sizeBytes)}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
              A file downloads from the server that holds it, part by part, so nothing is stored
              here twice.
            </p>
          </section>
        ) : null}

        {inline > 0 ? (
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            {inline} inline part{inline === 1 ? '' : 's'} — the pictures inside the body. They are
            drawn in the frame above, and are not listed as files.
          </p>
        ) : null}

        <div className="space-y-1 text-xs text-zinc-500 dark:text-zinc-400">
          <p>
            {body.ok && body.cached
              ? 'Body read from the mirror; it was downloaded the first time this message was opened.'
              : 'Body downloaded just now with BODY.PEEK, which fetches a message without touching a flag of its own.'}
          </p>

          {/*
            What the page's mark-as-read did. A failure is said here rather than in a notice,
            because it is about this message and this pane: "it is still unread" is only useful
            next to the message it is still unread about.
          */}
          {read && !read.ok ? (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
              <span className="font-medium">This message could not be marked read.</span> It is
              still unread in the mailbox. {read.error}
            </p>
          ) : read?.ok && read.changed ? (
            <p>Marked read in the mailbox just now: the flag is set on the server, not only here.</p>
          ) : null}
        </div>
      </div>
    </article>
  );
}
