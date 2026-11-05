/**
 * Read queries for the dashboard.
 * Customer-level queries live in `lib/data/customers.ts`.
 */
import 'server-only';

import { verifySession } from '@/lib/auth/dal';
import { customerScopeOf } from '@/lib/customer-scope';
import { queryOne, queryRows } from '@/lib/db';
import type { CommunicationListItem, LookupOption } from '@/lib/data/types';

export type DashboardStats = {
  customers: number;
  contacts: number;
  communications: number;
  recentCommunications: number;
};

export type Watchlist = {
  documentsExpiringSoon: number;
  documentsExpired: number;
  openQuotes: number;
  customersWithoutStatus: number;
};

export async function getDashboardStats(): Promise<DashboardStats> {
  const user = await verifySession();

  // The dashboard is a summary of what the reader can see: every count below is taken
  // over the same customer set the customers table would show them.
  const scope = customerScopeOf(user);
  const scopeSql = scope ? ` AND ${scope.sql}` : '';
  const scopeParams = scope?.params ?? [];

  const row = await queryOne<{
    customers: number;
    contacts: number;
    communications: number;
    recent_communications: number;
  }>(`SELECT (SELECT COUNT(*) FROM customers cu WHERE cu.deleted_at IS NULL${scopeSql}) AS customers,
             (SELECT COUNT(*) FROM contacts t
                JOIN customers cu ON cu.id = t.customer_id
               WHERE cu.deleted_at IS NULL${scopeSql}) AS contacts,
             (SELECT COUNT(*) FROM communications c
                JOIN customers cu ON cu.id = c.customer_id
               WHERE cu.deleted_at IS NULL${scopeSql}) AS communications,
             (SELECT COUNT(*) FROM communications c
                JOIN customers cu ON cu.id = c.customer_id
               WHERE cu.deleted_at IS NULL AND c.created_at >= NOW() - INTERVAL 30 DAY${scopeSql}) AS recent_communications`,
    [...scopeParams, ...scopeParams, ...scopeParams, ...scopeParams]
  );

  return {
    customers: Number(row?.customers ?? 0),
    contacts: Number(row?.contacts ?? 0),
    communications: Number(row?.communications ?? 0),
    recentCommunications: Number(row?.recent_communications ?? 0),
  };
}

export async function getRecentCommunications(limit = 10): Promise<CommunicationListItem[]> {
  const user = await verifySession();
  const scope = customerScopeOf(user);

  return queryRows<CommunicationListItem>(
    `SELECT c.id,
            c.content,
            c.communication_type,
            c.created_at,
            c.customer_id,
            cu.account_no,
            cu.name AS customer_name,
            u.name AS author_name
       FROM communications c
       JOIN customers cu ON cu.id = c.customer_id AND cu.deleted_at IS NULL
       LEFT JOIN users u ON u.id = c.author_id
      WHERE 1 = 1${scope ? ` AND ${scope.sql}` : ''}
      ORDER BY c.created_at DESC
      LIMIT ?`,
    [...(scope?.params ?? []), limit]
  );
}

/** Customer counts per active status, plus how many customers have none set. */
export async function getStatusBreakdown(): Promise<{ statuses: LookupOption[]; unassigned: number }> {
  const user = await verifySession();

  // The scope rides on the JOIN's ON clause, so the dashboard's breakdown and its
  // "no status" count are taken over the same rows the statuses are counted from.
  const scope = customerScopeOf(user);
  const scopeJoin = scope ? ` AND ${scope.sql}` : '';
  const scopeParams = scope?.params ?? [];

  const statuses = await queryRows<LookupOption>(
    `SELECT cs.id, cs.name, cs.colour, COUNT(cu.id) AS customer_count
       FROM customer_id_statuses cs
       JOIN customers cu ON cu.customer_id_status_id = cs.id AND cu.deleted_at IS NULL${scopeJoin}
      WHERE cs.is_active = 1
      GROUP BY cs.id, cs.name, cs.colour, cs.sort_order
      ORDER BY cs.sort_order ASC`,
    scopeParams
  );

  const unassignedRow = await queryOne<{ total: number }>(
    `SELECT COUNT(*) AS total FROM customers${scope ? ' cu' : ''}
      WHERE customer_id_status_id IS NULL AND deleted_at IS NULL${scope ? ` AND ${scope.sql}` : ''}`,
    scopeParams
  );

  return { statuses, unassigned: Number(unassignedRow?.total ?? 0) };
}

/** Top industries by customer count. */
export async function getTopIndustries(limit = 8): Promise<LookupOption[]> {
  const user = await verifySession();
  const scope = customerScopeOf(user);
  const scopeJoin = scope ? ` AND ${scope.sql}` : '';

  return queryRows<LookupOption>(
    `SELECT i.id, i.name, NULL AS colour, COUNT(cu.id) AS customer_count
       FROM industries i
       JOIN customers cu ON cu.industry_id = i.id AND cu.deleted_at IS NULL${scopeJoin}
      WHERE i.is_active = 1
      GROUP BY i.id, i.name
      ORDER BY customer_count DESC, i.name ASC
      LIMIT ?`,
    [...(scope?.params ?? []), limit]
  );
}

/**
 * Counters that stay honestly at zero until quotes and documents are entered.
 * Expiry uses the documents.document_expiry_date index.
 */
export async function getWatchlist(): Promise<Watchlist> {
  const user = await verifySession();

  // Expiry uses the documents.document_expiry_date index. Every counter follows the
  // reader's customer scope, so the watchlist agrees with the records behind it.
  const scope = customerScopeOf(user);
  const scopeSql = scope ? ` AND ${scope.sql}` : '';
  const scopeParams = scope?.params ?? [];

  const row = await queryOne<{
    expiring: number;
    expired: number;
    open_quotes: number;
    no_status: number;
  }>(`SELECT
        (SELECT COUNT(*) FROM documents d
           JOIN customers cu ON cu.id = d.customer_id
          WHERE cu.deleted_at IS NULL${scopeSql}
            AND d.delete_requested_at IS NULL
            AND d.document_expiry_date IS NOT NULL
            AND d.document_expiry_date >= NOW()
            AND d.document_expiry_date <= NOW() + INTERVAL 30 DAY) AS expiring,
        (SELECT COUNT(*) FROM documents d
           JOIN customers cu ON cu.id = d.customer_id
          WHERE cu.deleted_at IS NULL${scopeSql}
            AND d.delete_requested_at IS NULL
            AND d.document_expiry_date IS NOT NULL
            AND d.document_expiry_date < NOW()) AS expired,
        (SELECT COUNT(*) FROM quotes q
           JOIN customers cu ON cu.id = q.customer_id
          WHERE cu.deleted_at IS NULL AND q.delete_requested_at IS NULL${scopeSql}
            AND q.status IN ('DRAFT', 'SENT', 'PENDING')) AS open_quotes,
        (SELECT COUNT(*) FROM customers${scope ? ' cu' : ''}
          WHERE customer_id_status_id IS NULL AND deleted_at IS NULL${scopeSql}) AS no_status`,
    [...scopeParams, ...scopeParams, ...scopeParams, ...scopeParams]
  );

  return {
    documentsExpiringSoon: Number(row?.expiring ?? 0),
    documentsExpired: Number(row?.expired ?? 0),
    openQuotes: Number(row?.open_quotes ?? 0),
    customersWithoutStatus: Number(row?.no_status ?? 0),
  };
}
