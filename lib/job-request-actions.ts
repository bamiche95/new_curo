'use server';

import { randomUUID } from 'crypto';
import { revalidatePath } from 'next/cache';

import { verifySession } from '@/lib/auth/dal';
import { queryOne } from '@/lib/db';
import { createTransportJobRequest, linkTransportCustomer } from '@/lib/transport/client';
import { syncCrmCustomerToTransport, markCustomerTransportLinked } from '@/lib/transport/sync';

type ActionResult = { ok: true; message: string } | { ok: false; error: string };

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function revalidateCustomer(customerId: string): void {
  revalidatePath(`/customers/${customerId}`);
  revalidatePath('/customers');
}

/**
 * Raises a job request against the linked transport customer.
 *
 * The request id is generated here and is the idempotency key, so retrying a timed-out
 * submit cannot create two transport jobs. The transport queue remains the source of
 * truth until an administrator approves it.
 */
export async function requestTransportJobAction(input: {
  customerId: string;
  jobDate: string;
  jobTypeId: number;
  binTypeId: number;
  qty: number;
  priority: string;
  notes?: string;
  siteAddress?: string;
  sitePostcode?: string;
  contactName?: string;
  contactPhone?: string;
}): Promise<ActionResult> {
  const actor = await verifySession();
  const customerId = typeof input?.customerId === 'string' ? input.customerId : '';
  if (!customerId) return { ok: false, error: 'Missing customer.' };

  const linked = await queryOne<{
    transport_customer_id: number | null;
    transport_sync_status: string;
    name: string;
    email: string | null;
    address: string | null;
    postcode: string | null;
  }>(
    `SELECT cu.transport_customer_id, cu.transport_sync_status, cu.name, cu.email,
            (SELECT a.address FROM customer_addresses a WHERE a.customer_id = cu.id ORDER BY a.is_default DESC, a.id ASC LIMIT 1) AS address,
            (SELECT a.postcode FROM customer_addresses a WHERE a.customer_id = cu.id ORDER BY a.is_default DESC, a.id ASC LIMIT 1) AS postcode
       FROM customers cu
      WHERE cu.id = ? AND cu.deleted_at IS NULL
      LIMIT 1`,
    [customerId]
  );

  if (!linked) return { ok: false, error: 'Customer not found.' };
  if (
    linked.transport_sync_status !== 'linked' ||
    !Number.isInteger(linked.transport_customer_id) ||
    !linked.transport_customer_id
  ) {
    return {
      ok: false,
      error: 'This customer is not linked to transport yet. Link it from the panel above first.',
    };
  }

  const jobDate = text(input.jobDate, 10);
  if (!DATE.test(jobDate) || Number.isNaN(Date.parse(`${jobDate}T00:00:00Z`))) {
    return { ok: false, error: 'Choose a valid job date.' };
  }

  const jobTypeId = Number(input.jobTypeId);
  const binTypeId = Number(input.binTypeId);
  const qty = Number(input.qty);
  const priority = String(input.priority ?? '5');
  if (!Number.isInteger(jobTypeId) || jobTypeId <= 0) {
    return { ok: false, error: 'Choose a job type.' };
  }
  if (!Number.isInteger(binTypeId) || binTypeId <= 0) {
    return { ok: false, error: 'Choose a bin type.' };
  }
  if (!Number.isInteger(qty) || qty < 1 || qty > 100) {
    return { ok: false, error: 'Quantity must be between 1 and 100.' };
  }
  if (!/^(?:[1-9]|10)$/.test(priority)) {
    return { ok: false, error: 'Choose a priority between 1 and 10.' };
  }

  const result = await createTransportJobRequest({
    requestId: randomUUID(),
    crmCustomerId: customerId,
    transportCustomerId: linked.transport_customer_id,
    requestedBy: { id: actor.id, name: actor.name },
    jobDate,
    jobTypeId,
    binTypeId,
    qty,
    priority,
    notes: text(input.notes, 4000) || null,
    siteAddress: text(input.siteAddress, 255) || linked.address,
    sitePostcode: text(input.sitePostcode, 20) || linked.postcode,
    contactName: text(input.contactName, 255) || null,
    contactPhone: text(input.contactPhone, 50) || null,
  });

  if (!result.ok) return { ok: false, error: result.error };

  revalidateCustomer(customerId);
  return {
    ok: true,
    message: result.data.duplicate
      ? 'That request was already received by transport.'
      : 'Request sent to transport. An administrator will approve it.',
  };
}
/** Retries the CRM→transport find-or-create after a pending/error sync. */
export async function retryCustomerTransportSyncAction(
  customerId: string
): Promise<ActionResult> {
  await verifySession();
  if (!customerId) return { ok: false, error: 'Missing customer.' };

  const result = await syncCrmCustomerToTransport(customerId);
  revalidateCustomer(customerId);

  switch (result.status) {
    case 'linked':
      return { ok: true, message: `Linked to transport customer #${result.transportCustomerId}.` };
    case 'skipped':
      return { ok: false, error: result.reason };
    case 'needs_review':
      return { ok: false, error: result.message };
    case 'pending':
      return { ok: false, error: result.message };
  }
}

/** Resolves a needs-review item by linking one of the ranked candidates. */
export async function linkTransportCandidateAction(input: {
  customerId: string;
  transportCustomerId: number;
}): Promise<ActionResult> {
  const actor = await verifySession();
  const customerId = typeof input?.customerId === 'string' ? input.customerId : '';
  const transportCustomerId = Number(input?.transportCustomerId);
  if (!customerId || !Number.isInteger(transportCustomerId) || transportCustomerId <= 0) {
    return { ok: false, error: 'Choose a valid transport customer.' };
  }

  const customer = await queryOne<{ id: string }>(
    `SELECT id FROM customers WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
    [customerId]
  );
  if (!customer) return { ok: false, error: 'Customer not found.' };

  const linked = await linkTransportCustomer({ crmCustomerId: customerId, transportCustomerId });
  if (!linked.ok) return { ok: false, error: linked.error };

  await markCustomerTransportLinked({
    customerId,
    transportCustomerId,
    actorId: actor.id,
    description: `Linked manually to transport customer #${transportCustomerId} by ${actor.name}.`,
  });

  revalidateCustomer(customerId);
  return {
    ok: true,
    message: linked.data.alreadyLinked
      ? 'That pair was already linked.'
      : `Linked to transport customer #${transportCustomerId}.`,
  };
}

