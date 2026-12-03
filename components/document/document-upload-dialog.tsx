'use client';

import { useCallback, useState } from 'react';
import { Plus } from 'lucide-react';

import { Dialog } from '@/components/dialog';
import { DocumentForm, type DocumentFormValues } from '@/components/document/document-form';

/**
 * The dialog itself: the form, in a modal, for a customer's tab or for the documents
 * index.
 *
 * Kept apart from the button below because the index also opens it from a *drop* — a file
 * dragged onto the page arrives here already chosen, with a title taken from its name —
 * and both ways in must produce exactly the same dialog.
 */
export function DocumentUploadModal({
  customerId,
  initialFile,
  initialTitle,
  onClose,
}: {
  /** The customer the document is filed under, when the page already knows one. */
  customerId?: string;
  /** A file dropped before the dialog opened, already chosen in the form. */
  initialFile?: File | null;
  /** The title that file suggests, shown in the title field. */
  initialTitle?: string;
  onClose: () => void;
}) {
  const values: DocumentFormValues = { title: initialTitle ?? '', description: '', expiry: '' };

  return (
    <Dialog
      title="Add a document"
      description={
        customerId
          ? "The file is stored privately on this server and appears on the customer's Documents tab straight away."
          : 'The file is stored privately on this server and appears on the customer you choose, straight away.'
      }
      onClose={onClose}
      width="lg"
    >
      <DocumentForm
        mode="create"
        customerId={customerId}
        // Without a customer the form asks for one: a document always belongs to somebody.
        pickCustomer={!customerId}
        initialFile={initialFile}
        values={values}
        onSuccess={onClose}
        onCancel={onClose}
      />
    </Dialog>
  );
}

/**
 * "Add document" as a modal, not a route.
 *
 * Filing a document belongs to the customer whose tab the reader is on, and a dialog
 * keeps them there — the tab behind it has already been refreshed by the action's
 * revalidation by the time it closes. `opened` doubles as the modal's `key`, so every open
 * starts from a clean `useActionState`, with no error or success message left over from
 * the previous attempt.
 */
export function DocumentUploadDialog({
  customerId,
  label = 'Add document',
  className = 'crm-record-primary inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition',
}: {
  /** Omit it on a screen with no customer in view — the form will ask for one. */
  customerId?: string;
  /** What the button says, e.g. "Upload document" on the documents index. */
  label?: string;
  /** The button's own styling, so the same dialog can be a page's primary action. */
  className?: string;
}) {
  /** 0 = closed; each open bumps the counter so the form starts fresh. */
  const [opened, setOpened] = useState(0);

  const open = useCallback(() => setOpened((count) => count + 1), []);
  const close = useCallback(() => setOpened(0), []);

  return (
    <>
      <button type="button" onClick={open} className={className}>
        <Plus aria-hidden="true" size={14} strokeWidth={2.2} />
        {label}
      </button>

      {opened > 0 ? <DocumentUploadModal key={opened} customerId={customerId} onClose={close} /> : null}
    </>
  );
}
