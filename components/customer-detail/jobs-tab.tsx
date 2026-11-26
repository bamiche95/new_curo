'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';

import { Pill } from '@/components/badges';
import { EmptyRow, SectionCard } from '@/components/customer-detail/section';
import {
  linkTransportCandidateAction,
  requestTransportJobAction,
  retryCustomerTransportSyncAction,
} from '@/lib/job-request-actions';
import { formatDate } from '@/lib/format';
import type {
  CustomerTransportState,
  JobRequestOptions,
  TransportCandidate,
  TransportJobRequest,
} from '@/lib/transport/types';

const REQUEST_TONES: Record<TransportJobRequest['status'], 'neutral' | 'positive' | 'warning' | 'danger'> = {
  pending: 'warning',
  approved: 'positive',
  rejected: 'danger',
  cancelled: 'neutral',
};

const MATCH_LABELS: Record<TransportCandidate['matchKind'], string> = {
  exact: 'Exact name + postcode',
  name_only: 'Name only',
  postcode_only: 'Postcode only',
  similar: 'Similar name',
};

function SyncPill({ status }: { status: CustomerTransportState['syncStatus'] }) {
  if (status === 'linked') return <Pill tone="positive">Linked</Pill>;
  if (status === 'pending') return <Pill tone="warning">Pending</Pill>;
  if (status === 'needs_review') return <Pill tone="warning">Needs review</Pill>;
  if (status === 'error') return <Pill tone="danger">Sync error</Pill>;
  return <Pill>Not linked</Pill>;
}

/**
 * The customer's transport panel: the live link state, manual candidate resolution,
 * the request form and the queue's readback. Approving happens in the transport app;
 * this tab only ever shows the request's current status.
 */
export function JobsTab({
  customerId,
  customerAddress,
  customerPostcode,
  transport,
  requests,
  requestsError,
  options,
  optionsError,
  candidates,
  candidatesError,
}: {
  customerId: string;
  customerAddress: string | null;
  customerPostcode: string | null;
  transport: CustomerTransportState;
  requests: TransportJobRequest[];
  requestsError: string | null;
  options: JobRequestOptions | null;
  optionsError: string | null;
  candidates: TransportCandidate[];
  candidatesError: string | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const linked = transport.syncStatus === 'linked' && Boolean(transport.transportCustomerId);

  const run = (operation: () => Promise<{ ok: boolean; message?: string; error?: string }>) => {
    setMessage(null);
    startTransition(async () => {
      const result = await operation();
      setMessage(
        result.ok
          ? { tone: 'ok', text: result.message ?? 'Done.' }
          : { tone: 'error', text: result.error ?? 'That did not work.' }
      );
      router.refresh();
    });
  };
  const submitRequest = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setFormError(null);

    startTransition(async () => {
      const result = await requestTransportJobAction({
        customerId,
        jobDate: String(data.get('jobDate') ?? ''),
        jobTypeId: Number(data.get('jobTypeId')),
        binTypeId: Number(data.get('binTypeId')),
        qty: Number(data.get('qty')),
        priority: String(data.get('priority') ?? '5'),
        notes: String(data.get('notes') ?? ''),
        siteAddress: String(data.get('siteAddress') ?? ''),
        sitePostcode: String(data.get('sitePostcode') ?? ''),
        contactName: String(data.get('contactName') ?? ''),
        contactPhone: String(data.get('contactPhone') ?? ''),
      });
      if (result.ok) {
        form.reset();
        setMessage({ tone: 'ok', text: result.message });
        router.refresh();
      } else {
        setFormError(result.error);
      }
    });
  };

  const inputClass =
    'mt-1 w-full rounded-xl border border-[#e2d3bd] bg-white px-3 py-2 text-sm text-[#2f2822] outline-none transition focus:border-[#c67f3e] focus:ring-2 focus:ring-[#f0d9bd]';

  return (
    <div className="space-y-4">
      <SectionCard title="Transport link">
        <div className="space-y-4 px-5 py-4">
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <SyncPill status={transport.syncStatus} />
            {linked ? (
              <span className="text-[#3d342c]">
                Transport customer <strong>#{transport.transportCustomerId}</strong>
              </span>
            ) : (
              <span className="text-[#6b5f54]">
                This account is not paired with a RECMAN transport customer yet.
              </span>
            )}
            {transport.syncedAt ? (
              <span className="text-xs text-[#7d6c58]">
                Synced {formatDate(new Date(transport.syncedAt))}
              </span>
            ) : null}
          </div>

          {transport.syncError ? (
            <p className="rounded-xl border border-[#f0d9b5] bg-[#fdf6e7] px-3 py-2 text-xs text-[#7a4b12]">
              {transport.syncError}
            </p>
          ) : null}

          {!linked ? (
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => run(() => retryCustomerTransportSyncAction(customerId))}
                disabled={pending}
                className="crm-record-primary rounded-full px-3.5 py-1.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50"
              >
                {pending ? 'Trying…' : 'Retry pairing'}
              </button>
              <span className="text-xs text-[#7d6c58]">
                Pairing runs automatically when the status is marked to sync (Customer). A name-only match
                needs a decision below.
              </span>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => run(() => retryCustomerTransportSyncAction(customerId))}
              disabled={pending}
              className="crm-record-secondary rounded-full border px-3 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-50"
            >
              {pending ? 'Checking…' : 'Re-check pairing'}
            </button>
          )}

          {!linked && candidates.length > 0 ? (
            <div>
              <h3 className="text-[11px] font-semibold tracking-[0.12em] text-[#7d6c58] uppercase">
                Candidate transport customers
              </h3>
              <ul className="mt-2 divide-y divide-[#f2e8db] overflow-hidden rounded-xl border border-[#efe4d6]">
                {candidates.map((candidate) => (
                  <li
                    key={candidate.customerId}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
                  >
                    <div>
                      <p className="font-medium text-[#2f2822]">
                        #{candidate.customerId} · {candidate.customerName}
                      </p>
                      <p className="text-xs text-[#7d6c58]">
                        {[candidate.postcode, candidate.town ?? candidate.city, candidate.companyName]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                      <p className="text-xs text-[#7d6c58]">
                        {MATCH_LABELS[candidate.matchKind]} · score {candidate.score}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() =>
                        run(() =>
                          linkTransportCandidateAction({
                            customerId,
                            transportCustomerId: candidate.customerId,
                          })
                        )
                      }
                      className="crm-record-secondary rounded-full border px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-50"
                    >
                      Link this one
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {candidatesError ? (
            <p className="text-xs text-[#7d6c58]">Candidates unavailable: {candidatesError}</p>
          ) : null}

          {message ? (
            <p
              role="status"
              className={
                message.tone === 'ok'
                  ? 'rounded-xl border border-[#cfe3d3] bg-[#eef6ef] px-3 py-2 text-sm text-[#2f5c37]'
                  : 'rounded-xl border border-[#eed5d0] bg-[#fdf1ef] px-3 py-2 text-sm text-[#8c3a30]'
              }
            >
              {message.text}
            </p>
          ) : null}
        </div>
      </SectionCard>

      <SectionCard title="Job requests" count={requests.length}>
        {!linked ? (
          <EmptyRow>Link this customer to transport before raising a job request.</EmptyRow>
        ) : !options ? (
          <EmptyRow>{optionsError ?? 'Job request options are unavailable.'}</EmptyRow>
        ) : (
          <form onSubmit={submitRequest} className="space-y-4 px-5 py-4">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <label className="text-sm text-[#3d342c]">
                Job date
                <input
                  type="date"
                  name="jobDate"
                  required
                  defaultValue={new Date().toISOString().slice(0, 10)}
                  className={inputClass}
                />
              </label>

              <label className="text-sm text-[#3d342c]">
                Job type
                <select name="jobTypeId" required defaultValue="" className={inputClass}>
                  <option value="">Choose…</option>
                  {options.jobTypes.map((type) => (
                    <option key={type.id} value={type.id}>
                      {type.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="text-sm text-[#3d342c]">
                Bin type
                <select name="binTypeId" required defaultValue="" className={inputClass}>
                  <option value="">Choose…</option>
                  {options.binTypes.map((type) => (
                    <option key={type.id} value={type.id}>
                      {type.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="text-sm text-[#3d342c]">
                Quantity
                <input type="number" name="qty" min={1} max={100} defaultValue={1} className={inputClass} />
              </label>

              <label className="text-sm text-[#3d342c]">
                Priority
                <select name="priority" defaultValue="5" className={inputClass}>
                  {options.priorities.map((priority) => (
                    <option key={priority.value} value={priority.value}>
                      {priority.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="text-sm text-[#3d342c]">
                Site postcode
                <input
                  type="text"
                  name="sitePostcode"
                  defaultValue={customerPostcode ?? ''}
                  maxLength={20}
                  className={inputClass}
                />
              </label>

              <label className="text-sm text-[#3d342c] sm:col-span-2">
                Site address
                <input
                  type="text"
                  name="siteAddress"
                  defaultValue={customerAddress ?? ''}
                  maxLength={255}
                  className={inputClass}
                />
              </label>

              <label className="text-sm text-[#3d342c]">
                Contact name
                <input type="text" name="contactName" maxLength={255} className={inputClass} />
              </label>

              <label className="text-sm text-[#3d342c]">
                Contact phone
                <input type="text" name="contactPhone" maxLength={50} className={inputClass} />
              </label>
            </div>

            <label className="block text-sm text-[#3d342c]">
              Notes for transport
              <textarea name="notes" rows={3} maxLength={4000} className={inputClass} />
            </label>

            {formError ? (
              <p role="alert" className="text-sm text-red-700 dark:text-red-300">
                {formError}
              </p>
            ) : null}

            <button
              type="submit"
              disabled={pending}
              className="crm-record-primary rounded-full px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60"
            >
              {pending ? 'Sending…' : 'Send request to transport'}
            </button>
          </form>
        )}
        {requestsError ? <EmptyRow>{requestsError}</EmptyRow> : null}

        {!requestsError && requests.length === 0 ? (
          <EmptyRow>No job requests raised from the CRM yet.</EmptyRow>
        ) : null}

        {requests.length > 0 ? (
          <ul className="divide-y divide-[#f2e8db] border-t border-[#efe4d6]">
            {requests.map((request) => (
              <li key={request.request_id} className="flex flex-wrap items-start justify-between gap-3 px-5 py-4 text-sm">
                <div>
                  <p className="font-medium text-[#2f2822]">
                    {request.job_type_name ?? `Job type #${request.job_type_id}`} ·{' '}
                    {request.bin_name ?? `Bin #${request.bin_type_id}`} × {request.qty}
                  </p>
                  <p className="text-xs text-[#7d6c58]">
                    {formatDate(new Date(`${request.job_date}T00:00:00`))} · priority {request.priority}
                    {request.requested_by_name ? ` · requested by ${request.requested_by_name}` : ''}
                  </p>
                  {request.notes ? (
                    <p className="mt-1 text-xs text-[#6b5f54]">{request.notes}</p>
                  ) : null}
                  {request.decision_note ? (
                    <p className="mt-1 text-xs text-[#7d6c58]">
                      Decision: {request.decision_note}
                    </p>
                  ) : null}
                </div>
                <div className="flex items-center gap-3">
                  {request.transport_job_id ? (
                    <span className="text-xs text-[#7d6c58]">
                      Transport job #{request.transport_job_id}
                    </span>
                  ) : null}
                  <Pill tone={REQUEST_TONES[request.status]}>{request.status}</Pill>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </SectionCard>
    </div>
  );
}

