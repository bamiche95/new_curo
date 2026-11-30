'use client';

import { useState } from 'react';
import { Pencil } from 'lucide-react';

import { Dialog } from '@/components/dialog';
import { CampaignTemplateForm } from '@/components/campaign-template-form';
import type { CampaignTemplate } from '@/lib/data/campaign-templates';

const buttonClasses =
  'crm-secondary-button inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition';

/**
 * Edits one template in a modal.
 *
 * The dialog starts from the row's own values, so saving without touching anything is a
 * no-op rather than a wipe. Campaigns already composed from this template keep the text
 * they were saved with — the form's own note says so, because "edit the template" reads
 * like it should change every campaign that used it. The dialog closes itself on save or
 * Cancel; the list behind it has already been refreshed by the action's revalidation.
 */
export function CampaignTemplateEditDialog({
  template,
  onSaved,
}: {
  template: CampaignTemplate;
  /** Called with a one-line summary once the save succeeds. */
  onSaved?: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);

  return (
    <>
      <button type="button" className={buttonClasses} onClick={() => setOpen(true)}>
        <Pencil aria-hidden="true" size={13} />
        Edit
      </button>

      {open ? (
        <Dialog
          title={`Edit ${template.name}`}
          description="Campaigns already written from this template keep the text they were saved with."
          width="xl"
          onClose={close}
        >
          <CampaignTemplateForm
            mode="edit"
            templateId={template.id}
            values={{
              name: template.name,
              subject: template.subject,
              preheader: template.preheader ?? '',
              htmlBody: template.htmlBody,
              textBody: template.textBody ?? '',
            }}
            onSuccess={(message) => {
              onSaved?.(message ?? `Saved ${template.name}.`);
              close();
            }}
            onCancel={close}
          />
        </Dialog>
      ) : null}
    </>
  );
}
