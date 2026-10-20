/** Shapes exchanged with the transport bridge (safe to import from client components). */

export type TransportCandidate = {
  customerId: number;
  customerName: string;
  postcode: string | null;
  email: string | null;
  address: string | null;
  town: string | null;
  city: string | null;
  companyId: number;
  companyName: string | null;
  matchKind: 'exact' | 'name_only' | 'postcode_only' | 'similar';
  score: number;
};

export type TransportLink = {
  crmCustomerId: string;
  transportCustomerId: number;
  companyId: number;
  linkedBy: string;
  createdAt: string;
  customerName: string | null;
  postcode: string | null;
};

export type EnsureTransportResult = {
  status: 'linked' | 'needs_review';
  transportCustomerId: number | null;
  created: boolean;
  candidates: TransportCandidate[];
  message?: string;
};

export type ProvisioningItem = {
  id: number;
  direction: 'crm_to_transport' | 'transport_to_crm';
  company_id: number;
  crm_customer_id: string | null;
  transport_customer_id: number | null;
  status: 'pending' | 'linked' | 'needs_review' | 'error';
  candidates_json: TransportCandidate[] | string | null;
  payload_json: unknown;
  attempts: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
};

export type TransportJobRequest = {
  request_id: string;
  crm_customer_id: string;
  transport_customer_id: number;
  company_id: number;
  requested_by_crm_user: string | null;
  requested_by_name: string | null;
  job_date: string;
  job_type_id: number;
  bin_type_id: number;
  qty: number;
  priority: string;
  notes: string | null;
  site_address: string | null;
  site_postcode: string | null;
  contact_name: string | null;
  contact_phone: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  transport_job_id: number | null;
  reviewed_by: number | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  decision_note: string | null;
  created_at: string;
  updated_at: string;
  customer_name?: string | null;
  job_type_name?: string | null;
  bin_name?: string | null;
};

export type JobRequestOptions = {
  jobTypes: Array<{ id: number; label: string }>;
  binTypes: Array<{ id: number; label: string }>;
  priorities: Array<{ value: string; label: string }>;
};

export type CustomerTransportState = {
  transportCustomerId: number | null;
  syncStatus: 'none' | 'pending' | 'linked' | 'error' | 'needs_review';
  syncError: string | null;
  syncedAt: string | null;
};
