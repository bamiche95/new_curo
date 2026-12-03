import type { Metadata } from 'next';

import { CustomerScopeNotice } from '@/components/customer-scope-notice';
import { DocumentsDropArea } from '@/components/document/documents-drop-area';
import { DocumentsTable } from '@/components/document/documents-table';
import { DocumentUploadDialog } from '@/components/document/document-upload-dialog';
import { verifySession } from '@/lib/auth/dal';
import {
  countDocumentsAwaitingDeletion,
  getDocumentTypeOptions,
  listDocuments,
} from '@/lib/data/documents';
import { getCustomerScopeSummary, scopeEmptyStateHint } from '@/lib/data/scope-summary';
import { parseDocumentQuery, type RawParams } from '@/lib/document-query';

export const metadata: Metadata = {
  title: 'Documents',
};

/**
 * The documents index.
 *
 * Every live document, with the customer it is filed under, who uploaded it and when it
 * lapses. The table drives its filtering, sorting, paging and column selection from the
 * URL, exactly like `/customers`, `/contacts` and `/quotes`.
 *
 * A document is always filed against a customer, so nothing here writes: a row opens the
 * file in a preview dialog, its "Record" link goes to the document's own page, and the
 * only way in is an upload — from the button, or from a file dropped anywhere on the page
 * (`DocumentsDropArea`), both of which run through the same dialog. A document marked for
 * deletion is hidden from this table like everywhere else, so the count of waiting ones is
 * passed to the toolbar.
 */
export default async function DocumentsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const params = (await searchParams) as RawParams;
  const state = parseDocumentQuery(params);
  const user = await verifySession();
  const [result, types, awaiting, scopeSummary] = await Promise.all([
    listDocuments(state),
    getDocumentTypeOptions(),
    user.isAdmin ? countDocumentsAwaitingDeletion() : Promise.resolve(0),
    getCustomerScopeSummary(),
  ]);

  return (
    <DocumentsDropArea>
      <div className="shrink-0">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">Documents</h1>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
              Every file held against a customer, with who uploaded it and when it lapses. Filter on any
              column, sort a header, and choose the columns you want.
            </p>
          </div>
          <DocumentUploadDialog
            label="Upload document"
            className="crm-primary-button rounded-lg px-4 py-2 text-sm font-semibold transition"
          />
        </div>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          Drop a file anywhere on this page to file it, or use the button. A document belongs to a
          customer, so the upload asks for one; the file itself is stored privately and is only served to
          people who can see that customer.
        </p>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          Click any row to preview the file. To remove one, mark it for deletion on the customer&apos;s
          Documents tab — an administrator reviews the request on Documents to delete, where the record and
          its file are destroyed together.
        </p>
      </div>

      <CustomerScopeNotice summary={scopeSummary} />

      <DocumentsTable
        rows={result.rows}
        total={result.total}
        page={result.page}
        pageCount={result.pageCount}
        state={state}
        types={types}
        isAdmin={user.isAdmin}
        awaiting={awaiting}
        emptyStateHint={scopeEmptyStateHint(scopeSummary)}
      />
    </DocumentsDropArea>
  );
}
