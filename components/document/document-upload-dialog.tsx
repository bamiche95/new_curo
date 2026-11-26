'use client';

import { useCallback, useState } from 'react';
import { Plus } from 'lucide-react';

import { Dialog } from '@/components/dialog';
import { DocumentForm, type DocumentFormValues } from '@/components/document/document-form';

const EMPTY_DOCUMENT: DocumentFormValues = { title: '', description: '', expiry: '' };

/**
 * "Add document" as a modal, not a route.
 *
 * Filing a document belongs to the customer whose tab the reader is on, and a dialog
 * keeps them there — the tab behind it has already been refreshed by the action's
 * revalidation by the time it closes. `opened` doubles as the form's `key`, so every open
 * starts from a clean `useActionState`, with no error or success message left over from
 * the previous attempt.
 */
export function DocumentUploadDialog({ customerId }: { customerId: string }) {
  /** 0 = closed; each open bumps the counter so the form starts fresh. */
  const [opened, setOpened] = useState(0);

  const open = useCallback(() => setOpened((count) => count + 1), []);
  const close = useCallback(() => setOpened(0), []);

  return (
    <>
      <button
        type="button"
        onClick={open}
        className="crm-record-primary inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition"
      >
        <Plus aria-hidden="true" size={14} strokeWidth={2.2} />
        Add document
      </button>

      {opened > 0 ? (
        <Dialog
          title="Add a document"
          description="The file is stored privately on this server and appears on the customer's Documents tab straight away."
          onClose={close}
          width="lg"
        >
          <DocumentForm
            key={opened}
            mode="create"
            customerId={customerId}
            values={EMPTY_DOCUMENT}
            onSuccess={close}
            onCancel={close}
          />
        </Dialog>
      ) : null}
    </>
  );
}
