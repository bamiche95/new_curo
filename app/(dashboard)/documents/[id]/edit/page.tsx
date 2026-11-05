import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { DocumentForm, type DocumentFormValues } from '@/components/document/document-form';
import { verifySession } from '@/lib/auth/dal';
import { getDocument } from '@/lib/data/documents';
import { toDateTimeInput } from '@/lib/document-expiry';
import { fromParam, withFrom } from '@/lib/return-to';

export const metadata: Metadata = {
  title: 'Edit document',
};

/**
 * The add form, opened on a document that already exists.
 *
 * Same component, same rules — only the file is missing, because a different file is a
 * different document. Saving lands back on the record page, which is where the change
 * and its trail entry are visible.
 *
 * A document marked for deletion reads as missing here: it cannot be changed while an
 * administrator is deciding its fate.
 */
export default async function EditDocumentPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string | string[] }>;
}) {
  const { id } = await params;
  const from = fromParam((await searchParams).from);
  await verifySession();

  const document = await getDocument(id);
  if (!document || document.delete_requested_at) notFound();

  const values: DocumentFormValues = {
    title: document.title ?? '',
    description: document.description ?? '',
    expiry: toDateTimeInput(document.document_expiry_date),
  };

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 pb-10">
      <div>
        <Link
          href={withFrom(`/documents/${document.id}`, from)}
          className="text-sm text-zinc-600 underline dark:text-zinc-400"
        >
          ← Back to {document.title ?? document.original_name ?? 'the document'}
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
          Edit document
        </h1>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          The file stays exactly as it is. Only what is changed is recorded on {document.customer_name}
          &apos;s Updates tab.
        </p>
      </div>

      <div className="crm-panel rounded-xl border p-5">
        <DocumentForm
          mode="edit"
          documentId={document.id}
          values={values}
          file={{
            name: document.original_name,
            size: document.file_size,
            mimeType: document.mime_type,
          }}
          from={from}
        />
      </div>
    </div>
  );
}
