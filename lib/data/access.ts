/**
 * Read and write queries for `/settings/access` — who may see which customer.
 *
 * The app is open by default, and this screen is the only thing that changes that: one
 * switch per account, stored as `users.can_view_all_customers`. Nothing here decides
 * what a person sees — `lib/customer-scope.ts` is the one place that turns the switch
 * into SQL — so this module can promise, per row, exactly the number of customers the
 * account would find, by counting with that same predicate.
 *
 * The page is gated by `verifyAdminPage()`, and the write re-checks `isAdmin` here as
 * well, because a 404 cannot stop a direct POST.
 */
import 'server-only';

import { v4 as uuidv4 } from 'uuid';

import { verifySession } from '@/lib/auth/dal';
import { restrictedCustomerSql } from '@/lib/customer-scope';
import { queryOne, queryOneOn, queryRows, runOn, withTransaction } from '@/lib/db';
import type { AccessChangeRow, AccessRow } from '@/lib/data/types';

const ADMIN_ONLY_ERROR = 'Only administrators can do that.';

/** The two values `user_access_changes` records. */
const SCOPE_ALL = 'all';
const SCOPE_RESTRICTED = 'restricted';

export type AccessTotals = {
  users: number;
  /** Accounts that are narrowed today (administrators are never counted here). */
  restricted: number;
  admins: number;
  /** Active customers — the denominator behind every "sees N of M". */
  customers: number;
};

/** The hub's one-liner and the page's header, in one round trip of scalar subqueries. */
export async function getAccessTotals(): Promise<AccessTotals> {
  await verifySession();

  const row = await queryOne<{
    users: number;
    restricted: number;
    admins: number;
    customers: number;
  }>(`SELECT (SELECT COUNT(*) FROM users) AS users,
             (SELECT COUNT(*) FROM users WHERE is_admin = 0 AND can_view_all_customers = 0) AS restricted,
             (SELECT COUNT(*) FROM users WHERE is_admin = 1) AS admins,
             (SELECT COUNT(*) FROM customers WHERE deleted_at IS NULL) AS customers`);

  return {
    users: Number(row?.users ?? 0),
    restricted: Number(row?.restricted ?? 0),
    admins: Number(row?.admins ?? 0),
    customers: Number(row?.customers ?? 0),
  };
}

type AccessUserRow = {
  id: string;
  name: string;
  email: string;
  is_admin: number;
  can_view_all_customers: number;
  last_changed_at: Date | null;
  last_changed_by: string | null;
  last_change_scope: 'all' | 'restricted' | null;
};

/**
 * Every account, administrators first, each with what it would see today.
 *
 * The membership names come back in one query and the counts in one per account: the
 * list is a handful of people on a screen an administrator opens rarely, and a single
 * statement per row keeps each count bound to that account's own id inside the real
 * predicate instead of a correlated approximation of it.
 *
 * The last change comes back with the row, in the same three correlated subqueries, and
 * ordered exactly as `listAccessChanges()` orders the trail — so "Last changed" and
 * "Recent changes" can never pick a different row for the same account. An account with
 * no row at all never had its switch changed here, which is itself worth showing: a
 * narrowed account with nothing recorded was changed in the database, not on this screen.
 */
export async function listAccessRows(): Promise<{ rows: AccessRow[]; totalCustomers: number }> {
  await verifySession();

  const users = await queryRows<AccessUserRow>(
    `SELECT u.id, u.name, u.email, u.is_admin, u.can_view_all_customers,
            (SELECT MAX(c.changed_at) FROM user_access_changes c WHERE c.user_id = u.id)
              AS last_changed_at,
            (SELECT c.actor_name FROM user_access_changes c
              WHERE c.user_id = u.id
              ORDER BY c.changed_at DESC, c.id DESC LIMIT 1) AS last_changed_by,
            (SELECT c.next_scope FROM user_access_changes c
              WHERE c.user_id = u.id
              ORDER BY c.changed_at DESC, c.id DESC LIMIT 1) AS last_change_scope
       FROM users u
      ORDER BY u.is_admin DESC, u.name ASC`
  );

  const totalRow = await queryOne<{ total: number }>(
    'SELECT COUNT(*) AS total FROM customers WHERE deleted_at IS NULL'
  );
  const totalCustomers = Number(totalRow?.total ?? 0);

  const memberships = await queryRows<{ user_id: string; name: string }>(
    `SELECT gm.user_id, g.name
       FROM assignment_group_members gm
       JOIN assignment_groups g ON g.id = gm.group_id
      ORDER BY g.name ASC`
  );

  const groupsByUser = new Map<string, string[]>();
  for (const membership of memberships) {
    const names = groupsByUser.get(membership.user_id) ?? [];
    names.push(membership.name);
    groupsByUser.set(membership.user_id, names);
  }

  const rows = await Promise.all(
    users.map(async (user): Promise<AccessRow> => {
      const counts = await countCustomersFor(user.id);
      const unrestricted = user.is_admin === 1 || user.can_view_all_customers === 1;

      return {
        id: user.id,
        name: user.name,
        email: user.email,
        is_admin: user.is_admin,
        can_view_all_customers: user.can_view_all_customers,
        visible_customers: unrestricted ? totalCustomers : counts.visible,
        own_customers: counts.own,
        group_names: groupsByUser.get(user.id) ?? [],
        group_customers: counts.group,
        last_changed_at: user.last_changed_at ?? null,
        last_changed_by: user.last_changed_by ?? null,
        last_change_scope: user.last_change_scope ?? null,
      };
    })
  );

  return { rows, totalCustomers };
}

/** What one account would see, counted with the same predicate the tables run. */
async function countCustomersFor(
  userId: string
): Promise<{ visible: number; own: number; group: number }> {
  const row = await queryOne<{ visible: number; own: number; group: number }>(
    `SELECT (SELECT COUNT(*) FROM customers cu
              WHERE cu.deleted_at IS NULL AND ${restrictedCustomerSql('cu')}) AS visible,
            (SELECT COUNT(*) FROM customers cu
              WHERE cu.deleted_at IS NULL AND cu.assigned_to = ?) AS own,
            (SELECT COUNT(*) FROM customers cu
              WHERE cu.deleted_at IS NULL
                AND cu.assigned_group_id IN
                    (SELECT gm.group_id FROM assignment_group_members gm WHERE gm.user_id = ?)) AS \`group\``,
    [userId, userId, userId, userId, userId]
  );

  return {
    visible: Number(row?.visible ?? 0),
    own: Number(row?.own ?? 0),
    group: Number(row?.group ?? 0),
  };
}

/** The audit trail: who changed whose switch, and when, newest first. */
export async function listAccessChanges(limit = 8): Promise<AccessChangeRow[]> {
  await verifySession();

  return queryRows<AccessChangeRow>(
    `SELECT c.id, u.name AS user_name, c.actor_name,
            c.previous_scope, c.next_scope, c.changed_at
       FROM user_access_changes c
       JOIN users u ON u.id = c.user_id
      ORDER BY c.changed_at DESC, c.id DESC
      LIMIT ?`,
    [limit]
  );
}

export type AccessWriteResult =
  | { ok: true; name: string; changed: boolean; canViewAllCustomers: boolean }
  | { ok: false; error: string };

/**
 * Sets one account's switch and records it.
 *
 * Administrators are refused rather than silently ignored: their scope is always "all"
 * whatever the column says, so offering them a switch that does nothing would be a lie.
 * The update and its audit row are written in one transaction, so a change can never go
 * on record without happening, or happen without a record.
 */
export async function setCustomerAccess(input: {
  userId: string;
  canViewAllCustomers: boolean;
}): Promise<AccessWriteResult> {
  const actor = await verifySession();
  if (!actor.isAdmin) return { ok: false, error: ADMIN_ONLY_ERROR };

  const userId = typeof input?.userId === 'string' ? input.userId.trim() : '';
  if (userId === '') return { ok: false, error: 'Missing user.' };

  const next = input?.canViewAllCustomers === true;

  try {
    return await withTransaction(async (connection) => {
      const target = await queryOneOn<{
        id: string;
        name: string;
        is_admin: number;
        can_view_all_customers: number;
      }>(
        connection,
        'SELECT id, name, is_admin, can_view_all_customers FROM users WHERE id = ? LIMIT 1 FOR UPDATE',
        [userId]
      );

      if (!target) return { ok: false as const, error: 'That user no longer exists.' };
      if (target.is_admin === 1) {
        return { ok: false as const, error: 'Administrators always see every customer.' };
      }

      const previous = target.can_view_all_customers === 1;
      if (previous === next) {
        return { ok: true as const, name: target.name, changed: false, canViewAllCustomers: next };
      }

      await runOn(connection, 'UPDATE users SET can_view_all_customers = ? WHERE id = ?', [
        next ? 1 : 0,
        target.id,
      ]);

      await runOn(
        connection,
        `INSERT INTO user_access_changes
           (id, user_id, previous_scope, next_scope, actor_id, actor_name)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          uuidv4(),
          target.id,
          previous ? SCOPE_ALL : SCOPE_RESTRICTED,
          next ? SCOPE_ALL : SCOPE_RESTRICTED,
          actor.id,
          actor.name,
        ]
      );

      return { ok: true as const, name: target.name, changed: true, canViewAllCustomers: next };
    });
  } catch (error) {
    console.error('[access] scope change failed', error);
    return { ok: false, error: 'Could not save that change. Please try again.' };
  }
}

