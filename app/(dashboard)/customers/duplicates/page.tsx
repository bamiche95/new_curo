import type { Metadata } from 'next';
import Link from 'next/link';

import { CustomerDuplicatesTable } from '@/components/customer-duplicates-table';
import { CustomerScopeNotice } from '@/components/customer-scope-notice';
import { listDuplicateCustomers } from '@/lib/data/customer-duplicates';
import { getCustomerScopeSummary, scopeEmptyStateHint } from '@/lib/data/scope-summary';
import {
  DUPLICATE_TIERS,
  TIER_DESCRIPTIONS,
  TIER_LABELS,
  type DuplicateTier,
} from '@/lib/customer-duplicates';
import { formatNumber } from '@/lib/format';

export const metadata: Metadata = {
  title: 'Duplicate customers',
};

type SearchParams = { tier?: string | string[]; q?: string | string[] };

function firstValue(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

/** A `?tier=` value that is not one of A–E is read as "all", never as an error. */
function parseTier(value: string): DuplicateTier | 'all' {
  const wanted = value.trim().toUpperCase();
  return (DUPLICATE_TIERS as readonly string[]).includes(wanted)
    ? (wanted as DuplicateTier)
    : 'all';
}

/** The page's own URL, with only the state it actually uses. */
function duplicatesHref(tier: DuplicateTier | 'all', q: string): string {
  const params = new URLSearchParams();
  if (tier !== 'all') params.set('tier', tier);
  if (q !== '') params.set('q', q);
  const query = params.toString();
  return query === '' ? '/customers/duplicates' : `/customers/duplicates?${query}`;
}

const tabClasses = (active: boolean): string =>
  `inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm transition ${
    active
      ? 'border-zinc-900 bg-zinc-900 font-medium text-white dark:border-zinc-50 dark:bg-zinc-50 dark:text-zinc-900'
      : 'border-zinc-300 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900'
  }`;

/**
 * The duplicates screen.
 *
 * It exists so a person can see what the create form is warning about and decide which
 * account is the real one. Nothing here merges two accounts — that stays a manual job — but
 * a copy can be deleted: the table ticks accounts, not groups, and the delete is the same
 * soft one `/customers` offers (logged, and restorable from `/customers/archived`). Every
 * account still opens in a new tab with `from=` set, so the group the reader was reading is
 * there when they come back.
 *
 * The view state lives in the URL (`?tier=A&q=steel`), so a view can be bookmarked, shared
 * or refreshed — and the tier tabs are ordinary links. The selection does not: it belongs to
 * the table, so a tick can only ever describe the rows currently on screen.
 */
export default async function DuplicateCustomersPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const q = firstValue(params.q).trim().slice(0, 100);
  const tier = parseTier(firstValue(params.tier));

  const [result, scopeSummary] = await Promise.all([
    listDuplicateCustomers({ tier, q }),
    getCustomerScopeSummary(),
  ]);

  const totalCustomers = DUPLICATE_TIERS.reduce(
    (sum, value) => sum + result.tierCustomerCounts[value],
    0
  );
  const listHref = duplicatesHref(tier, q);

  return (
    <div className="space-y-4">
      <div>
        <Link href="/customers" className="text-sm text-zinc-600 underline dark:text-zinc-400">
          ← Back to customers
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
          Duplicate customers
        </h1>
        <p className="mt-1 max-w-3xl text-sm text-zinc-600 dark:text-zinc-400">
          Accounts that share a name, postcode, email or phone. Nothing here merges two of them:
          open the accounts, decide which is the real one, and fix them by hand. Tick the copies and
          delete them — they leave every list but are kept, and an administrator can restore them
          from{' '}
          <Link href="/customers/archived" className="underline">
            Archived customers
          </Link>
          .
        </p>
      </div>

      <CustomerScopeNotice summary={scopeSummary} />

      <div className="flex flex-wrap items-center gap-2">
        <Link href={duplicatesHref('all', q)} className={tabClasses(tier === 'all')}>
          All tiers
          <span className="text-xs tabular-nums opacity-80">{formatNumber(totalCustomers)}</span>
        </Link>
        {DUPLICATE_TIERS.map((value) => (
          <Link
            key={value}
            href={duplicatesHref(value, q)}
            title={`${TIER_LABELS[value]} — ${formatNumber(result.tierCustomerCounts[value])} customer(s) in ${formatNumber(result.tierGroupCounts[value])} group(s)`}
            className={tabClasses(tier === value)}
          >
            Tier {value}
            <span className="text-xs tabular-nums opacity-80">
              {formatNumber(result.tierCustomerCounts[value])}
            </span>
          </Link>
        ))}
      </div>

      <form method="get" className="flex flex-wrap items-center gap-2">
        {tier !== 'all' ? <input type="hidden" name="tier" value={tier} /> : null}
        <label className="sr-only" htmlFor="duplicate-search">
          Search duplicates
        </label>
        <input
          id="duplicate-search"
          name="q"
          defaultValue={q}
          placeholder="Name, account #, email, phone or postcode"
          className="crm-input-control w-full max-w-sm rounded-lg border px-3 py-2 text-sm outline-none transition"
        />
        <button
          type="submit"
          className="crm-secondary-button rounded-lg px-3 py-2 text-sm font-medium"
        >
          Search
        </button>
        {q !== '' ? (
          <Link
            href={duplicatesHref(tier, '')}
            className="text-sm text-zinc-600 underline dark:text-zinc-400"
          >
            Clear
          </Link>
        ) : null}
      </form>

      <p className="text-xs text-zinc-500 dark:text-zinc-400">
        {tier === 'all'
          ? 'Every tier, strongest first. Tier A is what the create form asks you to confirm; the rest only warn.'
          : TIER_DESCRIPTIONS[tier]}
      </p>

      <CustomerDuplicatesTable
        groups={result.groups}
        listHref={listHref}
        emptyHint={result.scanned === 0 ? scopeEmptyStateHint(scopeSummary) : undefined}
      />

      <p className="text-xs text-zinc-500 dark:text-zinc-400">
        Compared {formatNumber(result.scanned)} live customers
        {q !== ''
          ? ` after searching for “${q}” — the tab counts describe the search, not the whole table`
          : ''}
        . Names are compared with legal suffixes, accents and punctuation ignored, and postcodes
        with O read as 0.
      </p>
    </div>
  );
}

