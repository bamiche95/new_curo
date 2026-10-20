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
    'mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100';

  return (
    <div className="space-y-4">
      <SectionCard title="Transport link">
        <div className="space-y-4 px-5 py-4">
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <SyncPill status={transport.syncStatus} />
            {linked ? (
              <span className="text-zinc-700 dark:text-zinc-300">
                Transport customer <strong>#{transport.transportCustomerId}</strong>
              </span>
            ) : (
              <span className="text-zinc-600 dark:text-zinc-400">
                This account is not paired with a RECMAN transport customer yet.
              </span>
            )}
            {transport.syncedAt ? (
              <span className="text-xs text-zinc-500 dark:text-zinc-400">
                Synced {formatDate(new Date(transport.syncedAt))}
              </span>
            ) : null}
          </div>

          {transport.syncError ? (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-200">
              {transport.syncError}
            </p>
          ) : null}

          {!linked ? (
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => run(() => retryCustomerTransportSyncAction(customerId))}
                disabled={pending}
                className="crm-primary-button rounded-lg px-3 py-1.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50"
              >
                {pending ? 'Trying…' : 'Retry pairing'}
              </button>
              <span className="text-xs text-zinc-500 dark:text-zinc-400">
                Pairing runs automatically when the status is marked to sync (Customer). A name-only match
                needs a decision below.
              </span>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => run(() => retryCustomerTransportSyncAction(customerId))}
              disabled={pending}
              className="rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-900"
            >
              {pending ? 'Checking…' : 'Re-check pairing'}
            </button>
          )}

          {!linked && candidates.length > 0 ? (
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                Candidate transport customers
              </h3>
              <ul className="mt-2 divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                {candidates.map((candidate) => (
                  <li
                    key={candidate.customerId}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
                  >
                    <div>
                      <p className="font-medium text-zinc-900 dark:text-zinc-100">
                        #{candidate.customerId} · {candidate.customerName}
                      </p>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        {[candidate.postcode, candidate.town ?? candidate.city, candidate.companyName]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                      <p className="text-xs text-zinc-400 dark:text-zinc-500">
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
                      className="rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs font-medium transition hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-900"
                    >
                      Link this one
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {candidatesError ? (
            <p className="text-xs text-zinc-500 dark:text-zinc-400">Candidates unavailable: {candidatesError}</p>
          ) : null}

          {message ? (
            <p
              role="status"
              className={
                message.tone === 'ok'
                  ? 'rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800 dark:border-green-900 dark:bg-green-950/50 dark:text-green-300'
                  : 'rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300'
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
              <label className="text-sm text-zinc-700 dark:text-zinc-300">
                Job date
                <input
                  type="date"
                  name="jobDate"
                  required
                  defaultValue={new Date().toISOString().slice(0, 10)}
                  className={inputClass}
                />
              </label>

              <label className="text-sm text-zinc-700 dark:text-zinc-300">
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

              <label className="text-sm text-zinc-700 dark:text-zinc-300">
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

              <label className="text-sm text-zinc-700 dark:text-zinc-300">
                Quantity
                <input type="number" name="qty" min={1} max={100} defaultValue={1} className={inputClass} />
              </label>

              <label className="text-sm text-zinc-700 dark:text-zinc-300">
                Priority
                <select name="priority" defaultValue="5" className={inputClass}>
                  {options.priorities.map((priority) => (
                    <option key={priority.value} value={priority.value}>
                      {priority.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="text-sm text-zinc-700 dark:text-zinc-300">
                Site postcode
                <input
                  type="text"
                  name="sitePostcode"
                  defaultValue={customerPostcode ?? ''}
                  maxLength={20}
                  className={inputClass}
                />
              </label>

              <label className="text-sm text-zinc-700 dark:text-zinc-300 sm:col-span-2">
                Site address
                <input
                  type="text"
                  name="siteAddress"
                  defaultValue={customerAddress ?? ''}
                  maxLength={255}
                  className={inputClass}
                />
              </label>

              <label className="text-sm text-zinc-700 dark:text-zinc-300">
                Contact name
                <input type="text" name="contactName" maxLength={255} className={inputClass} />
              </label>

              <label className="text-sm text-zinc-700 dark:text-zinc-300">
                Contact phone
                <input type="text" name="contactPhone" maxLength={50} className={inputClass} />
              </label>
            </div>

            <label className="block text-sm text-zinc-700 dark:text-zinc-300">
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
              className="crm-primary-button rounded-lg px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60"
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
          <ul className="divide-y divide-zinc-200 border-t border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
            {requests.map((request) => (
              <li key={request.request_id} className="flex flex-wrap items-start justify-between gap-3 px-5 py-4 text-sm">
                <div>
                  <p className="font-medium text-zinc-900 dark:text-zinc-100">
                    {request.job_type_name ?? `Job type #${request.job_type_id}`} ·{' '}
                    {request.bin_name ?? `Bin #${request.bin_type_id}`} × {request.qty}
                  </p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    {formatDate(new Date(`${request.job_date}T00:00:00`))} · priority {request.priority}
                    {request.requested_by_name ? ` · requested by ${request.requested_by_name}` : ''}
                  </p>
                  {request.notes ? (
                    <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-300">{request.notes}</p>
                  ) : null}
                  {request.decision_note ? (
                    <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                      Decision: {request.decision_note}
                    </p>
                  ) : null}
                </div>
                <div className="flex items-center gap-3">
                  {request.transport_job_id ? (
                    <span className="text-xs text-zinc-500 dark:text-zinc-400">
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

