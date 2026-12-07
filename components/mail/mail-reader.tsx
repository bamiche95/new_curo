import Link from 'next/link';
import {
  ArrowLeft,
  ChevronDown,
  Download,
  Folder,
  Forward,
  Paperclip,
  Reply,
  ReplyAll,
} from 'lucide-react';
import type { ReactNode } from 'react';

import { MailActionButton } from '@/components/mail/pending-button';
import type { MirrorAttachment, MirrorMessage } from '@/lib/data/mail-mirror';
import type { MessageBodyResult } from '@/lib/exchange/mail-body';
import { formatBytes, formatDateTime } from '@/lib/format';
import { deleteMailAction, markUnreadMailAction, restoreMailAction } from '@/lib/mail-actions';
import { pointInlineImagesAtUrls } from '@/lib/mail-compose';
import { inlineAttachmentUrl } from '@/lib/mail-inline';
import { mailHref } from '@/lib/mail-links';
import type { ReadFlagResult } from '@/lib/mail-read';
import { holdEndsAtLabel } from '@/lib/mail-retention';

/**
 * Styling for a body that is a fragment. Mail written by a client almost always is one — the
 * envelope lives in the message, not in a `<body>` tag — and a frame with no styling of its own
 * would show it in Times New Roman on white in the middle of a dark screen.
 */
const FRAME_STYLE = `html,body{margin:0;padding:0}body{padding:24px 28px;font:14.5px/1.65 system-ui,-apple-system,"Segoe UI",Inter,sans-serif;color:#18181b;overflow-wrap:anywhere;-webkit-font-smoothing:antialiased}img{max-width:100%;height:auto;border-radius:6px}table{max-width:100%}a{color:#047857}blockquote{margin:12px 0;padding-left:14px;border-left:3px solid #e4e4e7;color:#52525b}`;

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
 * the message; a browser has no idea what it means, so the src has to be replaced with a URL this
 * application serves — and signed, because the frame's requests carry no cookie
 * (`lib/mail-inline` explains why).
 *
 * Which spelling of a Content-ID matches which reference is decided in `lib/mail-cid`, because the
 * compose window has to make the same decision about the same body, and the send action has to
 * undo it. A reference that matches nothing is left exactly as it was.
 */
function withInlineImages(html: string, attachments: MirrorAttachment[]): string {
  const inline = attachments.flatMap((attachment) => {
    const contentId = attachment.contentId?.trim();
    return contentId ? [{ contentId, url: inlineAttachmentUrl(attachment.id) }] : [];
  });

  if (inline.length === 0) return html;
  return pointInlineImagesAtUrls(html, inline);
}

/** `Name <address>`, or whichever half exists. */
function address(name: string | null, email: string | null): string {
  const cleanName = name?.trim();
  const cleanEmail = email?.trim();
  if (cleanName && cleanEmail) return `${cleanName} <${cleanEmail}>`;
  return cleanName || cleanEmail || '—';
}

/** One or two capital letters for the avatar: first and last word of a name, or the address's first letter. */
function initials(name: string | null, email: string | null): string {
  const source = name?.trim() || email?.trim() || '?';
  const words = source.replace(/[<>"]/g, '').split(/[\s@._-]+/).filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0].slice(0, 1).toUpperCase();
  return `${words[0].slice(0, 1)}${words[words.length - 1].slice(0, 1)}`.toUpperCase();
}

/**
 * Avatar colours. Full class strings, so Tailwind can see them; the pick is a hash of the
 * sender, so one person is the same colour in every message.
 */
const AVATAR_TONES = [
  'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
  'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300',
  'bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300',
  'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300',
  'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300',
  'bg-teal-100 text-teal-700 dark:bg-teal-950 dark:text-teal-300',
  'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300',
  'bg-fuchsia-100 text-fuchsia-700 dark:bg-fuchsia-950 dark:text-fuchsia-300',
];

function avatarTone(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}

/** The extension of a file name, upper-cased and short enough for a badge. */
function extensionOf(filename: string | null | undefined): string {
  const match = filename?.trim().match(/\.([a-z0-9]{1,5})$/i);
  return match ? match[1].toUpperCase() : 'FILE';
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="text-right font-medium text-zinc-400 dark:text-zinc-500">{label}</dt>
      <dd className="min-w-0 break-words text-zinc-700 dark:text-zinc-300">{value}</dd>
    </>
  );
}

/**
 * One of the three links in the toolbar: Reply, Reply to all, Forward.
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
      className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-zinc-600 transition hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 dark:text-zinc-400 dark:hover:bg-zinc-800/80 dark:hover:text-zinc-50"
    >
      {icon}
      <span className="hidden sm:inline">{label}</span>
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
 * there, and Mark as unread clears the flag that opening it set. Beside them are Reply, Reply to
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

  const senderName = message.fromName?.trim() || message.fromEmail?.trim() || 'Unknown sender';
  const senderEmail = message.fromName?.trim() ? message.fromEmail?.trim() : null;
  const avatarSeed = message.fromEmail?.trim() || message.fromName?.trim() || '?';

  return (
    <article className="crm-panel flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-zinc-200/80 shadow-sm dark:border-zinc-800">
      <header className="shrink-0 border-b border-zinc-200/80 dark:border-zinc-800">
        {/* Toolbar: where the message lives on the left, what can be done to it on the right. */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-100 bg-zinc-50/60 px-4 py-2 dark:border-zinc-800/70 dark:bg-zinc-900/40">
          <div className="flex min-w-0 items-center gap-2">
            {/*
              Below `lg` an open message folds the list away (`hiddenOnPhone` in
              `mail-message-list.tsx`), so the way back to it has to be here. The link drops
              `?message=`, which is the same href the row was visited from, so the folder, the
              search and the page are exactly where they were left. Above `lg` the list is still
              on screen and this is not drawn.
            */}
            <Link
              href={mailHref({ mailboxId, folderPath, search, page })}
              className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-xs font-medium text-zinc-600 transition hover:bg-zinc-200/70 lg:hidden dark:text-zinc-300 dark:hover:bg-zinc-700/60"
            >
              <ArrowLeft aria-hidden="true" size={12} strokeWidth={2.2} />
              Back
            </Link>

            <span className="inline-flex min-w-0 items-center gap-1.5 rounded-full bg-zinc-100 px-2.5 py-1 text-xs font-medium text-zinc-600 dark:bg-zinc-800/80 dark:text-zinc-300">
              <Folder aria-hidden="true" size={12} strokeWidth={2} className="shrink-0" />
              <span className="truncate">{message.folderPath}</span>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {/*
              Under a single toolbar, because they are the things a person does to a message
              they have just read: answer it, answer everybody, or pass it on. Links and not
              forms: each one only opens a compose window seeded from this message, and nothing
              is changed on the server until Send is pressed there.
            */}
            <ReplyLink
              href={mailHref({ mailboxId, folderPath, search, page, messageId: message.id, compose: 'reply' })}
              label="Reply"
              icon={<Reply aria-hidden="true" size={15} strokeWidth={1.9} />}
              subject={message.subject}
            />
            <ReplyLink
              href={mailHref({ mailboxId, folderPath, search, page, messageId: message.id, compose: 'reply-all' })}
              label="Reply all"
              icon={<ReplyAll aria-hidden="true" size={15} strokeWidth={1.9} />}
              subject={message.subject}
            />
            <ReplyLink
              href={mailHref({ mailboxId, folderPath, search, page, messageId: message.id, compose: 'forward' })}
              label="Forward"
              icon={<Forward aria-hidden="true" size={15} strokeWidth={1.9} />}
              subject={message.subject}
            />

            <span aria-hidden="true" className="mx-1 h-5 w-px bg-zinc-200 dark:bg-zinc-700" />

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
          </div>
        </div>

        <div className="space-y-4 px-5 pb-4 pt-4">
          <h2 className="text-xl font-semibold leading-snug tracking-tight text-zinc-900 dark:text-zinc-50">
            {message.subject?.trim() || '(no subject)'}
          </h2>

          {/* Sender row: avatar, who it is from, and when. The full envelope folds away below. */}
          <div className="flex items-start gap-3">
            <div
              aria-hidden="true"
              className={`flex h-10 w-10 shrink-0 select-none items-center justify-center rounded-full text-sm font-semibold ${avatarTone(avatarSeed)}`}
            >
              {initials(message.fromName, message.fromEmail)}
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <p className="min-w-0 truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {senderName}
                  {senderEmail ? (
                    <span className="ml-2 text-xs font-normal text-zinc-500 dark:text-zinc-400">
                      &lt;{senderEmail}&gt;
                    </span>
                  ) : null}
                </p>
                <time className="shrink-0 text-xs text-zinc-500 dark:text-zinc-400">
                  {formatDateTime(message.sentAt ?? message.internalAt)}
                </time>
              </div>

              <details className="group mt-0.5">
                <summary className="flex cursor-pointer list-none items-center gap-1 text-xs text-zinc-500 transition hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200 [&::-webkit-details-marker]:hidden">
                  <span className="truncate">to {message.toEmails?.trim() || '—'}</span>
                  <ChevronDown
                    aria-hidden="true"
                    size={13}
                    className="shrink-0 transition-transform group-open:rotate-180"
                  />
                  <span className="sr-only">Show message details</span>
                </summary>

                <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-xl border border-zinc-200/80 bg-zinc-50/70 px-3 py-2.5 text-xs dark:border-zinc-800 dark:bg-zinc-900/50">
                  <Field label="From" value={address(message.fromName, message.fromEmail)} />
                  <Field label="To" value={message.toEmails?.trim() || '—'} />
                  {message.ccEmails?.trim() ? <Field label="Cc" value={message.ccEmails} /> : null}
                  <Field label="Date" value={formatDateTime(message.sentAt ?? message.internalAt)} />
                  <Field label="Folder" value={message.folderPath} />
                </dl>
              </details>
            </div>
          </div>

          {held && message.deletedAt ? (
            <p className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs leading-relaxed text-amber-900 dark:border-amber-900/70 dark:bg-amber-950/60 dark:text-amber-200">
              Deleted {formatDateTime(message.deletedAt)} and held in Deleted Items —{' '}
              {holdEndsAtLabel(message.deletedAt)}. Emptying Deleted Items in Outlook removes it for
              good, and this screen stops offering it.
            </p>
          ) : null}

          {files.length > 0 ? (
            <section aria-label="Attachments">
              <h3 className="mb-2 flex items-center gap-1.5 text-xs font-medium text-zinc-500 dark:text-zinc-400">
                <Paperclip aria-hidden="true" size={13} />
                {files.length} attachment{files.length === 1 ? '' : 's'}
              </h3>
              <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                {files.map((file) => {
                  const filename = file.filename?.trim() || 'Unnamed part';
                  return (
                    <li key={file.id} className="min-w-0">
                      <a
                        href={`/api/mail/attachments/${file.id}`}
                        title={`Download ${filename}`}
                        className="group flex items-center gap-3 rounded-xl border border-zinc-200 bg-white px-3 py-2 transition hover:border-emerald-300 hover:bg-emerald-50/50 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 dark:border-zinc-800 dark:bg-zinc-900/60 dark:hover:border-emerald-800 dark:hover:bg-emerald-950/30"
                      >
                        <span
                          aria-hidden="true"
                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-zinc-100 text-[10px] font-bold tracking-wide text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
                        >
                          {extensionOf(file.filename)}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-zinc-800 dark:text-zinc-100">
                            {filename}
                          </span>
                          <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                            {formatBytes(file.sizeBytes)}
                          </span>
                        </span>
                        <Download
                          aria-hidden="true"
                          size={15}
                          className="shrink-0 text-zinc-400 transition group-hover:text-emerald-600 dark:group-hover:text-emerald-400"
                        />
                      </a>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </div>
      </header>

      <div className="min-h-0 flex-1 space-y-4  bg-zinc-50/40 p-4 dark:bg-transparent">
        {body.ok ? (
          body.body.html ? (
            <iframe
              title="Message body"
              sandbox=""
              srcDoc={frameDocument(withInlineImages(body.body.html, attachments))}
              className="h-[70vh] min-h-80 w-full rounded-xl border border-zinc-200 bg-white shadow-sm dark:border-zinc-800"
            />
          ) : body.body.text ? (
            <pre className="whitespace-pre-wrap break-words rounded-xl border border-zinc-200 bg-white p-5 font-sans text-sm leading-relaxed text-zinc-800 shadow-sm dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-200">
              {body.body.text}
            </pre>
          ) : (
            <p className="rounded-xl border border-dashed border-zinc-300 px-4 py-6 text-center text-sm text-zinc-600 dark:border-zinc-700 dark:text-zinc-400">
              This message has no readable text of its own — it is most likely a file mailed on its
              own. The envelope above and the attachment list are all the server sent.
            </p>
          )
        ) : (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900/70 dark:bg-amber-950/60 dark:text-amber-200">
            <p className="font-medium">The body could not be downloaded.</p>
            <p className="mt-1">{body.error}</p>
            {message.snippet ? (
              <p className="mt-2 text-xs">
                What the mirror has of it: <span className="italic">{message.snippet}</span>
              </p>
            ) : null}
          </div>
        )}

        {inline > 0 ? (
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            {inline} inline part{inline === 1 ? '' : 's'} — the pictures inside the body. They are
            drawn in the frame above, and are not listed as files.
          </p>
        ) : null}

        <div className="space-y-2 text-xs text-zinc-400 dark:text-zinc-500">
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
            <p className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-amber-900 dark:border-amber-900/70 dark:bg-amber-950/60 dark:text-amber-200">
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