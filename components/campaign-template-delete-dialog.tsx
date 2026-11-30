'use client';

import { useState, useTransition } from 'react';
import { Trash2 } from 'lucide-react';

import { Dialog } from '@/components/dialog';
import type { CampaignTemplate } from '@/lib/data/campaign-templates';
import { deleteCampaignTemplateAction } from '@/lib/campaign-template-actions';

const dangerButtonClasses =
  'crm-danger-button inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition';
const cancelClasses =
  'rounded-lg border border-zinc-300 px-3 py-1.5 text-sm font-medium text-zinc-700 transition hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-900';
const confirmClasses =
  'rounded-lg border border-red-300 px-3 py-1.5 text-sm font-medium text-red-700 transition hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950';

/**
 * The confirmation for removing a template, as a modal rather than a `window.confirm`.
 *
 * The reassuring half of the message matters more here than the destructive half:
 * deleting a template changes no campaign, because a campaign stores its own copy of the
 * text. Cancel comes first in the DOM, so it is the button `showModal()` focuses.
 */
export function CampaignTemplateDeleteDialog({
  template,
  onDeleted,
}: {
  template: CampaignTemplate;
  /** Called with a one-line summary once the row is gone. */
  onDeleted?: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const close = () => {
    setOpen(false);
    setError(null);
  };

  const remove = () => {
    setError(null);

    startTransition(async () => {
      const result = await deleteCampaignTemplateAction(template.id);

      if (!result.ok) {
        setError(result.error);
        return;
      }

      onDeleted?.(`Deleted ${result.name}. Campaigns written from it are unchanged.`);
      close();
    });
  };

  return (
    <>
      <button type="button" className={dangerButtonClasses} onClick={() => setOpen(true)}>
        <Trash2 aria-hidden="true" size={13} />
        Delete
      </button>

      {open ? (
        <Dialog title={`Delete ${template.name}?`} description="This cannot be undone." onClose={close}>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            The template disappears from the composer&rsquo;s picker. Any campaign already written
            from it keeps its own copy of the subject and body, so nothing is lost from a mail that
            has been sent or is waiting on the send step.
          </p>

          {error ? (
            <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-400">
              {error}
            </p>
          ) : null}

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button type="button" onClick={close} disabled={pending} className={cancelClasses}>
              Cancel
            </button>
            <button type="button" onClick={remove} disabled={pending} className={confirmClasses}>
              {pending ? 'Deleting…' : 'Delete template'}
            </button>
          </div>
        </Dialog>
      ) : null}
    </>
  );
}
