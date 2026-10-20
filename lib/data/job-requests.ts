import 'server-only';

import { verifySession } from '@/lib/auth/dal';
import { queryOne } from '@/lib/db';
import {
  getJobRequestOptions,
  listTransportJobRequests,
  searchTransportCustomers,
  transportIsConfigured,
} from '@/lib/transport/client';
import type {
  CustomerTransportState,
  JobRequestOptions,
  TransportCandidate,
  TransportJobRequest,
} from '@/lib/transport/types';

type TransportStateRow = {
  transport_customer_id: number | null;
  transport_sync_status: CustomerTransportState['syncStatus'];
  transport_sync_error: string | null;
  transport_synced_at: Date | null;
};

/** The CRM-side pairing state, read without crossing into the transport database. */
export async function getCustomerTransportState(
  customerId: string
): Promise<CustomerTransportState> {
  await verifySession();

  const row = await queryOne<TransportStateRow>(
    `SELECT transport_customer_id, transport_sync_status, transport_sync_error, transport_synced_at
       FROM customers
      WHERE id = ?
      LIMIT 1`,
    [customerId]
  );

  return {
    transportCustomerId: row?.transport_customer_id ?? null,
    syncStatus: row?.transport_sync_status ?? 'none',
    syncError: row?.transport_sync_error ?? null,
    syncedAt: row?.transport_synced_at ? row.transport_synced_at.toISOString() : null,
  };
}

export async function getCustomerJobRequests(customerId: string): Promise<{
  rows: TransportJobRequest[];
  error: string | null;
}> {
  await verifySession();
  if (!transportIsConfigured()) {
    return {
      rows: [],
      error: 'Transport is not configured. Set TRANSPORT_API_URL and TRANSPORT_BRIDGE_SECRET.',
    };
  }

  const result = await listTransportJobRequests(customerId);
  if (!result.ok) return { rows: [], error: result.error };
  if (!Array.isArray(result.data.rows)) {
    return { rows: [], error: 'Transport returned an unexpected job-request response.' };
  }
  return { rows: result.data.rows, error: null };
}

export async function getTransportJobRequestOptions(): Promise<{
  options: JobRequestOptions | null;
  error: string | null;
}> {
  await verifySession();
  const result = await getJobRequestOptions();
  if (!result.ok) return { options: null, error: result.error };
  if (!Array.isArray(result.data.jobTypes) || !Array.isArray(result.data.binTypes)) {
    return { options: null, error: 'Transport returned unexpected job-request options.' };
  }
  return { options: result.data, error: null };
}

export async function getTransportCandidates(input: {
  name: string;
  postcode: string | null;
}): Promise<{ candidates: TransportCandidate[]; error: string | null }> {
  await verifySession();
  const result = await searchTransportCustomers(input);
  if (!result.ok) return { candidates: [], error: result.error };
  if (!Array.isArray(result.data.candidates)) {
    return { candidates: [], error: 'Transport returned an unexpected candidate response.' };
  }
  return { candidates: result.data.candidates, error: null };
}
