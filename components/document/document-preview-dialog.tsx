'use client';

import Link from 'next/link';
import { Download, ExternalLink } from 'lucide-react';
import type { ReactNode } from 'react';

import { Dialog } from '@/components/dialog';
import { DocumentExpiryPill } from '@/components/document/document-expiry-pill';
import { canRenderInline } from '@/lib/document-file';
import { formatBytes, formatDateTime } from '@/lib/format';
import { withFrom } from '@/lib/return-to';
import type { DocumentRow } from '@/lib/data/types';

/** One labelled line of the file's details. */
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-2">
      <dt className="text-zinc-500 dark:text-zinc-400">{label}</dt>
      <dd className="min-w-0 break-words text-zinc-900 dark:text-zinc-100">{children}</dd>
    </div>
  );
}

/**
 * The file, without leaving the tab.
 *
 * The bytes come from `/api/documents/[id]/file`, not from a public URL: the route checks
 * the session and the customer's scope on every request, which is the only reason an
 * uploaded document is safe to keep outside `public/`. PDFs and images are rendered in
 * place; anything else (Word, Excel, a zip of drawings) shows its details and a download
 * link instead of an empty frame.
 */
export function DocumentPreviewDialog({
  document,
  from,
  onClose,
}: {
  document: DocumentRow;
  /** The list the reader came from, so "Open full page" keeps the way back. */
  from: string;
  onClose: () => void;
}) {
  const source = `/api/documents/${document.id}/file`;
  const inline = canRenderInline(document.mime_type);
  const isImage = Boolean(document.mime_type?.startsWith('image/'));

  return (
    <Dialog
      title={document.title ?? document.original_name ?? 'Document'}
      description={document.description ?? undefined}
      onClose={onClose}
      width="xl"
    >
      <div className="space-y-4">
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <Field label="File">{document.original_name ?? '—'}</Field>
          <Field label="Size">{formatBytes(document.file_size)}</Field>
          <Field label="Type">{document.document_type ?? document.mime_type ?? '—'}</Field>
          <Field label="Uploaded">
            {formatDateTime(document.created_at)}
            {document.created_by_name ? ` · ${document.created_by_name}` : ''}
          </Field>
          <Field label="Expires">
            <DocumentExpiryPill date={document.document_expiry_date} detailed />
          </Field>
        </dl>

        <div className="overflow-hidden rounded-lg border border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900">
          {inline ? (
            isImage ? (
              /* A plain <img>: the file is ours, the address is authenticated, and
                 next/image would need remote patterns for a route that is local. */
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={source}
                alt={document.title ?? document.original_name ?? 'Document preview'}
                className="mx-auto max-h-[28rem] w-auto object-contain"
              />
            ) : (
              <iframe
                src={source}
                title={document.title ?? document.original_name ?? 'Document preview'}
                className="h-[28rem] w-full"
              />
            )
          ) : (
            <p className="px-4 py-10 text-center text-sm text-zinc-600 dark:text-zinc-400">
              This file type cannot be shown in the browser. Download it to open it in{' '}
              {document.document_type ?? 'its application'}.
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href={`${source}?download=1`}
            className="crm-primary-button inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-semibold transition"
          >
            <Download aria-hidden="true" size={15} />
            Download
          </a>
          <Link
            href={withFrom(`/documents/${document.id}`, from)}
            className="crm-secondary-button inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition"
          >
            <ExternalLink aria-hidden="true" size={15} />
            Open full page
          </Link>
        </div>
      </div>
    </Dialog>
  );
}
