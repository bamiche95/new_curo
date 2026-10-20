import 'server-only';

import { randomUUID } from 'crypto';

import { queryOne, run } from '@/lib/db';
import { ensureTransportCustomer } from '@/lib/transport/client';

type SyncRow = {
  id: string;
  account_no: string;
  name: string;
  email: string | null;
  phone: string | null;
  deleted_at: Date | null;
  status_code: string | null;
  syncs_to_transport: number | null;
  transport_sync_status: 'none' | 'pending' | 'linked' | 'error' | 'needs_review';
  address: string | null;
  address_line2: string | null;
  town: string | null;
  city: string | null;
  county: string | null;
  postcode: string | null;
  country: string | null;
};

export type CustomerSyncResult =
  | { status: 'skipped'; reason: string }
  | { status: 'linked'; transportCustomerId: number }
  | { status: 'needs_review'; message: string }
  | { status: 'pending'; message: string };

const CUSTOMER_SYNC_SELECT = `
  SELECT cu.id, cu.account_no, cu.name, cu.email, cu.phone, cu.deleted_at,
         cu.transport_sync_status,
         cs.code AS status_code, cs.syncs_to_transport,
         (SELECT a.address FROM customer_addresses a WHERE a.customer_id = cu.id ORDER BY a.is_default DESC, a.id ASC LIMIT 1) AS address,
         (SELECT a.address_line2 FROM customer_addresses a WHERE a.customer_id = cu.id ORDER BY a.is_default DESC, a.id ASC LIMIT 1) AS address_line2,
         (SELECT a.town FROM customer_addresses a WHERE a.customer_id = cu.id ORDER BY a.is_default DESC, a.id ASC LIMIT 1) AS town,
         (SELECT a.city FROM customer_addresses a WHERE a.customer_id = cu.id ORDER BY a.is_default DESC, a.id ASC LIMIT 1) AS city,
         (SELECT a.county FROM customer_addresses a WHERE a.customer_id = cu.id ORDER BY a.is_default DESC, a.id ASC LIMIT 1) AS county,
         (SELECT a.postcode FROM customer_addresses a WHERE a.customer_id = cu.id ORDER BY a.is_default DESC, a.id ASC LIMIT 1) AS postcode,
         (SELECT a.country FROM customer_addresses a WHERE a.customer_id = cu.id ORDER BY a.is_default DESC, a.id ASC LIMIT 1) AS country
    FROM customers cu
    LEFT JOIN customer_id_statuses cs ON cs.id = cu.customer_id_status_id
   WHERE cu.id = ?
   LIMIT 1`;

async function loadSyncRow(customerId: string): Promise<SyncRow | undefined> {
  return queryOne<SyncRow>(CUSTOMER_SYNC_SELECT, [customerId]);
}

async function setSyncState(
  customerId: string,
  input: {
    status: SyncRow['transport_sync_status'];
    transportCustomerId?: number | null;
    error?: string | null;
  }
): Promise<void> {
  await run(
    `UPDATE customers
        SET transport_sync_status = ?,
            transport_customer_id = COALESCE(?, transport_customer_id),
            transport_sync_error = ?,
            transport_synced_at = CASE WHEN ? = 'linked' THEN NOW() ELSE transport_synced_at END
      WHERE id = ?`,
    [
      input.status,
      input.transportCustomerId ?? null,
      input.error ?? null,
      input.status,
      customerId,
    ]
  );
}

async function logTransportActivity(
  customerId: string,
  actorId: string | null,
  action: string,
  description: string
): Promise<void> {
  await run(
    `INSERT INTO customer_activity
       (id, customer_id, action, entity_type, entity_id, description, actor_id)
     VALUES (?, ?, ?, 'CUSTOMER', ?, ?, ?)`,
    [randomUUID(), customerId, action, customerId, description, actorId]
  );
}
/**
 * Saves the CRM row first, then asks transport to find-or-create its counterpart.
 *
 * A transport failure never rejects the CRM operation. It leaves the customer in
 * `pending` (or `needs_review`) with the reason shown on the Jobs tab, and the retry
 * button posts the same idempotency key.
 */
export async function syncCrmCustomerToTransport(
  customerId: string,
  options: { force?: boolean } = {}
): Promise<CustomerSyncResult> {
  const row = await loadSyncRow(customerId);
  if (!row) return { status: 'skipped', reason: 'Customer not found.' };
  if (row.deleted_at) return { status: 'skipped', reason: 'Archived customers are not synced.' };
  if (!options.force && !row.syncs_to_transport) {
    return {
      status: 'skipped',
      reason: 'This status is not marked as a live transport customer.',
    };
  }

  const result = await ensureTransportCustomer({
    id: row.id,
    accountNo: row.account_no,
    name: row.name,
    email: row.email,
    phone: row.phone,
    statusCode: row.status_code,
    address: row.address,
    addressLine2: row.address_line2,
    town: row.town,
    city: row.city,
    county: row.county,
    postcode: row.postcode,
    country: row.country,
  });

  if (!result.ok) {
    const status = result.unavailable || !result.status ? 'pending' : 'error';
    await setSyncState(customerId, { status, error: result.error });
    return { status: 'pending', message: result.error };
  }

  if (result.data.status === 'needs_review') {
    const message =
      result.data.message || 'Several transport customers could match this account.';
    await setSyncState(customerId, { status: 'needs_review', error: message });
    return { status: 'needs_review', message };
  }

  const transportCustomerId = Number(result.data.transportCustomerId);
  if (!Number.isInteger(transportCustomerId) || transportCustomerId <= 0) {
    const message = 'Transport did not return a customer id.';
    await setSyncState(customerId, { status: 'error', error: message });
    return { status: 'pending', message };
  }

  await setSyncState(customerId, {
    status: 'linked',
    transportCustomerId,
    error: null,
  });

  if (row.transport_sync_status !== 'linked') {
    await logTransportActivity(
      customerId,
      null,
      'TRANSPORT_LINKED',
      result.data.created
        ? `Linked to new transport customer #${transportCustomerId}.`
        : `Linked to existing transport customer #${transportCustomerId}.`
    );
  }

  return { status: 'linked', transportCustomerId };
}

/** Used by the transport->CRM endpoint after it adopts or creates a CRM account. */
export async function markCustomerTransportLinked(input: {
  customerId: string;
  transportCustomerId: number;
  actorId?: string | null;
  description?: string;
}): Promise<void> {
  await setSyncState(input.customerId, {
    status: 'linked',
    transportCustomerId: input.transportCustomerId,
    error: null,
  });
  await logTransportActivity(
    input.customerId,
    input.actorId ?? null,
    'TRANSPORT_LINKED',
    input.description ?? `Linked to transport customer #${input.transportCustomerId}.`
  );
}

