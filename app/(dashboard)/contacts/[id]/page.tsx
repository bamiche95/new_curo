import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

import { getContact } from '@/lib/data/contacts';
import { contactName } from '@/lib/mentions';

export const metadata: Metadata = {
  title: 'Contact',
};

/** Up to two initials for the avatar (presentation only). */
function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = parts[0][0] ?? '';
  const last = parts.length > 1 ? (parts[parts.length - 1][0] ?? '') : '';
  return (first + last).toUpperCase();
}

/** One row of the read-only details list. */
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-1 py-3 sm:grid-cols-3 sm:gap-4">
      <dt className="text-xs font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">{label}</dt>
      <dd className="text-sm text-zinc-900 sm:col-span-2 dark:text-zinc-100">{children}</dd>
    </div>
  );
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

function BuildingIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className={iconClass} aria-hidden>
      <path d="M4 17V4.5A1.5 1.5 0 0 1 5.5 3h5A1.5 1.5 0 0 1 12 4.5V17M12 8h2.5A1.5 1.5 0 0 1 16 9.5V17M2.5 17h15" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M7 6.5h2M7 9.5h2M7 12.5h2" strokeLinecap="round" />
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

function ChevronRight() {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" className={iconClass} aria-hidden>
      <path d="m8 5 5 5-5 5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const cardClass =
  'rounded-2xl border border-zinc-200/80 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-950';

const secondaryBtn =
  'inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm font-medium text-zinc-700 shadow-sm transition hover:border-zinc-300 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:border-zinc-700 dark:hover:bg-zinc-800';

/**
 * A contact record.
 *
 * It always shows the customer the contact is attached to, linking through to that
 * customer's page — a contact has no life of its own outside an account.
 */
export default async function ContactDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const contact = await getContact(id);
  if (!contact) notFound();

  const name = contactName(contact);

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <Link
        href="/contacts"
        className="inline-flex items-center gap-1 text-sm text-zinc-500 transition hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-50"
      >
        <span aria-hidden>←</span> Back to contacts
      </Link>

      {/* Profile header */}
      <div className={`${cardClass} overflow-hidden`}>
        <div className="h-24 bg-gradient-to-r from-zinc-900 via-zinc-700 to-zinc-500 dark:from-zinc-800 dark:via-zinc-700 dark:to-zinc-600" />
        <div className="px-6 pb-6">
          <div className="-mt-10 flex flex-wrap items-end justify-between gap-4">
            <div className="flex h-20 w-20 items-center justify-center rounded-2xl border-4 border-white bg-zinc-900 text-2xl font-semibold tracking-tight text-white shadow-md dark:border-zinc-950 dark:bg-zinc-100 dark:text-zinc-900">
              {initialsOf(name)}
            </div>

            <div className="flex flex-wrap gap-2">
              {contact.email ? (
                <a href={`mailto:${contact.email}`} className={secondaryBtn}>
                  <MailIcon /> Email
                </a>
              ) : null}
              {contact.phone ? (
                <a href={`tel:${contact.phone}`} className={secondaryBtn}>
                  <PhoneIcon /> Call
                </a>
              ) : null}
              <Link
                href={`/contacts/${contact.id}/edit`}
                className="inline-flex items-center gap-2 rounded-lg bg-zinc-900 px-3 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
              >
                <PencilIcon /> Edit contact
              </Link>
            </div>
          </div>

          <h1 className="mt-4 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">{name}</h1>

          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-zinc-600 dark:text-zinc-400">
            <span className="inline-flex items-center gap-1.5">
              <MailIcon /> {contact.email ?? 'No email'}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <PhoneIcon /> {contact.phone ?? 'No phone'}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <BuildingIcon /> {contact.customer_name}
            </span>
          </div>
        </div>
      </div>

      <div className="grid gap-6 md:grid-cols-3">
        {/* Contact details */}
        <section className={`${cardClass} p-6 md:col-span-2`}>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Contact details</h2>
          <dl className="mt-2 divide-y divide-zinc-100 dark:divide-zinc-900">
            <Field label="First name">{contact.first_name ?? '—'}</Field>
            <Field label="Last name">{contact.last_name}</Field>
            <Field label="Email">{contact.email ?? '—'}</Field>
            <Field label="Phone">{contact.phone ?? '—'}</Field>
            <Field label="Vtiger #">{contact.vtiger === null ? '—' : String(contact.vtiger)}</Field>
          </dl>
        </section>

        {/* Attached customer */}
        <section className={`${cardClass} h-fit p-6`}>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Attached to</h2>

          <Link
            href={`/customers/${contact.customer_id}`}
            className="group mt-4 flex items-center gap-3 rounded-xl border border-zinc-200 p-3 transition hover:border-zinc-300 hover:bg-zinc-50 dark:border-zinc-800 dark:hover:border-zinc-700 dark:hover:bg-zinc-900"
          >
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
              <BuildingIcon />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-zinc-900 dark:text-zinc-50">
                {contact.customer_name}
              </span>
              <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                Account #{contact.customer_account_no}
              </span>
            </span>
            <span className="text-zinc-400 transition group-hover:translate-x-0.5 group-hover:text-zinc-700 dark:group-hover:text-zinc-200">
              <ChevronRight />
            </span>
          </Link>

          <Link
            href={`/customers/${contact.customer_id}?tab=contacts`}
            className="mt-4 inline-block text-xs font-medium text-zinc-600 underline-offset-2 hover:text-zinc-900 hover:underline dark:text-zinc-400 dark:hover:text-zinc-50"
          >
            See every contact at {contact.customer_name}
          </Link>
        </section>
      </div>
    </div>
  );
}