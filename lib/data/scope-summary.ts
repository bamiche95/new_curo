/**
 * How much of the CRM the signed-in account can see, as one number pair.
 *
 * A narrowed account is invisible from the inside: the tables simply contain less, and
 * nothing on screen says why — which is how a restriction gets mistaken for lost data.
 * `CustomerScopeNotice` renders this summary on customers, contacts, quotes and the
 * dashboard so that never happens. Counting with `restrictedCustomerSql` means the
 * banner and the rows behind it are measured with the same predicate, so they cannot
 * disagree.
 *
 * Unrestricted accounts cost nothing: `customerScopeOf` returns `null`, no statement is
 * run and the banner renders nothing at all.
 */
import 'server-only';

import { cache } from 'react';

import { verifySession } from '@/lib/auth/dal';
import { customerScopeOf } from '@/lib/customer-scope';
import { queryOne } from '@/lib/db';
import { formatNumber } from '@/lib/format';

/**
 * A discriminated union on purpose: `visible` only exists when there is a restriction,
 * so a caller cannot print "you see 0 of 0" for an account that simply sees everything.
 */
export type CustomerScopeSummary =
  | { restricted: false }
  | { restricted: true; visible: number; total: number };

/**
 * The reader's own scope, memoised for the render pass.
 *
 * Archived customers are excluded, exactly as the tables exclude them, so "N of M"
 * counts the records the account is actually missing rather than the archive either way.
 */
export const getCustomerScopeSummary = cache(async (): Promise<CustomerScopeSummary> => {
  const user = await verifySession();
  const scope = customerScopeOf(user);
  if (!scope) return { restricted: false };

  const row = await queryOne<{ total: number; visible: number }>(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN ${scope.sql} THEN 1 ELSE 0 END) AS visible
       FROM customers cu
      WHERE cu.deleted_at IS NULL`,
    scope.params
  );

  return {
    restricted: true,
    visible: Number(row?.visible ?? 0),
    total: Number(row?.total ?? 0),
  };
});

/**
 * The one-line reminder under an empty table.
 *
 * Only a narrowed account gets it: for everyone else an empty list really is an empty
 * list, and saying otherwise would be noise on every failed search.
 */
export function scopeEmptyStateHint(summary: CustomerScopeSummary): string | undefined {
  if (!summary.restricted) return undefined;

  return (
    'Your access scope can hide rows as well as the filters can: you see ' +
    `${formatNumber(summary.visible)} of ${formatNumber(summary.total)} customers.`
  );
}
