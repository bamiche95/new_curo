import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Building2, ChevronRight, CircleCheck, Mail, Pencil, Phone } from 'lucide-react';
import type { ReactNode } from 'react';

import { Pill } from '@/components/badges';
import { CustomFieldValues } from '@/components/custom-fields/custom-field-values';
import { EmailRecordButton } from '@/components/email-record-button';
import { MailExchangeList } from '@/components/mail/mail-exchange-list';
import { RecordCard } from '@/components/record-page/record-card';
import {
  RecordAvatar,
  RecordBackLink,
  RecordHeader,
  RecordMeta,
  RecordMetaItem,
} from '@/components/record-page/record-header';
import { getContact, getContactMailContext } from '@/lib/data/contacts';
import { getContactCampaigns } from '@/lib/data/campaigns';
import { getActiveCustomFields, readCustomFieldValues } from '@/lib/data/custom-fields';
import { getContactEmails } from '@/lib/data/mail-links';
import { formatDate } from '@/lib/format';
import { contactName } from '@/lib/mentions';
import { fromParam, returnLabel, withFrom } from '@/lib/return-to';

export const metadata: Metadata = {
  title: 'Contact',
};

/** One row of the read-only details list. */
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-1 py-3.5 sm:grid-cols-3 sm:gap-4">
      <dt className="text-[11px] font-semibold tracking-[0.12em] text-[#7d6c58] uppercase">
        {label}
      </dt>
      <dd className="text-sm text-[#2f2822] sm:col-span-2">{children}</dd>
    </div>
  );
}

/** Up to two initials for the avatar (presentation only). */
function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = parts[0][0] ?? '';
  const last = parts.length > 1 ? (parts[parts.length - 1][0] ?? '') : '';
  return (first + last).toUpperCase();
}

/** A `?flag=1` that is present, however it was spelled, so the banner cannot be half-shown. */
function isFlag(value: string | string[] | undefined): boolean {
  const flag = Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
  const normalised = flag.trim().toLowerCase();
  return normalised === '1' || normalised === 'true' || normalised === 'yes';
}

/**
 * A contact record.
 *
 * It always shows the customer the contact is attached to, linking through to that
 * customer's page — a contact has no life of its own outside an account.
 */
export default async function ContactDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string | string[]; emailed?: string | string[] }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  // The contacts table this contact was opened from, filters and all. Validated, so
  // the Back link can only ever point back into one of this app's lists.
  const from = fromParam(query.from);
  const contact = await getContact(id);
  if (!contact) notFound();

  const name = contactName(contact);
  // Everything the "Email" window opens with, read here so the click needs no request of its own.
  const mail = await getContactMailContext(id);
  // The campaigns this contact's own address was mailed by. Deliberately the contact's
  // row, not their customer's: a shared `info@` address belongs to one of them, and the
  // campaign was sent once, to that address.
  const campaigns = await getContactCampaigns(id);
  // The mail this contact's address has appeared in, on either side — the `contact_id` link the
  // sync records is one contact per message, so the address is what makes a colleague's copy
  // visible here too (`getContactEmails`).
  const emails = await getContactEmails(id);
  const customFields = await getActiveCustomFields('contact');
  const customValues = await readCustomFieldValues('contact', contact.id);

  return (
    <div className="crm-record mx-auto max-w-4xl space-y-5">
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
            {mail?.mailbox?.email ?? 'your mailbox'}, and a copy is filed against{' '}
            {contact.customer_name} and on this card.
          </p>
        </div>
      ) : null}

      <RecordBackLink href={from || '/contacts'} label={returnLabel(from) ?? 'Back to contacts'} />

      <RecordHeader
        eyebrow="Contact"
        title={name}
        avatar={<RecordAvatar initials={initialsOf(name)} />}
        actions={
          <>
            {mail ? <EmailRecordButton context={mail} from={from} /> : null}
            {contact.phone ? (
              <a
                href={`tel:${contact.phone}`}
                className="crm-record-secondary inline-flex items-center gap-2 rounded-full border px-3.5 py-2 text-sm font-medium transition"
              >
                <Phone aria-hidden="true" size={15} strokeWidth={1.9} />
                Call
              </a>
            ) : null}
            <Link
              href={withFrom(`/contacts/${contact.id}/edit`, from)}
              className="crm-record-primary inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition"
            >
              <Pencil aria-hidden="true" size={15} strokeWidth={2} />
              Edit contact
            </Link>
          </>
        }
        meta={
          <RecordMeta>
            <RecordMetaItem icon={<Mail size={15} strokeWidth={1.8} />} label="Email">
              {contact.email ?? 'No email'}
            </RecordMetaItem>
            <RecordMetaItem icon={<Phone size={15} strokeWidth={1.8} />} label="Phone">
              {contact.phone ?? 'No phone'}
            </RecordMetaItem>
            <RecordMetaItem icon={<Building2 size={15} strokeWidth={1.8} />} label="Account">
              <Link
                href={withFrom(`/customers/${contact.customer_id}`, from)}
                className="crm-record-link"
              >
                {contact.customer_name}
              </Link>
            </RecordMetaItem>
          </RecordMeta>
        }
      />

      <div className="grid gap-5 md:grid-cols-3">
        {/* Contact details */}
        <RecordCard title="Contact details" className="md:col-span-2">
          <dl className="divide-y divide-[#f2e8db] px-5">
            <Field label="First name">{contact.first_name ?? '—'}</Field>
            <Field label="Last name">{contact.last_name}</Field>
            <Field label="Email">{contact.email ?? '—'}</Field>
            <Field label="Phone">{contact.phone ?? '—'}</Field>
            <Field label="Vtiger #">{contact.vtiger === null ? '—' : String(contact.vtiger)}</Field>
          </dl>

          {customFields.length > 0 ? (
            <div className="border-t border-[#efe4d6] px-5 py-4">
              <h3 className="text-[11px] font-semibold tracking-[0.12em] text-[#7d6c58] uppercase">
                Additional details
              </h3>
              <div className="mt-3">
                <CustomFieldValues fields={customFields} values={customValues} />
              </div>
            </div>
          ) : null}
        </RecordCard>

        {/* Attached customer */}
        <RecordCard title="Attached to" className="h-fit">
          <div className="p-5">
            <Link
              href={withFrom(`/customers/${contact.customer_id}`, from)}
              className="group flex items-center gap-3 rounded-xl border border-[#ece0d1] bg-[#faf5ee] p-3 transition hover:border-[#d9c3a6] hover:bg-[#f6eee3]"
            >
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-[#f3ece2] text-[#8d622c]">
                <Building2 aria-hidden="true" size={18} strokeWidth={1.8} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-[#2f2822]">
                  {contact.customer_name}
                </span>
                <span className="mt-0.5 block text-xs text-[#7d6c58]">
                  Account #{contact.customer_account_no}
                </span>
              </span>
              <ChevronRight
                aria-hidden="true"
                size={16}
                strokeWidth={1.9}
                className="shrink-0 text-[#9a8974] transition group-hover:translate-x-0.5 group-hover:text-[#8d622c]"
              />
            </Link>

            <Link
              href={withFrom(`/customers/${contact.customer_id}?tab=contacts`, from)}
              className="crm-record-link mt-4 inline-block text-xs font-medium"
            >
              See every contact at {contact.customer_name}
            </Link>
          </div>
        </RecordCard>
      </div>

      {/* Mail exchanged with this contact */}
      <RecordCard
        title="Emails"
        count={emails.length > 0 ? emails.length : undefined}
        action={
          <Link
            href={withFrom(`/customers/${contact.customer_id}?tab=emails`, from)}
            className="crm-record-link text-xs font-medium"
          >
            All mail with {contact.customer_name}
          </Link>
        }
      >
        {emails.length === 0 ? (
          <p className="px-5 py-8 text-sm text-[#6b5f54]">
            Nothing has been mirrored with this contact yet, and nothing has been emailed to them
            from here.
          </p>
        ) : (
          <MailExchangeList rows={emails} />
        )}
      </RecordCard>

      {/* Marketing email this contact has received */}
      <RecordCard title="Campaigns" count={campaigns.length > 0 ? campaigns.length : undefined}>
        {campaigns.length === 0 ? (
          <p className="px-5 py-8 text-sm text-[#6b5f54]">
            This contact has not been emailed by a marketing campaign yet.
          </p>
        ) : (
          <ul className="divide-y divide-[#f2e8db]">
            {campaigns.map((campaign) => (
              <li
                key={campaign.campaignId}
                className="crm-record-row flex flex-wrap items-baseline gap-x-3 gap-y-1 px-5 py-3"
              >
                <Link
                  href={`/campaigns/${campaign.campaignId}`}
                  className="text-sm font-medium text-[#2f2822] underline-offset-2 hover:text-[#5b4023] hover:underline"
                >
                  {campaign.campaignName}
                </Link>
                <span className="text-xs text-[#7d6c58]">
                  {campaign.sentAt ? formatDate(campaign.sentAt) : 'Not sent yet'}
                </span>
                <span className="ml-auto">
                  {campaign.skipReason ? (
                    <Pill tone="warning">Not emailed</Pill>
                  ) : campaign.bouncedAt ? (
                    <Pill tone="danger">Bounced</Pill>
                  ) : campaign.clickedAt ? (
                    <Pill tone="positive">Clicked</Pill>
                  ) : campaign.openedAt ? (
                    <Pill tone="positive">Opened</Pill>
                  ) : (
                    <Pill>Emailed</Pill>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </RecordCard>
    </div>
  );
}

