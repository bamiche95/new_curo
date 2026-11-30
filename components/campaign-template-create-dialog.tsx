'use client';

import { useCallback, useState } from 'react';
import { Plus } from 'lucide-react';

import { Dialog } from '@/components/dialog';
import {
  CampaignTemplateForm,
  type CampaignTemplateFormValues,
} from '@/components/campaign-template-form';

const EMPTY_TEMPLATE: CampaignTemplateFormValues = {
  name: '',
  subject: '',
  preheader: '',
  htmlBody: '',
  textBody: '',
};

/**
 * "New template" as a modal, not a route.
 *
 * Writing a template is the same job as writing a mail, so it happens in a dialog over
 * the list the reader was looking at — and that list has already been refreshed by the
 * action's revalidation by the time it closes. `opened` doubles as the form's `key`, so
 * every open starts from a clean `useActionState`, with no error or success message left
 * over from the previous attempt.
 */
export function CampaignTemplateCreateDialog() {
  /** 0 = closed; each open bumps the counter so the form starts fresh. */
  const [opened, setOpened] = useState(0);

  const open = useCallback(() => setOpened((count) => count + 1), []);
  const close = useCallback(() => setOpened(0), []);

  return (
    <>
      <button
        type="button"
        onClick={open}
        className="crm-primary-button inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition"
      >
        <Plus aria-hidden="true" size={16} strokeWidth={2.2} />
        New template
      </button>

      {opened > 0 ? (
        <Dialog
          title="New template"
          description="Content only — no audience, so nothing can be sent from here. The composer offers it next time somebody writes a campaign."
          width="xl"
          onClose={close}
        >
          <CampaignTemplateForm
            key={opened}
            mode="create"
            values={EMPTY_TEMPLATE}
            onSuccess={close}
            onCancel={close}
          />
        </Dialog>
      ) : null}
    </>
  );
}
