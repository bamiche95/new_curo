import Link from 'next/link';
import { Forward, Paperclip, Reply, ReplyAll } from 'lucide-react';
import type { ReactNode } from 'react';

import { MailActionButton } from '@/components/mail/pending-button';
import type { MirrorAttachment, MirrorMessage } from '@/lib/data/mail-mirror';
import type { MessageBodyResult } from '@/lib/exchange/mail-body';
import { formatBytes, formatDateTime } from '@/lib/format';
import { deleteMailAction, restoreMailAction } from '@/lib/mail-actions';
import { inlineAttachmentUrl } from '@/lib/mail-inline';
import { mailHref } from '@/lib/mail-links';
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
 * same frame the campaign preview uses. Nothing is marked as read on the server: the body is
 * fetched with `BODY.PEEK`, so opening a message here leaves the mailbox as Outlook left it.
 *
 * The one thing this pane changes is Delete, and it changes it the same way the row button
 * does: a `MOVE` to Deleted Items, with a fourteen-day way back. Restore appears in its place
 * for a message already held there, so the header always offers the one action that applies.
 *
 * Under Delete are Reply, Reply to all and Forward. They change nothing; each one opens the
 * compose window in this pane with the message quoted in it.
 */
export function MailReader({
  message,
  body,
  attachments,
  mailboxId,
  folderPath,
  page,
  search,
}: {
  message: MirrorMessage;
  body: MessageBodyResult;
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
              Under Delete, because they are the three things a person does to a message they
              have just read: answer it, answer everybody, or pass it on. Links and not forms:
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

        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          {body.ok && body.cached
            ? 'Body read from the mirror; it was downloaded the first time this message was opened.'
            : 'Body downloaded just now with BODY.PEEK, so the message stays unread on the server.'}
        </p>
      </div>
    </article>
  );
}
