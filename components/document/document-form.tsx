'use client';

import { useActionState, useEffect, useRef, useState } from 'react';

import { useDocumentDrop } from '@/components/document/document-drop';
import { CustomerPicker } from '@/components/customer-picker';
import { uploadDocumentAction, updateDocumentAction, type DocumentFormState } from '@/lib/document-actions';
import {
  DOCUMENT_ACCEPT,
  DOCUMENT_EXTENSION_LIST,
  DOCUMENT_MAX_BYTES,
  DOCUMENT_MAX_LABEL,
  documentTitleFromFile,
} from '@/lib/document-file';
import { formatBytes } from '@/lib/format';

const initialState: DocumentFormState = {};

const labelClasses = 'block text-sm font-medium text-zinc-700 dark:text-zinc-300';
const hintClasses = 'mt-1 text-xs text-zinc-500 dark:text-zinc-400';
const inputClasses = 'crm-input-control mt-1 w-full rounded-lg border px-3 py-2 text-sm outline-none transition';
const errorInputClasses = 'border-red-400 dark:border-red-700';

/** The sentence an oversized file gets — before it is sent, not after. */
function tooLarge(bytes: number): string {
  return `That file is larger than ${DOCUMENT_MAX_LABEL} (${formatBytes(bytes)}).`;
}

/** What the form starts from: a new document, or the one being edited. */
export type DocumentFormValues = {
  title: string;
  description: string;
  /** A `datetime-local` value (`YYYY-MM-DDThh:mm`), or `''` for "does not expire". */
  expiry: string;
};

/**
 * The add/edit form for one customer document.
 *
 * One form serves both jobs, so the three fields, the validation feedback and the
 * expiry rule can never drift apart. The difference is the file: creating requires one
 * (the form asks for it), editing shows the one already stored and does not offer to
 * replace it — a different file is a different document, and keeping the stored key
 * stable is what makes a link to the file keep serving the file it named.
 *
 * `maxLength` and `accept` mirror what the server enforces; they are hints for the
 * reader, not the check. The real ones are in `lib/document-storage.ts` and
 * `lib/data/documents.ts`, because a Server Action is reachable by direct POST.
 */
export function DocumentForm({
  mode,
  customerId,
  documentId,
  values,
  file,
  initialFile,
  pickCustomer = false,
  from = '',
  onSuccess,
  onCancel,
}: {
  mode: 'create' | 'edit';
  /** Create mode: the customer the document is filed under. */
  customerId?: string;
  /** Edit mode: the document being changed. */
  documentId?: string;
  values: DocumentFormValues;
  /** Edit mode: the file already attached, shown read-only. */
  file?: { name: string | null; size: number | null; mimeType: string | null };
  /**
   * Create mode: a file that is already chosen — dropped on the page before the dialog
   * opened. It is written into the file input, so it submits exactly like a picked one.
   */
  initialFile?: File | null;
  /**
   * Create mode without a customer (the documents index): ask for one. A document is
   * always filed against an account, so the picker is part of the form rather than
   * something the caller arranges.
   */
  pickCustomer?: boolean;
  /** The list the reader came from, so the save lands back on the right page. */
  from?: string;
  /** Called once the upload succeeded — the dialog closes itself with this. */
  onSuccess?: () => void;
  /** The dialog's Cancel button. Omitted on the record page's edit form. */
  onCancel?: () => void;
}) {
  const formAction = mode === 'create' ? uploadDocumentAction : updateDocumentAction;
  const [state, action, pending] = useActionState<DocumentFormState, FormData>(formAction, initialState);

  // "Does not expire" starts ticked for a document without one, which is the common case.
  const [neverExpires, setNeverExpires] = useState(values.expiry === '');

  // An oversized file is refused here, before it is sent. The server refuses it too, but
  // only after the whole body has crossed the wire — and a file above the framework's own
  // body limit (`next.config.ts`) never reaches the action at all, so the reader would see
  // Next's raw 413 instead of a sentence they can act on. Picking a file re-evaluates this,
  // which is also how the message clears.
  const [fileError, setFileError] = useState<string | null>(
    initialFile && initialFile.size > DOCUMENT_MAX_BYTES ? tooLarge(initialFile.size) : null
  );

  // A rejected submit echoes what was typed; a cleared checkbox submits nothing at all,
  // so only the three text values come back and `neverExpires` keeps the reader's toggle.
  const title = state.values?.title ?? values.title;
  const description = state.values?.description ?? values.description;
  const expiry = state.values?.expiry ?? values.expiry;

  /**
   * A title derived from a dropped file has to reach an uncontrolled field, so the field
   * is re-drawn with a new `key` and a new starting value. The ref reads what is actually
   * typed — the field is never controlled, so a rejected submit still echoes the reader's
   * text back through `state.values`.
   */
  const [titleSeed, setTitleSeed] = useState({ title, nonce: 0 });
  const titleRef = useRef<HTMLInputElement>(null);

  /** The file input, and the last file put into it, for the size hint beside it. */
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState<{ name: string; size: number } | null>(
    initialFile ? { name: initialFile.name, size: initialFile.size } : null
  );

  /** Names the document from its file, but only when the reader has not named it. */
  const adoptTitle = (picked: File) => {
    if ((titleRef.current?.value.trim() ?? '') !== '') return;
    setTitleSeed((seed) => ({ title: documentTitleFromFile(picked.name), nonce: seed.nonce + 1 }));
  };

  /**
   * Puts one dropped file into the input, which is the only way a `FileList` can be
   * written to (`input.files` cannot be edited in place, but it can be replaced). The
   * submit path is unchanged: the form still posts a plain `file` field.
   */
  const acceptFile = (dropped: File) => {
    const input = fileInputRef.current;
    if (!input) return;

    const carried = new DataTransfer();
    carried.items.add(dropped);
    input.files = carried.files;

    setChosen({ name: dropped.name, size: dropped.size });
    setFileError(dropped.size > DOCUMENT_MAX_BYTES ? tooLarge(dropped.size) : null);
    adoptTitle(dropped);
  };

  const { dragging, dropProps } = useDocumentDrop(acceptFile, { enabled: mode === 'create' });

  // A file dropped on the page before this dialog opened is already the choice: it goes
  // into the input once, so the reader sees it and cancelling or submitting behaves the
  // same as if they had picked it.
  useEffect(() => {
    const input = fileInputRef.current;
    if (!initialFile || !input) return;

    const carried = new DataTransfer();
    carried.items.add(initialFile);
    input.files = carried.files;
  }, [initialFile]);

  // A successful save is the dialog's cue to close; the list behind it has already been
  // refreshed by the action's revalidation. The edit form redirects instead, so this is
  // the create path.
  useEffect(() => {
    if (state.success) onSuccess?.();
  }, [state.success, onSuccess]);

  return (
    <form action={action} className="space-y-6">
      {customerId ? (
        <input type="hidden" name="customerId" value={customerId} />
      ) : pickCustomer ? (
        // The picker carries the value in its own hidden `customerId` field, so the form
        // posts the same thing it does from a customer's tab.
        <div>
          <label className={labelClasses} htmlFor="customerId">
            Customer
            <span className="text-red-600 dark:text-red-400"> *</span>
          </label>
          <CustomerPicker initial={null} invalid={state.field === 'customerId'} />
          <p className={hintClasses}>
            The file is filed under this account and appears on its Documents tab straight away.
          </p>
        </div>
      ) : null}
      {documentId ? <input type="hidden" name="documentId" value={documentId} /> : null}
      {from ? <input type="hidden" name="from" value={from} /> : null}

      {state.error ? (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300"
        >
          {state.error}
        </p>
      ) : null}

      {state.success ? (
        <p className="rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-700 dark:border-green-900 dark:bg-green-950 dark:text-green-300">
          {state.success}
        </p>
      ) : null}

      {mode === 'create' ? (
        <div>
          <label className={labelClasses} htmlFor="file">
            File
            <span className="text-red-600 dark:text-red-400"> *</span>
          </label>
          {/* The whole field takes a drop. A dropped file is written into the input
              below, so what submits is exactly what the browser would have submitted. */}
          <div
            {...dropProps}
            className={`mt-1 rounded-lg border-2 border-dashed px-3 py-3 transition ${
              dragging
                ? 'border-emerald-500 bg-emerald-50 dark:border-emerald-600 dark:bg-emerald-950/50'
                : 'border-zinc-300 dark:border-zinc-700'
            }`}
          >
            <input
              ref={fileInputRef}
              id="file"
              name="file"
              type="file"
              accept={DOCUMENT_ACCEPT}
              required
              onChange={(event) => {
                const picked = event.target.files?.[0] ?? null;
                setChosen(picked ? { name: picked.name, size: picked.size } : null);
                setFileError(picked && picked.size > DOCUMENT_MAX_BYTES ? tooLarge(picked.size) : null);
                if (picked) adoptTitle(picked);
              }}
              aria-invalid={state.field === 'file' || fileError ? true : undefined}
              className={`block w-full text-sm text-zinc-700 file:mr-3 file:rounded-lg file:border file:border-zinc-300 file:bg-white file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-zinc-700 dark:text-zinc-300 dark:file:border-zinc-700 dark:file:bg-zinc-900 dark:file:text-zinc-200 ${
                state.field === 'file' || fileError ? errorInputClasses : ''
              }`}
            />
            <p className={hintClasses}>
              {dragging
                ? 'Let go to use this file.'
                : `Drop a file here, or use the button above. Up to ${DOCUMENT_MAX_LABEL}.`}
            </p>
          </div>
          {chosen ? (
            <p className="mt-1 text-xs font-medium text-zinc-600 dark:text-zinc-300">
              {chosen.name} · {formatBytes(chosen.size)}
            </p>
          ) : null}
          {fileError ? (
            <p role="alert" className="mt-1 text-xs font-medium text-red-600 dark:text-red-400">
              {fileError}
            </p>
          ) : null}
          <p className={hintClasses}>
            {DOCUMENT_EXTENSION_LIST}. The file is stored privately and is only served to people who can
            see this customer.
          </p>
        </div>
      ) : file ? (
        <div className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm dark:border-zinc-800 dark:bg-zinc-900">
          <p className="font-medium text-zinc-900 dark:text-zinc-100">{file.name ?? 'Stored file'}</p>
          <p className={hintClasses}>
            {formatBytes(file.size)} · {file.mimeType ?? 'unknown type'} · the file itself cannot be replaced
          </p>
        </div>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className={labelClasses} htmlFor="title">
            Title
            <span className="text-red-600 dark:text-red-400"> *</span>
          </label>
          <input
            key={titleSeed.nonce}
            ref={titleRef}
            id="title"
            name="title"
            type="text"
            defaultValue={state.values?.title ?? titleSeed.title}
            maxLength={120}
            required
            aria-invalid={state.field === 'title' || undefined}
            className={`${inputClasses} ${state.field === 'title' ? errorInputClasses : ''}`}
          />
          <p className={hintClasses}>
            What this document is, in a few words — &ldquo;Public liability certificate&rdquo;.
          </p>
        </div>

        <div className="sm:col-span-2">
          <label className={labelClasses} htmlFor="description">
            Description
          </label>
          <textarea
            id="description"
            name="description"
            rows={3}
            defaultValue={description}
            maxLength={2000}
            aria-invalid={state.field === 'description' || undefined}
            className={`${inputClasses} ${state.field === 'description' ? errorInputClasses : ''}`}
          />
          <p className={hintClasses}>Optional. Anything a colleague needs to know about it.</p>
        </div>

        <div>
          <label className={labelClasses} htmlFor="expiry">
            Expires
          </label>
          <input
            id="expiry"
            name="expiry"
            type="datetime-local"
            defaultValue={expiry}
            disabled={neverExpires}
            aria-invalid={state.field === 'expiry' || undefined}
            className={`${inputClasses} ${state.field === 'expiry' ? errorInputClasses : ''} disabled:opacity-60`}
          />
          <p className={hintClasses}>Local time, to the hour. Leave it off for paperwork that never lapses.</p>
        </div>

        <div className="sm:mt-6">
          <div className="flex items-start gap-2">
            <input
              id="doesNotExpire"
              name="doesNotExpire"
              type="checkbox"
              checked={neverExpires}
              onChange={(event) => setNeverExpires(event.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-zinc-300 dark:border-zinc-700"
            />
            <label className={labelClasses} htmlFor="doesNotExpire">
              Does not expire
            </label>
          </div>
          <p className={`${hintClasses} ml-6`}>
            Tick this for documents with no end date. The dashboard&apos;s expiry counters ignore them.
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={pending || fileError !== null}
          className="crm-primary-button rounded-lg px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60"
        >
          {pending ? 'Saving…' : mode === 'create' ? 'Upload document' : 'Save changes'}
        </button>
        {onCancel ? (
          <button
            type="button"
            onClick={onCancel}
            className="crm-secondary-button rounded-lg border px-4 py-2 text-sm font-medium transition"
          >
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  );
}
