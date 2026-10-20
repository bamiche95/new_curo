import 'server-only';

import { CRM_BRIDGE_SECRET_HEADER } from '@/lib/transport/bridge-auth';
import type {
  CustomerTransportState,
  EnsureTransportResult,
  JobRequestOptions,
  ProvisioningItem,
  TransportCandidate,
  TransportJobRequest,
  TransportLink,
} from '@/lib/transport/types';

export type TransportResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; status?: number; unavailable?: boolean };

type Config = { url: string; secret: string };

export function transportIsConfigured(): boolean {
  return Boolean(process.env.TRANSPORT_API_URL?.trim() && process.env.TRANSPORT_BRIDGE_SECRET?.trim());
}

function config(): Config | null {
  const url = process.env.TRANSPORT_API_URL?.trim().replace(/\/$/, '') ?? '';
  const secret = process.env.TRANSPORT_BRIDGE_SECRET?.trim() ?? '';
  if (!url || !secret) return null;
  return { url, secret };
}

async function callTransport<T>(
  path: string,
  init: { method?: string; body?: unknown } = {}
): Promise<TransportResult<T>> {
  const cfg = config();
  if (!cfg) {
    return {
      ok: false,
      error:
        'The transport bridge is not configured. Set TRANSPORT_API_URL and TRANSPORT_BRIDGE_SECRET.',
      unavailable: true,
    };
  }

  try {
    const response = await fetch(`${cfg.url}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        accept: 'application/json',
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        [CRM_BRIDGE_SECRET_HEADER]: cfg.secret,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      cache: 'no-store',
      signal: AbortSignal.timeout(8_000),
    });

    const data = (await response.json().catch(() => null)) as
      | (T & { error?: string; message?: string })
      | null;

    if (!response.ok) {
      return {
        ok: false,
        error:
          data?.error ||
          data?.message ||
          (response.status === 401
            ? 'The transport bridge rejected the shared secret.'
            : `Transport returned HTTP ${response.status}.`),
        status: response.status,
        unavailable: response.status >= 500,
      };
    }

    return { ok: true, data: (data ?? {}) as T };
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    return {
      ok: false,
      error: timedOut
        ? 'The transport app did not respond within 8 seconds.'
        : 'The transport app is unavailable right now.',
      unavailable: true,
    };
  }
}
export type CrmCustomerBridgePayload = {
  id: string;
  accountNo?: string | null;
  name: string;
  email?: string | null;
  phone?: string | null;
  statusCode?: string | null;
  address?: string | null;
  addressLine2?: string | null;
  town?: string | null;
  city?: string | null;
  county?: string | null;
  postcode?: string | null;
  country?: string | null;
};

export function ensureTransportCustomer(
  customer: CrmCustomerBridgePayload
): Promise<TransportResult<EnsureTransportResult>> {
  return callTransport<EnsureTransportResult>('/api/bridge/customers/ensure', {
    method: 'POST',
    body: { companyId: 1, customer },
  });
}

export function searchTransportCustomers(input: {
  name: string;
  postcode?: string | null;
}): Promise<TransportResult<{ candidates: TransportCandidate[]; exactCount: number }>> {
  return callTransport('/api/bridge/customers/search', {
    method: 'POST',
    body: { companyId: 1, name: input.name, postcode: input.postcode ?? null },
  });
}

export function linkTransportCustomer(input: {
  crmCustomerId: string;
  transportCustomerId: number;
  customer?: CrmCustomerBridgePayload;
}): Promise<TransportResult<{ transportCustomerId: number; alreadyLinked: boolean }>> {
  return callTransport('/api/bridge/links', {
    method: 'POST',
    body: {
      companyId: 1,
      crmCustomerId: input.crmCustomerId,
      transportCustomerId: input.transportCustomerId,
      customer: input.customer,
    },
  });
}

export function getTransportLink(
  crmCustomerId: string
): Promise<TransportResult<{ link: TransportLink | null }>> {
  return callTransport(`/api/bridge/links?crmCustomerId=${encodeURIComponent(crmCustomerId)}`);
}

export function listProvisioning(input: {
  status?: 'pending' | 'needs_review' | 'error' | 'all';
  limit?: number;
} = {}): Promise<TransportResult<{ rows: ProvisioningItem[] }>> {
  const params = new URLSearchParams();
  if (input.status) params.set('status', input.status);
  if (input.limit) params.set('limit', String(input.limit));
  const query = params.toString();
  return callTransport(`/api/bridge/provisioning${query ? `?${query}` : ''}`);
}

export function retryTransportProvisioning(
  id: number,
  transportCustomerId?: number
): Promise<TransportResult<EnsureTransportResult>> {
  return callTransport(`/api/bridge/provisioning/${id}/retry`, {
    method: 'POST',
    body: transportCustomerId ? { transportCustomerId } : {},
  });
}

export function listTransportJobRequests(
  crmCustomerId: string
): Promise<TransportResult<{ rows: TransportJobRequest[] }>> {
  return callTransport(
    `/api/bridge/job-requests?crmCustomerId=${encodeURIComponent(crmCustomerId)}&status=all`
  );
}

export function createTransportJobRequest(input: {
  requestId: string;
  crmCustomerId: string;
  transportCustomerId: number;
  requestedBy: { id: string; name: string };
  jobDate: string;
  jobTypeId: number;
  binTypeId: number;
  qty: number;
  priority: string;
  notes?: string | null;
  siteAddress?: string | null;
  sitePostcode?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
}): Promise<TransportResult<{ request: TransportJobRequest; duplicate: boolean }>> {
  return callTransport('/api/bridge/job-requests', {
    method: 'POST',
    body: { ...input, companyId: 1 },
  });
}

export function getJobRequestOptions(): Promise<TransportResult<JobRequestOptions>> {
  return callTransport('/api/bridge/job-request-options');
}

export type { CustomerTransportState };

