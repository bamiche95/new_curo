'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import type { KeyboardEvent } from 'react';

import { fixRecipientEmailAction } from '@/lib/campaign-actions';

const editorClasses =
  'min-w-0 flex-1 rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm text-zinc-900 outline-none transition focus:border-zinc-500 focus:ring-2 focus:ring-zinc-300 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50 dark:focus:ring-zinc-700';
const buttonClasses =
  'rounded-md border border-zinc-300 px-2 py-1 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800';

/**
 * The "change the address" control on one bounced row.
 *
 * It corrects the *record* — the contact's address, or the customer's when the audience
 * row names no contact — and never resends: the campaign below it is the history of one
 * send, and the point of fixing the address is that the next campaign reaches the person.
 * Which record is written is decided by the Server Action from the audience row's own ids,
 * not from anything this component says.
 *
 * The field opens pre-filled with the address the record holds today, so the common edit is
 * "replace this with the one they gave me" rather than typing a whole address again. Enter
 * saves, Escape cancels, and a rejected address keeps the editor open with the draft intact.
 */
export function CampaignRecipientEmail({
  recipientId,
  recordEmail,
  recordLabel,
}: {
  recipientId: string;
  /** The address the contact or customer has now; null when the record has none. */
  recordEmail: string | null;
  /** What the person on the row is — `contact` or `customer`. */
  recordLabel: string;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(recordEmail ?? '');
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const open = () => {
    setDraft(recordEmail ?? '');
    setError(null);
    setMessage(null);
    setEditing(true);
  };

  const close = () => {
    setEditing(false);
    setError(null);
  };

  const save = () => {
    const submitted = draft.trim();
    if (submitted === (recordEmail ?? '').trim()) {
      close();
      return;
    }

    startTransition(async () => {
      const result = await fixRecipientEmailAction({ recipientId, email: submitted });

      if (!result.ok) {
        setError(result.error);
        return;
      }

      setError(null);
      setMessage(result.message);
      setEditing(false);
      // The row, the campaign's counts and the record's own page all changed.
      router.refresh();
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      save();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  };

  return (
    <div aria-busy={pending} className="flex flex-col gap-1">
      {editing ? (
        <div className="flex items-center gap-1">
          <label htmlFor={`fix-email-${recipientId}`} className="sr-only">
            New address for this {recordLabel}
          </label>
          <input
            id={`fix-email-${recipientId}`}
            autoFocus
            type="email"
            maxLength={255}
            value={draft}
            disabled={pending}
            aria-invalid={error ? true : undefined}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
            className={editorClasses}
          />
          <button
            type="button"
            disabled={pending}
            // Keep focus in the field, otherwise blur would land before the click saves.
            onMouseDown={(event) => event.preventDefault()}
            onClick={save}
            className={buttonClasses}
          >
            {pending ? 'Saving…' : 'Save'}
          </button>
          <button
            type="button"
            disabled={pending}
            onMouseDown={(event) => event.preventDefault()}
            onClick={close}
            className={buttonClasses}
          >
            Cancel
          </button>
        </div>
      ) : (
        <button type="button" onClick={open} className={buttonClasses}>
          Change address
        </button>
      )}

      {error ? (
        <p role="alert" className="text-xs text-red-600 dark:text-red-400">
          {error}
        </p>
      ) : null}

      {message ? (
        <p role="status" className="text-xs text-zinc-600 dark:text-zinc-400">
          {message}
        </p>
      ) : null}
    </div>
  );
}
