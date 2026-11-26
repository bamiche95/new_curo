'use client';

import { Mail, Send } from 'lucide-react';
import { useActionState, useState } from 'react';

import { Dialog } from '@/components/dialog';
import { RichTextEditor } from '@/components/rich-text-editor';
import type { QuoteMailContext } from '@/lib/data/quotes';
import { sendQuoteMailAction, type QuoteMailSendState } from '@/lib/quote-mail-actions';

/** Nothing has happened yet, which is what React needs as the initial state. */
const NOTHING_SAID: QuoteMailSendState = { error: null };

const FIELD_CLASS =
  'crm-input-control w-full rounded-lg border px-2.5 py-1.5 text-sm outline-none transition';

/**
 * "Email quote": the quote record's way of sending the document to the customer.
 *
 * The button and the window are one component because the window has nothing of its own to fetch:
 * the record already holds everything it opens with (`getQuoteMailContext`), so a click is a
 * render rather than a request. What it sends is decided by the server action, which is also where
 * the PDF is printed — see `lib/quote-mail-actions` for why the attachment is not built here.
 *
 * The recipient field is a text field with a datalist rather than a picker: the customer's known
 * contacts are offered, and a second address typed after a comma is still a message to send, which
 * is what a person expects from a field that looks like one.
 */
export function EmailQuoteButton({ context }: { context: QuoteMailContext }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="crm-record-secondary inline-flex items-center gap-2 rounded-full border px-3.5 py-2 text-sm font-medium transition"
      >
        <Mail aria-hidden="true" size={14} />
        Email quote
      </button>

      {open ? <EmailQuoteDialog context={context} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function EmailQuoteDialog({
  context,
  onClose,
}: {
  context: QuoteMailContext;
  onClose: () => void;
}) {
  const [state, formAction, pending] = useActionState(sendQuoteMailAction, NOTHING_SAID);
  const [html, setHtml] = useState(context.html);
  const [copiesOpen, setCopiesOpen] = useState(false);

  const listId = `quote-recipients-${context.quoteId}`;
  const initialTo = context.primary ? `${context.primary.name} <${context.primary.email}>` : '';

  return (
    <Dialog
      title={`Email quote${context.quoteNo ? ` ${context.quoteNo}` : ''}`}
      description={`The document goes with it, as a PDF printed from this quote, to ${context.customerName}.`}
      onClose={onClose}
      width="lg"
    >
      <form action={formAction} className="space-y-3">
        <input type="hidden" name="quote" value={context.quoteId} />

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
            You have no mailbox to send from, so this quote cannot be emailed. Ask an administrator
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

          <label htmlFor="quote-to" className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            To
          </label>
          <div className="flex min-w-0 items-center gap-2">
            <input
              id="quote-to"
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
                htmlFor="quote-cc"
                className="text-xs font-medium text-zinc-500 dark:text-zinc-400"
              >
                Cc
              </label>
              <input
                id="quote-cc"
                name="cc"
                type="text"
                autoComplete="off"
                spellCheck={false}
                className={FIELD_CLASS}
              />
            </>
          ) : null}

          <label
            htmlFor="quote-subject"
            className="text-xs font-medium text-zinc-500 dark:text-zinc-400"
          >
            Subject
          </label>
          <input
            id="quote-subject"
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
          The quote itself travels with the message, as a PDF printed from this quote. A copy is
          filed in Sent Items and on the customer&apos;s Emails tab.
        </p>

        <div>
          <span id="quote-body-label" className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            Message
          </span>
          <RichTextEditor
            name="html"
            value={html}
            onChange={setHtml}
            labelId="quote-body-label"
            placeholder="Write your message…"
          />
        </div>

        <input type="hidden" name="mailbox" value={context.mailbox?.id ?? ''} />

        <div className="flex items-center justify-between gap-3 border-t border-zinc-200 pt-3 dark:border-zinc-800">
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            {pending
              ? 'Printing the quote, then sending it…'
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
              {pending ? 'Sending…' : 'Send quote'}
            </button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
