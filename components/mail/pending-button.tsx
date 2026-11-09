'use client';

import { Loader2, Mail, RotateCcw, Trash2 } from 'lucide-react';
import { useFormStatus } from 'react-dom';

/**
 * The submit button behind Delete, Restore and Mark as unread — the only client-side code on the
 * mail screen.
 *
 * It is a client component for one reason: `useFormStatus` is the only way to know that the form
 * it sits in is already in flight, and a button that stays enabled is how a second `MOVE` gets
 * sent for a message that is halfway to Deleted Items. Nothing else here needs JavaScript: with
 * it switched off the form submits normally, the Server Action redirects, and the browser paints
 * the new page.
 *
 * Two shapes, one button. `row` is the small icon that appears when a message row is hovered;
 * `inline` is the labelled version in the reading pane, where there is room to say the word.
 */
export function MailActionButton({
  action,
  subject,
  placement = 'row',
}: {
  action: 'delete' | 'restore' | 'unread';
  /** Only used for the accessible name: "Delete “Invoice 4471”" beats "Delete". */
  subject: string | null;
  placement?: 'row' | 'inline';
}) {
  const { pending } = useFormStatus();

  const verb = action === 'delete' ? 'Delete' : action === 'restore' ? 'Restore' : 'Mark unread';
  const Icon = action === 'delete' ? Trash2 : action === 'restore' ? RotateCcw : Mail;
  const name = subject?.trim();
  // The flag button reads as a verb phrase rather than a verb and an object — "Mark unread
  // “Invoice 4471”" is not English, and a screen reader is the one that has to say it aloud.
  const title =
    action === 'unread'
      ? name
        ? `Mark “${name}” unread`
        : 'Mark unread'
      : name
        ? `${verb} “${name}”`
        : verb;

  const shape =
    placement === 'row'
      ? 'rounded-md p-1.5'
      : 'gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium';

  // Red for the one that takes the message away, green for the one that brings it back, and
  // plain zinc for the flag: neither of those two colours means "still here, just unread".
  const colours =
    action === 'delete'
      ? 'text-zinc-500 hover:bg-red-50 hover:text-red-700 dark:text-zinc-400 dark:hover:bg-red-950/60 dark:hover:text-red-300'
      : action === 'restore'
        ? 'text-zinc-500 hover:bg-emerald-50 hover:text-emerald-700 dark:text-zinc-400 dark:hover:bg-emerald-950/60 dark:hover:text-emerald-300'
        : 'text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100';

  return (
    <button
      type="submit"
      disabled={pending}
      title={pending ? `${verb}…` : title}
      aria-label={title}
      className={`inline-flex items-center justify-center transition disabled:cursor-progress disabled:opacity-60 ${shape} ${colours}`}
    >
      {pending ? (
        <Loader2 aria-hidden="true" size={15} strokeWidth={2} className="animate-spin" />
      ) : (
        <Icon aria-hidden="true" size={15} strokeWidth={1.9} />
      )}
      {placement === 'inline' ? <span>{pending ? `${verb}…` : verb}</span> : null}
    </button>
  );
}
