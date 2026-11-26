import Link from 'next/link';

import { formatNumber } from '@/lib/format';

/** One tab of a record page: the key `?tab=` carries, and its label. */
export type RecordTab<T extends string> = { key: T; label: string };

/** Anything unrecognised falls back to the first tab. */
export function recordTabKey<T extends string>(
  tabs: readonly RecordTab<T>[],
  value: string | string[] | undefined
): T {
  const requested = Array.isArray(value) ? value[0] : value;
  const found = tabs.find((tab) => tab.key === requested);
  return (found ? found.key : (tabs[0] as RecordTab<T>).key) as T;
}

/**
 * The horizontal tab strip every record page uses — a customer's nine tabs, a quote's
 * two. Tabs are links carrying `?tab=…`, so each one is a shareable deep link and the
 * browser's back button works; the URL stays the single source of truth, exactly as it is
 * for the data tables.
 *
 * The strip is a cream track with the current tab raised out of it as a pill (the styles
 * live beside the rest of the record rules in `globals.css`), which keeps a customer's
 * nine tabs readable without an underline fighting the card's border.
 *
 * `hrefFor` is what makes this shared rather than copied: every record knows how to spell
 * its own URLs, and nothing here has to.
 */
export function RecordTabs<T extends string>({
  tabs,
  active,
  counts,
  hrefFor,
  ariaLabel,
}: {
  tabs: readonly RecordTab<T>[];
  active: T;
  /** Badge counts, shown only where there is something to count. */
  counts?: Partial<Record<T, number>>;
  hrefFor: (key: T) => string;
  ariaLabel: string;
}) {
  return (
    <nav
      aria-label={ariaLabel}
      className="crm-tab-track crm-no-scrollbar flex gap-1 overflow-x-auto rounded-full border p-1.5"
    >
      {tabs.map((tab) => {
        const isActive = tab.key === active;
        const count = counts?.[tab.key];

        return (
          <Link
            key={tab.key}
            href={hrefFor(tab.key)}
            aria-current={isActive ? 'page' : undefined}
            className="crm-tab shrink-0 rounded-full px-3.5 py-2 text-sm whitespace-nowrap transition"
          >
            {tab.label}
            {count === undefined || count === 0 ? null : (
              <span className="crm-tab-count ml-1.5 rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums">
                {formatNumber(count)}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
