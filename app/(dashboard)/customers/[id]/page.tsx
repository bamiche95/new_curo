import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Archive, CircleCheck, Mail, MessageSquare, Pencil, Phone } from 'lucide-react';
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
import { EmailRecordButton } from '@/components/email-record-button';
import {
  RecordAvatar,
  RecordBackLink,
  RecordHeader,
  RecordMeta,
  RecordMetaItem,
} from '@/components/record-page/record-header';
import { verifySession } from '@/lib/auth/dal';
import { getCustomerCampaigns } from '@/lib/data/campaigns';
import { getActiveCustomFields, readCustomFieldValues } from '@/lib/data/custom-fields';
import {
  getCustomer,
  getCustomerActivity,
  getCustomerAddresses,
  getCustomerCommunications,
  getCustomerContacts,
  getCustomerMailContext,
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
  /** The tab the record is showing; anything unrecognised falls back to the first. */
  tab?: string | string[];
  /** Set by a send, so the page can say the message went. */
  emailed?: string | string[];
  page?: string | string[];
  activityPage?: string | string[];
  /** The customers table this record was opened from, so Back can restore it. */
  from?: string | string[];
};

function firstValue(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

/** A `?flag=1` that is present, however it was spelled, so the banner cannot be half-shown. */
function isFlag(value: string | string[] | undefined): boolean {
  const flag = firstValue(value).trim().toLowerCase();
  return flag === '1' || flag === 'true' || flag === 'yes';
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

/**
 * A customer record, split into tabs (Details, Contacts, Emails, Quotes, Jobs,
 * Updates, Campaigns, Comments, Documents).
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

  // Everything the "Email" window opens with, read here so the click needs no request of its own.
  const mail = await getCustomerMailContext(id);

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
    <div className="crm-record mx-auto w-full max-w-[1440px] space-y-5">
      {customer.deleted_at ? (
        <div className="flex items-start gap-3 rounded-2xl border border-[#f0d9b5] bg-[#fdf6e7] px-4 py-3 text-sm text-[#7a4b12]">
          <span
            aria-hidden="true"
            className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-[#f3e2c4] text-[#8a5a1f]"
          >
            <Archive size={14} strokeWidth={2} />
          </span>
          <p>
            <strong className="font-semibold">Archived.</strong> This customer is hidden from the
            customers table, the dashboard and the picklists while it waits for a decision.{' '}
            <Link href="/customers/archived" className="crm-record-link font-medium">
              Review archived customers
            </Link>
            .
          </p>
        </div>
      ) : null}

      {isFlag(query.emailed) ? (
        <div className="flex items-start gap-3 rounded-2xl border border-[#cfe3d3] bg-[#eef6ef] px-4 py-3 text-sm text-[#2f5c37]">
          <CircleCheck
            aria-hidden="true"
            className="mt-0.5 shrink-0 text-[#4d8a5a]"
            size={17}
            strokeWidth={2}
          />
          <p>
            <strong className="font-semibold">Sent.</strong> Your message went from{' '}
            {mail?.mailbox?.email ?? 'your mailbox'}, and a copy is filed in their{' '}
            <Link
              href={withFrom(`/customers/${customer.id}?tab=emails`, from)}
              className="crm-record-link font-medium"
            >
              emails
            </Link>
            .
          </p>
        </div>
      ) : null}

      <RecordBackLink
        href={from || '/customers'}
        label={returnLabel(from) ?? 'Back to customers'}
      />

      <RecordHeader
        eyebrow={`Customer · Account #${customer.account_no}`}
        title={customer.name}
        avatar={<RecordAvatar initials={initialsOf(customer.name)} />}
        actions={
          <>
            {mail ? <EmailRecordButton context={mail} from={from} tab={tab} /> : null}
            <Link
              href={withFrom(`/customers/${customer.id}/edit`, from)}
              className="crm-record-primary inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition"
            >
              <Pencil aria-hidden="true" size={15} strokeWidth={2} />
              Edit customer
            </Link>
          </>
        }
        badges={
          <>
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
              <span
                title={
                  customer.transport_sync_error ??
                  'Choose a transport candidate on the Jobs tab'
                }
              >
                <Pill tone="warning">Transport review</Pill>
              </span>
            ) : customer.transport_sync_status === 'error' ? (
              <span title={customer.transport_sync_error ?? 'The last transport sync failed'}>
                <Pill tone="danger">Transport error</Pill>
              </span>
            ) : null}
            {customer.assigned_to_name ?? customer.assigned_group_name ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#e5d7c5] bg-[#fffdf9] px-2.5 py-0.5 text-xs text-[#6b5f54]">
                <span className="font-medium text-[#2f2822]">
                  {customer.assigned_to_name ?? customer.assigned_group_name}
                </span>
                {customer.assigned_to_name ? null : (
                  <span className="rounded-full bg-[#f3ece2] px-1.5 text-[10px] tracking-wide text-[#8d622c] uppercase">
                    group
                  </span>
                )}
              </span>
            ) : null}
            {customer.vtiger_account_id ? (
              <span className="text-xs text-[#7d6c58]">Vtiger #{customer.vtiger_account_id}</span>
            ) : null}
          </>
        }
        meta={
          <RecordMeta>
            <RecordMetaItem icon={<Mail size={15} strokeWidth={1.8} />} label="Email">
              {customer.email ?? '—'}
            </RecordMetaItem>
            <RecordMetaItem icon={<Phone size={15} strokeWidth={1.8} />} label="Phone">
              {customer.phone ?? '—'}
            </RecordMetaItem>
            <RecordMetaItem
              icon={<MessageSquare size={15} strokeWidth={1.8} />}
              label="Communications"
            >
              {formatNumber(counts.comments)}
            </RecordMetaItem>
          </RecordMeta>
        }
        footer={
          <div className="border-t border-[#efe4d6] p-3 sm:px-4">
            <CustomerTabs customerId={customer.id} active={tab} counts={counts} from={from} />
          </div>
        }
      />

      {content}
    </div>
  );
}
