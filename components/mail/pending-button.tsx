'use client';

import { Loader2, RotateCcw, Trash2 } from 'lucide-react';
import { useFormStatus } from 'react-dom';

/**
 * The submit button behind Delete and Restore — the only client-side code on the mail screen.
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
  action: 'delete' | 'restore';
  /** Only used for the accessible name: "Delete “Invoice 4471”" beats "Delete". */
  subject: string | null;
  placement?: 'row' | 'inline';
}) {
  const { pending } = useFormStatus();

  const deleting = action === 'delete';
  const verb = deleting ? 'Delete' : 'Restore';
  const Icon = deleting ? Trash2 : RotateCcw;
  const title = subject?.trim() ? `${verb} “${subject.trim()}”` : verb;

  const shape =
    placement === 'row'
      ? 'rounded-md p-1.5'
      : 'gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium';

  const colours = deleting
    ? 'text-zinc-500 hover:bg-red-50 hover:text-red-700 dark:text-zinc-400 dark:hover:bg-red-950/60 dark:hover:text-red-300'
    : 'text-zinc-500 hover:bg-emerald-50 hover:text-emerald-700 dark:text-zinc-400 dark:hover:bg-emerald-950/60 dark:hover:text-emerald-300';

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
