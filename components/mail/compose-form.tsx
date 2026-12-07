'use client';

import Link from 'next/link';
import { Loader2, Paperclip, Send } from 'lucide-react';
import { useActionState, useState } from 'react';

import {
  AttachmentDropOverlay,
  AttachmentField,
  useAttachments,
} from '@/components/mail/attachment-field';
import { RichTextEditor } from '@/components/rich-text-editor';
import { sendMailAction, type ComposeState } from '@/lib/mail-actions';
import type { ComposeMode } from '@/lib/mail-compose';
import { formatBytes } from '@/lib/format';
import { mailHref } from '@/lib/mail-links';

/** Nothing has happened yet, which is what React needs as the initial state. */
const NOTHING_SAID: ComposeState = { error: null, note: null };

const FIELD_CLASS =
  'crm-input-control w-full rounded-lg border px-2.5 py-1.5 text-sm outline-none transition';

/** What the window is called, in the words the mode implies. */
function titleOf(mode: ComposeMode): string {
  switch (mode) {
    case 'reply':
      return 'Reply';
    case 'reply-all':
      return 'Reply to all';
    case 'forward':
      return 'Forward';
    default:
      return 'New message';
  }
}

/**
 * The compose window.
 *
 * A client component for three reasons, and no more than three: the body is a `contenteditable`
 * editor, the attachment list has to be rearranged before the form is submitted, and the send
 * button has to know a send is already in flight. Everything else — who the recipients are, what
 * the quote looks like, what `In-Reply-To` will be — is decided on the server, so a crafted POST
 * cannot make it say something else.
 *
 * A failed send does not navigate. `sendMailAction` returns a sentence instead of redirecting, so
 * the draft below stays exactly as it was typed, with the reason above it.
 *
 * Above `lg` the window is a column of the mail screen, beside the list. Below it there is no
 * beside: the form covers the screen (`position: fixed`) until it is closed or sent, because half
 * a window and a keyboard is not a place to write an email. The class string on the form is the
 * whole of that, and everything else in here already answers to the width it is given.
 */
export function ComposeForm({
  mailboxId,
  folderPath,
  page,
  search,
  mode,
  sourceMessageId,
  from,
  to,
  cc,
  bcc,
  subject,
  html: initialHtml,
  showCcBcc,
  originalFiles,
  customerId,
  contactId,
}: {
  mailboxId: string;
  folderPath: string;
  page: number;
  search: string;
  mode: ComposeMode;
  /** The message being answered or forwarded, so the action can quote and thread it. */
  sourceMessageId: string | null;
  /** The mailbox's own address, which is what the message is sent from. */
  from: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  html: string;
  showCcBcc: boolean;
  /** The source message's files, offered on a forward. All of them start ticked. */
  originalFiles: { id: string; filename: string; sizeBytes: number | null }[];
  /**
   * The record this window was opened from. Carried, never shown: the send action files the copy
   * of the message under them (`lib/data/mail-linking`), and nothing a person types here can
   * change it — a wrong id costs a misplaced row, a lost message it cannot cause.
   */
  customerId?: string | null;
  contactId?: string | null;
}) {
  const [state, formAction, pending] = useActionState(sendMailAction, NOTHING_SAID);
  const [html, setHtml] = useState(initialHtml);
  const [copiesOpen, setCopiesOpen] = useState(showCcBcc);
  const attachments = useAttachments({ disabled: pending });

  return (
    <form
      action={formAction}
      {...attachments.dropProps}
      className="crm-panel relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border max-lg:fixed max-lg:inset-0 max-lg:z-40 max-lg:rounded-none"
    >
      <AttachmentDropOverlay show={attachments.dragging} label="Drop files to attach" />
      <input type="hidden" name="mailbox" value={mailboxId} />
      <input type="hidden" name="folder" value={folderPath} />
      <input type="hidden" name="page" value={page} />
      <input type="hidden" name="q" value={search} />
      <input type="hidden" name="mode" value={mode} />
      <input type="hidden" name="sourceMessageId" value={sourceMessageId ?? ''} />
      {/* Which record the copy of this message belongs to, if the window was opened from one. */}
      <input type="hidden" name="customerId" value={customerId ?? ''} />
      <input type="hidden" name="contactId" value={contactId ?? ''} />

      <header className="shrink-0 space-y-2 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
        <div className="flex items-start justify-between gap-3">
          <h2 className="min-w-0 text-base font-semibold text-zinc-900 dark:text-zinc-50">
            {titleOf(mode)}
          </h2>
          <Link
            href={mailHref({ mailboxId, folderPath, search, page })}
            className="shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-zinc-600 transition hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-900"
          >
            Close
          </Link>
        </div>

        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          Sending as {from}. A copy is filed in Sent Items.
        </p>

        {state.error ? (
          <p
            role="alert"
            className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200"
          >
            {state.error}
          </p>
        ) : null}
      </header>


      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
        <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2 text-sm">
          <label htmlFor="compose-to" className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            To
          </label>
          <div className="flex min-w-0 items-center gap-2">
            <input
              id="compose-to"
              name="to"
              type="text"
              defaultValue={to}
              autoComplete="off"
              spellCheck={false}
              placeholder="name@example.com, another@example.com"
              className={FIELD_CLASS}
              required
            />
            <button
              type="button"
              onClick={() => setCopiesOpen((open) => !open)}
              aria-expanded={copiesOpen}
              className="shrink-0 rounded-lg border border-zinc-200 px-2 py-1 text-xs font-medium text-zinc-600 transition hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900"
            >
              Cc/Bcc
            </button>
          </div>

          {copiesOpen ? (
            <>
              <label
                htmlFor="compose-cc"
                className="text-xs font-medium text-zinc-500 dark:text-zinc-400"
              >
                Cc
              </label>
              <input
                id="compose-cc"
                name="cc"
                type="text"
                defaultValue={cc}
                autoComplete="off"
                spellCheck={false}
                className={FIELD_CLASS}
              />

              <label
                htmlFor="compose-bcc"
                className="text-xs font-medium text-zinc-500 dark:text-zinc-400"
              >
                Bcc
              </label>
              <input
                id="compose-bcc"
                name="bcc"
                type="text"
                defaultValue={bcc}
                autoComplete="off"
                spellCheck={false}
                aria-describedby="compose-bcc-note"
                className={FIELD_CLASS}
              />
            </>
          ) : null}

          <label
            htmlFor="compose-subject"
            className="text-xs font-medium text-zinc-500 dark:text-zinc-400"
          >
            Subject
          </label>
          <input
            id="compose-subject"
            name="subject"
            type="text"
            defaultValue={subject}
            className={FIELD_CLASS}
          />
        </div>

        {copiesOpen ? (
          <p id="compose-bcc-note" className="text-xs text-zinc-500 dark:text-zinc-400">
            A Bcc address is delivered to but never written into the message, so the copy in Sent
            Items does not name it either.
          </p>
        ) : null}

        <div>

            <div className="space-y-2">
          {originalFiles.length > 0 ? (
            <fieldset className="rounded-lg border border-zinc-200 px-2.5 py-2 dark:border-zinc-800">
              <legend className="px-1 text-xs font-medium text-zinc-500 dark:text-zinc-400">
                The original message carried {originalFiles.length} file
                {originalFiles.length === 1 ? '' : 's'}
              </legend>
              <ul className="space-y-1">
                {originalFiles.map((file) => (
                  <li key={file.id}>
                    <label className="flex items-center gap-2 text-xs text-zinc-800 dark:text-zinc-200">
                      <input
                        type="checkbox"
                        name="originalAttachment"
                        value={file.id}
                        defaultChecked
                        className="h-3.5 w-3.5 rounded border-zinc-300 dark:border-zinc-700"
                      />
                      <Paperclip aria-hidden="true" size={12} className="shrink-0 text-zinc-400" />
                      <span className="min-w-0 flex-1 truncate">{file.filename}</span>
                      <span className="shrink-0 text-zinc-500 dark:text-zinc-400">
                        {formatBytes(file.sizeBytes)}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                Untick the ones the forward should not carry. Each is read from the server at the
                moment the message is sent.
              </p>
            </fieldset>
          ) : null}

          {/*
            The field owns its own hidden `<input name="attachments">`, so a dropped file and a
            picked one reach the action the same way.
          */}
          <AttachmentField
            files={attachments.files}
            error={attachments.error}
            totalBytes={attachments.totalBytes}
            removeFile={attachments.removeFile}
            inputRef={attachments.inputRef}
            pickFiles={attachments.pickFiles}
            disabled={pending}
          />
        </div>
          <span
            id="compose-body-label"
            className="text-xs font-medium text-zinc-500 dark:text-zinc-400"
          >
            Message
          </span>
          
          <RichTextEditor
            name="html"
            value={html}
            onChange={setHtml}
            labelId="compose-body-label"
            placeholder="Write your message…"
            allowImages
          />
        </div>

      
      </div>

      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-zinc-200 px-4 py-2.5 dark:border-zinc-800">
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          {attachments.files.length > 0
            ? `${attachments.files.length} file${attachments.files.length === 1 ? '' : 's'} attached, ${formatBytes(attachments.totalBytes)}`
            : 'Nothing leaves this screen until Send is pressed.'}
        </p>
        <button
          type="submit"
          disabled={pending}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-emerald-800 disabled:cursor-progress disabled:opacity-60 dark:bg-emerald-800 dark:hover:bg-emerald-700"
        >
          {pending ? (
            <Loader2 aria-hidden="true" size={15} className="animate-spin" />
          ) : (
            <Send aria-hidden="true" size={15} />
          )}
          {pending ? 'Sending…' : 'Send'}
        </button>
      </div>
    </form>
  );
}

