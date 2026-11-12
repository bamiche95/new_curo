import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

import { IndustryBadge, Pill, StatusBadge } from '@/components/badges';
import { CampaignsTab } from '@/components/customer-detail/campaigns-tab';
import { CommentsTab } from '@/components/customer-detail/comments-tab';
import { ContactsTab } from '@/components/customer-detail/contacts-tab';
import { DetailsTab } from '@/components/customer-detail/details-tab';
import { DocumentsTab } from '@/components/customer-detail/documents-tab';
import { EmailsTab } from '@/components/customer-detail/emails-tab';
import { JobsTab } from '@/components/customer-detail/jobs-tab';
import { QuotesTab } from '@/components/customer-detail/quotes-tab';
import { CustomerTabs, tabKey } from '@/components/customer-detail/tabs';
import { UpdatesTab } from '@/components/customer-detail/updates-tab';
import { verifySession } from '@/lib/auth/dal';
import { getCustomerCampaigns } from '@/lib/data/campaigns';
import { getActiveCustomFields, readCustomFieldValues } from '@/lib/data/custom-fields';
import {
  getCustomer,
  getCustomerActivity,
  getCustomerAddresses,
  getCustomerCommunications,
  getCustomerContacts,
  getCustomerQuotes,
  getCustomerTabCounts,
  getLookupOptions,
  getMentionablePeople,
} from '@/lib/data/customers';
import { getCustomerDocuments } from '@/lib/data/documents';
import {
  getCustomerTransportState,
  getCustomerJobRequests,
  getTransportCandidates,
  getTransportJobRequestOptions,
} from '@/lib/data/job-requests';
import { getCustomerEmails } from '@/lib/data/mail-links';
import { formatNumber } from '@/lib/format';
import { fromParam, returnLabel, withFrom } from '@/lib/return-to';

export const metadata: Metadata = {
  title: 'Customer',
};

type SearchParams = {
  tab?: string | string[];
  page?: string | string[];
  activityPage?: string | string[];
  /** The customers table this record was opened from, so Back can restore it. */
  from?: string | string[];
};

function firstValue(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

function pageNumber(value: string | string[] | undefined): number {
  const parsed = Number.parseInt(firstValue(value), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

/** Up to two initials for the avatar (presentation only). */
function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = parts[0][0] ?? '';
  const last = parts.length > 1 ? (parts[parts.length - 1][0] ?? '') : '';
  return (first + last).toUpperCase();
}

const iconClass = 'h-4 w-4 shrink-0';

function MailIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className={iconClass} aria-hidden>
      <rect x="2.5" y="4.5" width="15" height="11" rx="2" />
      <path d="m3 6 7 5 7-5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function PhoneIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className={iconClass} aria-hidden>
      <path
        d="M5 3h2.5l1.2 3.3-1.6 1.1a8.5 8.5 0 0 0 4.5 4.5l1.1-1.6L16 11.5V14a2 2 0 0 1-2 2A11 11 0 0 1 3 5a2 2 0 0 1 2-2Z"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ChatIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className={iconClass} aria-hidden>
      <path d="M4 4.5h12a1.5 1.5 0 0 1 1.5 1.5v6A1.5 1.5 0 0 1 16 13.5H9l-3.5 3v-3H4A1.5 1.5 0 0 1 2.5 12V6A1.5 1.5 0 0 1 4 4.5Z" strokeLinejoin="round" />
    </svg>
  );
}

function PencilIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className={iconClass} aria-hidden>
      <path d="m12.5 4.5 3 3L7 16H4v-3l8.5-8.5Z" strokeLinejoin="round" />
    </svg>
  );
}

/** A small stat tile in the profile header. */
function Stat({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-zinc-200/80 bg-zinc-50/60 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900/40">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white text-zinc-500 shadow-sm ring-1 ring-zinc-200 dark:bg-zinc-900 dark:text-zinc-400 dark:ring-zinc-800">
        {icon}
      </span>
      <div className="min-w-0">
        <dt className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
          {label}
        </dt>
        <dd className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">{children}</dd>
      </div>
    </div>
  );
}

/**
 * A customer record, split into tabs (Details · Contacts · Quotes · Jobs · Updates ·
 * Comments · Documents).
 *
 * The tab lives in the URL (`?tab=…`), so every tab is a shareable deep link and the
 * back button works; only the active tab's data is fetched. Details edits every field
 * in place with the same pencil, Server Action and audit trail as the customers table.
 */
export default async function CustomerDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { id } = await params;
  const customer = await getCustomer(id);
  if (!customer) notFound();

  // An archived customer is only visible to an administrator — they are the ones
  // who decide whether to restore it or delete it for good.
  const user = await verifySession();
  if (customer.deleted_at && !user.isAdmin) notFound();

  const query = await searchParams;
  const tab = tabKey(query.tab);
  // The table this record was opened from, filters and all. Validated, so the Back
  // link can only ever point back into one of this app's lists.
  const from = fromParam(query.from);

  const counts = await getCustomerTabCounts(id);

  let content: ReactNode = null;

  if (tab === 'details') {
    const [addresses, lookups, customFields, customValues] = await Promise.all([
      getCustomerAddresses(id),
      getLookupOptions(),
      getActiveCustomFields('customer'),
      readCustomFieldValues('customer', id),
    ]);
    content = (
      <DetailsTab
        customer={customer}
        addresses={addresses}
        statuses={lookups.statuses}
        industries={lookups.industries}
        owners={lookups.owners}
        customFields={customFields}
        customValues={customValues}
      />
    );
  } else if (tab === 'contacts') {
    content = <ContactsTab customerId={id} contacts={await getCustomerContacts(id)} />;
  } else if (tab === 'emails') {
    content = (
      <EmailsTab
        customerId={id}
        emails={await getCustomerEmails(id, { page: pageNumber(query.page) })}
        from={from}
      />
    );
  } else if (tab === 'quotes') {
    content = (
      <QuotesTab customerId={id} quotes={await getCustomerQuotes(id)} isAdmin={user.isAdmin} />
    );
  } else if (tab === 'jobs') {
    const [transport, requestData, optionData, candidateData] = await Promise.all([
      getCustomerTransportState(id),
      getCustomerJobRequests(id),
      getTransportJobRequestOptions(),
      getTransportCandidates({ name: customer.name, postcode: customer.postcode }),
    ]);
    content = (
      <JobsTab
        customerId={id}
        customerAddress={customer.address}
        customerPostcode={customer.postcode}
        transport={transport}
        requests={requestData.rows}
        requestsError={requestData.error}
        options={optionData.options}
        optionsError={optionData.error}
        candidates={candidateData.candidates}
        candidatesError={candidateData.error}
      />
    );
  } else if (tab === 'updates') {
    content = (
      <UpdatesTab
        customerId={id}
        activity={await getCustomerActivity(id, { page: pageNumber(query.activityPage) })}
        from={from}
      />
    );
  } else if (tab === 'campaigns') {
    content = <CampaignsTab customerId={id} campaigns={await getCustomerCampaigns(id)} />;
  } else if (tab === 'comments') {
    const timelinePage = pageNumber(query.page);
    const [communications, contacts, people] = await Promise.all([
      getCustomerCommunications(id, { page: timelinePage }),
      getCustomerContacts(id),
      getMentionablePeople(),
    ]);
    content = (
      <CommentsTab
        customerId={id}
        communications={communications}
        contacts={contacts}
        people={people}
        page={timelinePage}
        viewerId={user.id}
        from={from}
      />
    );
  } else {
    content = (
      <DocumentsTab
        customerId={id}
        documents={await getCustomerDocuments(id)}
        from={from}
      />
    );
  }

  return (
    <div className="space-y-6">
      {customer.deleted_at ? (
        <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/60 dark:text-amber-200">
          <span
            className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-200 text-xs font-bold text-amber-900 dark:bg-amber-900 dark:text-amber-100"
            aria-hidden
          >
            !
          </span>
          <p>
            <strong className="font-semibold">Archived.</strong> This customer is hidden from the customers table,
            the dashboard and the picklists while it waits for a decision.{' '}
            <Link href="/customers/archived" className="font-medium underline underline-offset-2">
              Review archived customers
            </Link>
            .
          </p>
        </div>
      ) : null}

      <Link
        href={from || '/customers'}
        className="inline-flex items-center gap-1 text-sm text-zinc-500 transition hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-50"
      >
        <span aria-hidden>←</span> {returnLabel(from) ?? 'Back to customers'}
      </Link>

      <div className="rounded-2xl border border-zinc-200/80 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-950">
        <div className="h-24 rounded-t-2xl bg-gradient-to-r from-zinc-900 via-zinc-700 to-zinc-500 dark:from-zinc-800 dark:via-zinc-700 dark:to-zinc-600" />

        <div className="px-6 pb-6">
          <div className="-mt-10 flex flex-wrap items-end justify-between gap-4">
            <div className="flex h-20 w-20 items-center justify-center rounded-2xl border-4 border-white bg-zinc-900 text-2xl font-semibold tracking-tight text-white shadow-md dark:border-zinc-950 dark:bg-zinc-100 dark:text-zinc-900">
              {initialsOf(customer.name)}
            </div>

            <Link
              href={withFrom(`/customers/${customer.id}/edit`, from)}
              className="inline-flex items-center gap-2 rounded-lg bg-zinc-900 px-3 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
            >
              <PencilIcon /> Edit customer
            </Link>
          </div>

          <h1 className="mt-4 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
            {customer.name}
          </h1>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <StatusBadge name={customer.status_name} colour={customer.status_colour} />
            <IndustryBadge name={customer.industry_name} />
            {customer.transport_sync_status === 'linked' ? (
              <span title={`Transport customer #${customer.transport_customer_id ?? ''}`}>
                <Pill tone="positive">Transport linked</Pill>
              </span>
            ) : customer.transport_sync_status === 'pending' ? (
              <span title={customer.transport_sync_error ?? 'Waiting to sync with transport'}>
                <Pill tone="warning">Transport pending</Pill>
              </span>
            ) : customer.transport_sync_status === 'needs_review' ? (
              <span title={customer.transport_sync_error ?? 'Choose a transport candidate on the Jobs tab'}>
                <Pill tone="warning">Transport review</Pill>
              </span>
            ) : customer.transport_sync_status === 'error' ? (
              <span title={customer.transport_sync_error ?? 'The last transport sync failed'}>
                <Pill tone="danger">Transport error</Pill>
              </span>
            ) : null}
            {customer.assigned_to_name ?? customer.assigned_group_name ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-2.5 py-0.5 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
                <span className="font-medium">
                  {customer.assigned_to_name ?? customer.assigned_group_name}
                </span>
                {customer.assigned_to_name ? null : (
                  <span className="rounded-full bg-zinc-100 px-1.5 text-[10px] uppercase tracking-wide text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                    group
                  </span>
                )}
              </span>
            ) : null}
            {customer.vtiger_account_id ? (
              <span className="text-xs text-zinc-400 dark:text-zinc-500">
                Vtiger #{customer.vtiger_account_id}
              </span>
            ) : null}
          </div>

          <dl className="mt-5 grid gap-3 sm:grid-cols-3">
            <Stat icon={<MailIcon />} label="Email">
              {customer.email ?? '—'}
            </Stat>
            <Stat icon={<PhoneIcon />} label="Phone">
              {customer.phone ?? '—'}
            </Stat>
            <Stat icon={<ChatIcon />} label="Communications">
              {formatNumber(counts.comments)}
            </Stat>
          </dl>
        </div>

        <div className="border-t border-zinc-200/80 dark:border-zinc-800">
          <CustomerTabs customerId={customer.id} active={tab} counts={counts} from={from} />
        </div>
      </div>

      {content}
    </div>
  );
}