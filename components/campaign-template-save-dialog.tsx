'use client';

import { useState } from 'react';
import { BookmarkPlus } from 'lucide-react';

import { Dialog } from '@/components/dialog';
import {
  CampaignTemplateForm,
  type CampaignTemplateFormValues,
} from '@/components/campaign-template-form';

/**
 * "Save as template", from inside the composer.
 *
 * This is the moment a reusable body usually appears: an author has just written the mail
 * they will send to this audience, and the next audience will want the same words. The
 * dialog opens seeded with what is on screen, so nothing is retyped, and asks only for a
 * name — the one thing the composer cannot supply, since the campaign's own name is
 * already taken by the campaign.
 *
 * Saving here writes a template and nothing else: the campaign being composed is not
 * saved, sent or changed, and the dialog says so. `opened` doubles as the form's `key` so
 * every open starts from a clean `useActionState` and from the body as it is now.
 */
export function CampaignTemplateSaveDialog({
  values,
  disabled = false,
}: {
  values: CampaignTemplateFormValues;
  /** Nothing to keep yet — the composer has no body to save. */
  disabled?: boolean;
}) {
  /** 0 = closed; each open bumps the counter so the form is seeded afresh. */
  const [opened, setOpened] = useState(0);

  const close = () => setOpened(0);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpened((count) => count + 1)}
        disabled={disabled}
        title={disabled ? 'Write the email body first.' : undefined}
        className="crm-secondary-button inline-flex items-center gap-2 rounded-lg border px-4 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-60"
      >
        <BookmarkPlus aria-hidden="true" size={15} />
        Save as template
      </button>

      {opened > 0 ? (
        <Dialog
          title="Save these words as a template"
          description="They become a reusable starting point; what you are composing now is untouched."
          width="xl"
          onClose={close}
        >
          <CampaignTemplateForm
            key={opened}
            mode="create"
            values={{ ...values, name: '' }}
            onSuccess={close}
            onCancel={close}
          />
        </Dialog>
      ) : null}
    </>
  );
}
