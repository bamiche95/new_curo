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
 * The horizontal tab strip every record page uses — a customer's seven tabs, a quote's
 * two. Tabs are links carrying `?tab=…`, so each one is a shareable deep link and the
 * browser's back button works; the URL stays the single source of truth, exactly as it is
 * for the data tables.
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
      className="flex gap-1 overflow-x-auto border-b border-zinc-200 px-2 dark:border-zinc-800"
    >
      {tabs.map((tab) => {
        const isActive = tab.key === active;
        const count = counts?.[tab.key];

        return (
          <Link
            key={tab.key}
            href={hrefFor(tab.key)}
            aria-current={isActive ? 'page' : undefined}
            className={`-mb-px shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-sm transition ${
              isActive
                ? 'border-zinc-900 font-medium text-zinc-900 dark:border-zinc-100 dark:text-zinc-50'
                : 'border-transparent text-zinc-600 hover:border-zinc-300 hover:text-zinc-900 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:text-zinc-50'
            }`}
          >
            {tab.label}
            {count === undefined || count === 0 ? null : (
              <span className="ml-1.5 text-xs text-zinc-500 dark:text-zinc-400">{formatNumber(count)}</span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
