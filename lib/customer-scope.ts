/**
 * Who may see which customer.
 *
 * The app is open by default: every signed-in user sees every customer, contact and
 * quote, whoever owns or created it. `users.can_view_all_customers = 1` is that
 * behaviour, and it is what every account starts with. An administrator can narrow one
 * account from `/settings/access`, and this module is the single place the narrowing
 * turns into SQL — so the customers table, its chips, the detail page, the dashboard,
 * contacts, quotes and the report builder can never disagree about what a person sees.
 *
 * A restricted account keeps the customers assigned to it personally, the customers
 * assigned to a group it belongs to, and the unassigned ones (nobody else owns those,
 * which is what "assigned to another individual or group" excludes). Contacts and
 * quotes follow their customer, so a hidden customer cannot be reached sideways.
 *
 * Administrators are always unrestricted, whatever their column says.
 */
import 'server-only';

import type { AuthUser } from '@/lib/auth/dal';
import { queryOne } from '@/lib/db';

/** A restriction as SQL plus its bound values, or nothing to add at all. */
export type CustomerScope = { sql: string; params: string[] };

/**
 * The narrowed predicate, as SQL with two bound user ids (`?`, `?`).
 *
 * Kept separate from `customerScopeOf` so the access screen — which counts what *another*
 * account would see, not what the reader sees — can measure with exactly this SQL rather
 * than a lookalike that could drift away from it.
 */
export function restrictedCustomerSql(alias: string): string {
  return (
    `(${alias}.assigned_to = ?` +
    ` OR ${alias}.assigned_group_id IN (SELECT gm.group_id FROM assignment_group_members gm WHERE gm.user_id = ?)` +
    ` OR (${alias}.assigned_to IS NULL AND ${alias}.assigned_group_id IS NULL))`
  );
}

/**
 * The scope of one user, as a clause on the customer alias the caller already joined.
 *
 * `null` means "no restriction": admins and everyone still on the default get no extra
 * clause, so their statements are byte-for-byte what they were before this feature.
 */
export function customerScopeOf(user: AuthUser, alias = 'cu'): CustomerScope | null {
  if (user.isAdmin || user.canViewAllCustomers) return null;

  return { sql: restrictedCustomerSql(alias), params: [user.id, user.id] };
}

/**
 * True when this user may see (and therefore act on) this customer.
 *
 * Write paths use this before touching a row: a hidden customer is untouchable, not
 * merely invisible, because a Server Action or a deep link can name an id a list would
 * never have offered. Archived rows are the caller's business — the archive screens
 * stay administrator-only and check that themselves.
 */
export async function customerVisibleTo(user: AuthUser, customerId: string): Promise<boolean> {
  const scope = customerScopeOf(user, 'cu');
  const row = await queryOne<{ id: string }>(
    `SELECT cu.id FROM customers cu
      WHERE cu.id = ?${scope ? ` AND ${scope.sql}` : ''}
      LIMIT 1`,
    [customerId, ...(scope?.params ?? [])]
  );

  return Boolean(row);
}

/**
 * The error a write should return when this customer is out of the user's reach, or
 * `null` when it may be touched. Unrestricted users pay nothing: the scope is `null`
 * and no query runs.
 */
export async function customerAccessError(user: AuthUser, customerId: string): Promise<string | null> {
  if (!customerScopeOf(user)) return null;
  if (await customerVisibleTo(user, customerId)) return null;
  return 'That customer is not available.';
}
