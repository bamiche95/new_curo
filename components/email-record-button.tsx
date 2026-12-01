'use client';

import { Mail, Send } from 'lucide-react';
import { useActionState, useState } from 'react';

import { Dialog } from '@/components/dialog';
import {
  AttachmentDropOverlay,
  AttachmentField,
  useAttachments,
} from '@/components/mail/attachment-field';
import { RichTextEditor } from '@/components/rich-text-editor';
import type { RecordMailContext } from '@/lib/data/types';
import { formatBytes } from '@/lib/format';
import { sendRecordMailAction, type RecordMailSendState } from '@/lib/record-mail-actions';

/** Nothing has happened yet, which is what React needs as the initial state. */
const NOTHING_SAID: RecordMailSendState = { error: null };

const FIELD_CLASS =
  'crm-input-control w-full rounded-lg border px-2.5 py-1.5 text-sm outline-none transition';

/**
 * "Email": a customer's or a contact's own way of writing to them.
 *
 * The button and the window are one component because the window has nothing of its own to fetch:
 * the record already holds everything it opens with (`getCustomerMailContext` /
 * `getContactMailContext`), so a click is a render rather than a request. What it sends is decided
 * by the server action, which is also where the copy is filed against the record.
 *
 * The recipient field is a text field with a datalist rather than a picker: the customer's known
 * contacts are offered, and a second address typed after a comma is still a message to send, which
 * is what a person expects from a field that looks like one.
 */
export function EmailRecordButton({
  context,
  from = '',
  tab = '',
}: {
  context: RecordMailContext;
  /** The list the record was opened from, so the send can come back to it. */
  from?: string;
  /** The tab the record was on, so the send can come back to it. */
  tab?: string;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="crm-record-secondary inline-flex items-center gap-2 rounded-full border px-3.5 py-2 text-sm font-medium transition"
      >
        <Mail aria-hidden="true" size={15} strokeWidth={1.9} />
        Email
      </button>

      {open ? (
        <EmailRecordDialog context={context} from={from} tab={tab} onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}

function EmailRecordDialog({
  context,
  from,
  tab,
  onClose,
}: {
  context: RecordMailContext;
  from: string;
  tab: string;
  onClose: () => void;
}) {
  const [state, formAction, pending] = useActionState(sendRecordMailAction, NOTHING_SAID);
  const [html, setHtml] = useState(context.html);
  const [copiesOpen, setCopiesOpen] = useState(false);
  const attachments = useAttachments({ disabled: pending });

  const listId = `record-recipients-${context.contactId ?? context.customerId}`;
  const initialTo = context.primary ? `${context.primary.name} <${context.primary.email}>` : '';

  return (
    <Dialog
      title={`Email ${context.recordName}`}
      description={`The message goes from your own mailbox, and the copy is filed on ${context.customerName}'s Emails tab.`}
      onClose={onClose}
      width="lg"
      // The whole dialog takes the drop, not just the form: the padding either side of the fields
      // is where a hand actually lets go.
      dropProps={attachments.dropProps}
    >
      <form action={formAction} className="relative space-y-3">
        <AttachmentDropOverlay show={attachments.dragging} label="Drop files to attach" />

        <input type="hidden" name="customer" value={context.customerId} />
        {context.contactId ? (
          <input type="hidden" name="contact" value={context.contactId} />
        ) : null}
        {from ? <input type="hidden" name="from" value={from} /> : null}
        {tab ? <input type="hidden" name="tab" value={tab} /> : null}

        {state.error ? (
          <p
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200"
          >
            {state.error}
          </p>
        ) : null}

        {context.mailbox === null ? (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
            You have no mailbox to send from, so this record cannot be emailed. Ask an administrator
            to give you one.
          </p>
        ) : null}

        <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2 text-sm">
          <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">From</span>
          <p className="min-w-0 truncate text-zinc-800 dark:text-zinc-200">
            {context.mailbox ? (
              <>
                <span className="font-medium">{context.mailbox.name}</span>
                <span className="ml-2 text-zinc-500 dark:text-zinc-400">{context.mailbox.email}</span>
              </>
            ) : (
              <span className="text-zinc-500 dark:text-zinc-400">No mailbox</span>
            )}
          </p>

          <label
            htmlFor="record-to"
            className="text-xs font-medium text-zinc-500 dark:text-zinc-400"
          >
            To
          </label>
          <div className="flex min-w-0 items-center gap-2">
            <input
              id="record-to"
              name="to"
              type="text"
              defaultValue={initialTo}
              list={listId}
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
              Cc
            </button>
          </div>

          {copiesOpen ? (
            <>
              <label
                htmlFor="record-cc"
                className="text-xs font-medium text-zinc-500 dark:text-zinc-400"
              >
                Cc
              </label>
              <input
                id="record-cc"
                name="cc"
                type="text"
                autoComplete="off"
                spellCheck={false}
                className={FIELD_CLASS}
              />
            </>
          ) : null}

          <label
            htmlFor="record-subject"
            className="text-xs font-medium text-zinc-500 dark:text-zinc-400"
          >
            Subject
          </label>
          <input
            id="record-subject"
            name="subject"
            type="text"
            defaultValue={context.subject}
            className={FIELD_CLASS}
          />
        </div>

        <datalist id={listId}>
          {context.recipients.map((recipient) => (
            <option key={`${recipient.id ?? 'account'}-${recipient.email}`} value={recipient.email}>
              {recipient.name}
            </option>
          ))}
        </datalist>

        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          A copy is filed in Sent Items and on {context.customerName}&apos;s Emails tab
          {context.contactId ? ', and on this contact’s card.' : '.'}
        </p>

        <AttachmentField
          files={attachments.files}
          error={attachments.error}
          totalBytes={attachments.totalBytes}
          removeFile={attachments.removeFile}
          inputRef={attachments.inputRef}
          pickFiles={attachments.pickFiles}
          disabled={pending}
        />

        <div>
          <span
            id="record-body-label"
            className="text-xs font-medium text-zinc-500 dark:text-zinc-400"
          >
            Message
          </span>
          <RichTextEditor
            name="html"
            value={html}
            onChange={setHtml}
            labelId="record-body-label"
            placeholder="Write your message…"
          />
        </div>

        <input type="hidden" name="mailbox" value={context.mailbox?.id ?? ''} />

        <div className="flex items-center justify-between gap-3 border-t border-zinc-200 pt-3 dark:border-zinc-800">
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            {pending
              ? 'Sending the message…'
              : attachments.files.length > 0
                ? `${attachments.files.length} file${attachments.files.length === 1 ? '' : 's'} attached, ${formatBytes(attachments.totalBytes)}`
                : 'Nothing leaves this screen until Send is pressed.'}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={pending}
              className="crm-secondary-button rounded-lg border px-3 py-1.5 text-sm font-medium transition disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={pending || context.mailbox === null}
              className="crm-primary-button inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-semibold transition disabled:cursor-progress disabled:opacity-60"
            >
              <Send aria-hidden="true" size={14} />
              {pending ? 'Sending…' : 'Send email'}
            </button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
