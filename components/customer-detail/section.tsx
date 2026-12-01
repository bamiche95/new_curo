import type { ReactNode } from 'react';

import { RecordCard } from '@/components/record-page/record-card';
import { QUOTE_TONES } from '@/lib/quote-query';

/**
 * The quote status colours live beside the status list itself (`lib/quote-query.ts`),
 * so the pill, the quotes table's status filter and the data layer cannot drift
 * apart. Re-exported here because this is where the customer page imports it from.
 */
export { QUOTE_TONES };

/** Colours for the activity action pills. */
export const ACTIVITY_TONES: Record<string, 'neutral' | 'positive' | 'warning' | 'danger'> = {
  CREATED: 'positive',
  UPDATED: 'warning',
  DELETED: 'danger',
  STATUS_CHANGED: 'warning',
  INDUSTRY_CHANGED: 'warning',
  ADDRESS_CHANGED: 'warning',
  DOCUMENT_ADDED: 'neutral',
  // Written when a document's title, description or expiry is saved from the record page.
  DOCUMENT_UPDATED: 'warning',
  // Written when a document (and its file) is deleted for good.
  DOCUMENT_DELETED: 'danger',
  COMMENT_ADDED: 'neutral',
  COMMENT_DELETED: 'danger',
  QUOTE_CREATED: 'neutral',
  // Written when a quote (and its lines) is deleted for good.
  QUOTE_DELETED: 'danger',
  // One summary row per save, plus a row per changed field on the quote's own trail.
  QUOTE_UPDATED: 'warning',
  // A quote re-pointed at another customer — written on both customers' trails.
  QUOTE_MOVED: 'warning',
  // Contact events are written against the customer the contact belongs to.
  CONTACT_CREATED: 'positive',
  CONTACT_UPDATED: 'warning',
  CONTACT_MOVED: 'warning',
  CONTACT_DELETED: 'danger',
  TRANSPORT_LINKED: 'positive',
  // Calendar events attached to the customer. Written on create, save, finish, reopen and delete.
  EVENT_ADDED: 'neutral',
  EVENT_UPDATED: 'warning',
  EVENT_COMPLETED: 'positive',
  EVENT_REOPENED: 'warning',
  EVENT_DELETED: 'danger',
};

/** The card every tab renders its content into. */
export function SectionCard({
  title,
  count,
  action,
  children,
}: {
  title: string;
  count?: number;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <RecordCard title={title} count={count} action={action}>
      {children}
    </RecordCard>
  );
}

export function EmptyRow({ children }: { children: ReactNode }) {
  return <p className="px-5 py-8 text-sm text-[#6b5f54]">{children}</p>;
}

/** Newer/Older pager shared by the paginated tabs (Updates, Comments). */
export function Pager({
  page,
  pageCount,
  hrefFor,
}: {
  page: number;
  pageCount: number;
  hrefFor: (page: number) => string;
}) {
  if (pageCount <= 1) return null;

  const linkClasses = (disabled: boolean) =>
    `text-sm font-medium transition ${
      disabled ? 'pointer-events-none text-[#c3b6a5]' : 'crm-record-link'
    }`;

  return (
    <div className="flex items-center justify-between border-t border-[#efe4d6] px-5 py-3 text-sm">
      <a href={hrefFor(Math.max(1, page - 1))} className={linkClasses(page <= 1)}>
        Newer
      </a>
      <span className="text-[#7d6c58]">
        Page {page} of {pageCount}
      </span>
      <a href={hrefFor(Math.min(pageCount, page + 1))} className={linkClasses(page >= pageCount)}>
        Older
      </a>
    </div>
  );
}
