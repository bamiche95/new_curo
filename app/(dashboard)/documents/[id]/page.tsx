import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

import { DocumentExpiryPill } from '@/components/document/document-expiry-pill';
import { verifySession } from '@/lib/auth/dal';
import { getDocument } from '@/lib/data/documents';
import { canRenderInline } from '@/lib/document-file';
import { formatBytes, formatDateTime } from '@/lib/format';
import { fromParam, returnLabel, withFrom } from '@/lib/return-to';

export const metadata: Metadata = {
  title: 'Document',
};

type SearchParams = {
  /** The customers list this document was opened from, so Back can restore it. */
  from?: string | string[];
  /** An administrator looking at a document marked for deletion, from the review screen. */
  preview?: string | string[];
  /** Set by the save redirect. */
  updated?: string | string[];
};

function firstValue(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

/** One labelled entry of the header's summary line. */
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-2">
      <dt className="text-zinc-500 dark:text-zinc-400">{label}</dt>
      <dd className="min-w-0 break-words text-zinc-900 dark:text-zinc-100">{children}</dd>
    </div>
  );
}

/**
 * One document on its own page.
 *
 * The customer tab answers "what paperwork do we hold for this account"; this page
 * answers "what is this file" — the whole thing, at a readable size, with the facts that
 * matter (the name it was uploaded as, its size, its type, who filed it, when it lapses)
 * beside it. Everything the reader can do to it lives here too: edit the three fields,
 * download it, or go back to the account.
 *
 * The file itself comes from `/api/documents/[id]/file`, never from a public path, so what
 * this page shows is exactly what the route is willing to serve — the same check.
 *
 * A document marked for deletion is hidden here like everywhere else, except from an
 * administrator arriving with `?preview=1` from `/documents/to-be-deleted`: then it opens
 * with a banner and no Edit button, because a document awaiting a decision cannot be
 * changed.
 */
export default async function DocumentRecordPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { id } = await params;
  const query = await searchParams;

  await verifySession();
  const document = await getDocument(id, { allowHidden: firstValue(query.preview) === '1' });
  if (!document) notFound();

  const from = fromParam(query.from);
  const justSaved = firstValue(query.updated) === '1';
  const marked = document.delete_requested_at !== null;

  // The preview flag travels to the route as well: it is what lets an administrator see
  // the bytes of a document that is otherwise hidden.
  const source = `/api/documents/${document.id}/file${marked ? '?preview=1' : ''}`;
  const downloadHref = `${source}${source.includes('?') ? '&' : '?'}download=1`;
  const inline = canRenderInline(document.mime_type);
  const isImage = Boolean(document.mime_type?.startsWith('image/'));
  const backHref = from || `/customers/${document.customer_id}?tab=documents`;

  return (
    <div className="space-y-6">
      {justSaved ? (
        <div className="rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800 dark:border-green-900 dark:bg-green-950 dark:text-green-300">
          Document saved.
        </div>
      ) : null}

      {marked ? (
        <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
          <span
            className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-200 text-xs font-bold text-amber-900 dark:bg-amber-900 dark:text-amber-100"
            aria-hidden
          >
            !
          </span>
          <p>
            <strong className="font-medium">Marked for deletion.</strong>{' '}
            {document.delete_requested_by_name ?? 'Someone'} asked for this document to be deleted. While the
            request waits it is hidden from its customer&apos;s Documents tab, the tab count and the dashboard,
            and it cannot be edited.{' '}
            <Link href="/documents/to-be-deleted" className="font-medium underline">
              Review the request
            </Link>
            .
          </p>
        </div>
      ) : null}

      <div className="crm-panel rounded-xl border">
        <div className="flex flex-wrap items-start justify-between gap-3 px-5 pt-4">
          <div className="min-w-0">
            <Link href={backHref} className="text-sm text-zinc-600 underline dark:text-zinc-400">
              ← {returnLabel(from) ?? 'Back to the customer'}
            </Link>

            <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
              {document.title ?? document.original_name ?? 'Untitled document'}
            </h1>

            <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-2 text-sm">
              <Field label="Customer">
                <Link
                  href={`/customers/${document.customer_id}?tab=documents`}
                  className="underline-offset-2 hover:underline"
                >
                  {document.customer_name}
                </Link>
              </Field>
              <Field label="File">{document.original_name ?? '—'}</Field>
              <Field label="Size">{formatBytes(document.file_size)}</Field>
              <Field label="Type">{document.document_type ?? '—'}</Field>
              <Field label="Uploaded">
                {formatDateTime(document.created_at)}
                {document.created_by_name ? ` · ${document.created_by_name}` : ''}
              </Field>
              <Field label="Expires">
                <DocumentExpiryPill date={document.document_expiry_date} detailed />
              </Field>
            </dl>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {marked ? null : (
              <Link
                href={withFrom(`/documents/${document.id}/edit`, from)}
                className="crm-primary-button rounded-lg px-3 py-1.5 text-sm font-semibold transition"
              >
                Edit document
              </Link>
            )}
            <a
              href={downloadHref}
              className="crm-secondary-button rounded-lg border px-3 py-1.5 text-sm font-medium transition"
            >
              Download
            </a>
          </div>
        </div>
      </div>

      <section className="crm-panel overflow-hidden rounded-xl border">
        {inline ? (
          isImage ? (
            /* A plain <img>: the file is ours, the address is authenticated, and
               next/image would need a remote pattern for a local route. */
            /* eslint-disable-next-line @next/next/no-img-element */
            <img
              src={source}
              alt={document.title ?? document.original_name ?? 'Document'}
              className="mx-auto max-h-[40rem] w-auto bg-zinc-50 object-contain p-4 dark:bg-zinc-900"
            />
          ) : (
            <iframe
              src={source}
              title={document.title ?? document.original_name ?? 'Document'}
              className="h-[70vh] w-full"
            />
          )
        ) : (
          <p className="px-5 py-10 text-center text-sm text-zinc-600 dark:text-zinc-400">
            This file type cannot be shown in the browser.
          </p>
        )}
      </section>

      <section className="crm-panel rounded-xl border">
        <div className="crm-section-heading border-b px-5 py-3">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">About this document</h2>
        </div>

        <div className="space-y-3 px-5 py-4 text-sm">
          <p className="whitespace-pre-wrap text-zinc-700 dark:text-zinc-300">
            {document.description ?? 'No description.'}
          </p>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            The file is stored privately on this server and is only served, through this app, to people who can
            see {document.customer_name}. Its expiry is what the dashboard counts under documents expiring
            soon or already expired.
          </p>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            To remove it, mark it for deletion on the customer&apos;s Documents tab; an administrator then
            deletes the record and the file together.
          </p>
        </div>
      </section>
    </div>
  );
}
