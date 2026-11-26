import type { ReactNode } from 'react';

import { formatNumber } from '@/lib/format';

/**
 * A section of a record: the Emails list, a quote's lines, a contact's details.
 *
 * Warm surface, hairline border and a heading row that can carry a count and one action
 * on the right. Rows inside it take `.crm-record-row` for the hover wash, so a table and
 * a `<ul>` of mails behave the same as the dashboard's watchlist.
 */
export function RecordCard({
  title,
  count,
  action,
  children,
  className = '',
}: {
  title: ReactNode;
  count?: number;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`crm-record-card overflow-hidden rounded-2xl border ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-[#efe4d6] px-5 py-4">
        <h2 className="flex min-w-0 items-center gap-2 text-[15px] font-semibold text-[#2f2822]">
          <span className="truncate">{title}</span>
          {count === undefined ? null : (
            <span className="rounded-full bg-[#f3ece2] px-2 py-0.5 text-[11px] font-semibold tabular-nums text-[#5b4023]">
              {formatNumber(count)}
            </span>
          )}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}
