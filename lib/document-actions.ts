'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  cancelDocumentDeletionRequests,
  createDocument,
  deleteDocuments,
  requestDocumentDeletion,
  updateDocument,
  type DocumentInput,
} from '@/lib/data/documents';
import { DOCUMENT_MAX_BYTES, DOCUMENT_MAX_LABEL } from '@/lib/document-file';
import { removeDocumentFile, saveDocumentFile } from '@/lib/document-storage';
import { fromParam, withFrom } from '@/lib/return-to';

/** Shape of the upload/edit form's result, consumed by `useActionState`. */
export type DocumentFormState = {
  error?: string;
  /** Which field the error belongs to, so the form can highlight it. */
  field?: string;
  success?: string;
  /** Echoed back so a rejected submit never loses what was typed. */
  values?: Record<string, string>;
};

/** How a bulk deletion or refusal reports back to the dialog-free buttons. */
export type DocumentBulkResult = { ok: true; message: string } | { ok: false; error: string };

/**
 * Reads the form. Every value is untrusted — Server Actions are reachable by direct POST
 * — so the data layer re-checks the shape.
 *
 * "Does not expire" is a checkbox, which submits nothing when it is cleared, so the
 * echo-back carries `'on'` / `''` and the form reads that rather than a boolean. When it
 * is ticked the expiry field sends `''` regardless of what the disabled input still
 * contained.
 */
function readDocumentForm(formData: FormData): { values: Record<string, string>; input: DocumentInput } {
  const title = String(formData.get('title') ?? '');
  const description = String(formData.get('description') ?? '');
  const expiry = String(formData.get('expiry') ?? '');
  const doesNotExpire = formData.get('doesNotExpire') !== null;

  return {
    values: { title, description, expiry, doesNotExpire: doesNotExpire ? 'on' : '' },
    input: { title, description, expiry: doesNotExpire ? '' : expiry },
  };
}

/**
 * Everything that shows a document has to be refreshed after a change: the documents
 * index, the customer's Documents tab and its badge, the dashboard's two expiry
 * counters, the administrator's review screen, and — when there is one — the document's
 * own record page.
 */
function revalidateDocumentViews(customerIds: string[], documentId: string | null): void {
  revalidatePath('/documents');
  revalidatePath('/dashboard');
  revalidatePath('/documents/to-be-deleted');
  for (const customerId of new Set(customerIds)) revalidatePath(`/customers/${customerId}`);
  if (documentId) revalidatePath(`/documents/${documentId}`);
}

/** Actions are reachable by direct POST, so coerce the argument shape first. */
function toIdList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((id): id is string => typeof id === 'string');
}

/**
 * Uploads one file and records it against the customer.
 *
 * The file is written first and the row second, because a row without its file would be
 * a broken document on the tab, while a file without its row is invisible. The one
 * failure that leaves the second behind — the insert — removes the bytes again before
 * returning, so a rejected upload never leaves an orphan in `private/`.
 */
export async function uploadDocumentAction(
  _previous: DocumentFormState,
  formData: FormData
): Promise<DocumentFormState> {
  const customerId = String(formData.get('customerId') ?? '').trim();
  if (!customerId) return { error: 'Choose the customer this document belongs to.', field: 'customerId' };

  const { values, input } = readDocumentForm(formData);

  // A file input without a chosen file still submits an empty File, so both are checked.
  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0) {
    return { error: 'Choose a file to upload.', field: 'file', values };
  }
  if (file.size > DOCUMENT_MAX_BYTES) {
    return { error: `That file is larger than ${DOCUMENT_MAX_LABEL}.`, field: 'file', values };
  }

  const saved = await saveDocumentFile({ customerId, file });
  if (!saved.ok) return { error: saved.error, field: 'file', values };

  const result = await createDocument({
    ...input,
    customerId,
    storageKey: saved.stored.key,
    originalName: saved.stored.originalName,
    mimeType: saved.stored.mimeType,
    fileSize: saved.stored.size,
  });

  if (!result.ok) {
    // Nothing points at those bytes yet, so they would be orphaned.
    await removeDocumentFile(saved.stored.key);
    return { error: result.error, field: result.field, values };
  }

  revalidateDocumentViews([result.customerId], result.id);

  return { success: `Uploaded ${input.title.trim()}.` };
}

/**
 * Saves the three editable fields, then lands back on the document's record page, where
 * the change and its trail entry are visible. A rejected save stays on the form with
 * what was typed.
 */
export async function updateDocumentAction(
  _previous: DocumentFormState,
  formData: FormData
): Promise<DocumentFormState> {
  const documentId = String(formData.get('documentId') ?? '').trim();
  if (!documentId) return { error: 'Missing document.' };

  const { values, input } = readDocumentForm(formData);
  const result = await updateDocument(documentId, input);

  if (!result.ok) return { error: result.error, field: result.field, values };

  revalidateDocumentViews([result.customerId], documentId);

  // `redirect` throws a control-flow exception, so it stays outside any try/catch.
  // `from` is the list the reader came from — validated, so a crafted form cannot steer
  // the redirect anywhere but one of this app's lists.
  const from = fromParam(String(formData.get('from') ?? ''));
  redirect(withFrom(`/documents/${documentId}?updated=1`, from));
}

/**
 * Marks documents for deletion — available to every signed-in user.
 *
 * The documents leave every screen until an administrator approves or refuses the
 * request on `/documents/to-be-deleted`; a refusal brings them straight back. The whole
 * write lives in the data layer, where a hand-made POST cannot bypass the checks.
 */
export async function requestDocumentDeletionAction(input: {
  ids: string[];
}): Promise<DocumentBulkResult> {
  const result = await requestDocumentDeletion(toIdList(input?.ids));
  if (!result.ok) return { ok: false, error: result.error };

  // Nothing matched: every selected document was already waiting for a decision, or has
  // just gone. Saying "marked 0 documents" would read as a broken button rather than a
  // stale tab, and there is nothing to revalidate.
  if (result.requested === 0) {
    return { ok: false, error: 'Those documents are already waiting for a decision.' };
  }

  revalidateDocumentViews(result.customerIds, null);

  return {
    ok: true,
    message:
      result.requested === 1
        ? 'Marked for deletion. An administrator will review it.'
        : `Marked ${result.requested} documents for deletion. An administrator will review them.`,
  };
}

/** Administrators only: refuse the requests, bringing the documents back into every view. */
export async function cancelDocumentDeletionAction(input: {
  ids: string[];
}): Promise<DocumentBulkResult> {
  const result = await cancelDocumentDeletionRequests(toIdList(input?.ids));
  if (!result.ok) return { ok: false, error: result.error };

  revalidateDocumentViews(result.customerIds, null);

  return {
    ok: true,
    message:
      result.denied === 1
        ? 'Request refused. The document is back.'
        : `Request refused. ${result.denied} documents are back.`,
  };
}

/**
 * Administrators only, and irreversible: the rows and their files are removed for good,
 * and each affected customer's trail records it.
 *
 * The files are unlinked here rather than in the data layer, because `deleteDocuments`
 * returns only once its transaction has committed — see the note on that function.
 */
export async function deleteDocumentsAction(input: { ids: string[] }): Promise<DocumentBulkResult> {
  const result = await deleteDocuments(toIdList(input?.ids));
  if (!result.ok) return { ok: false, error: result.error };

  // The rows are gone; the bytes are now unreachable, so they go too. `removeDocumentFile`
  // is best effort — a file already missing must not fail the deletion.
  for (const key of result.storageKeys) await removeDocumentFile(key);

  revalidateDocumentViews(result.customerIds, null);

  return {
    ok: true,
    message:
      result.deleted === 1
        ? 'Deleted permanently, file and all.'
        : `Deleted ${result.deleted} documents permanently, files and all.`,
  };
}

