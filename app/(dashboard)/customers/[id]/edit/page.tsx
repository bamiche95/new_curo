import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { CustomerForm, type CustomerFormValues } from '@/components/customer-form';
import { verifySession } from '@/lib/auth/dal';
import { customFieldFormValues } from '@/lib/custom-fields';
import { getActiveCustomFields, readCustomFieldValues } from '@/lib/data/custom-fields';
import { getCustomer, getLookupOptions } from '@/lib/data/customers';
import { fromParam, withFrom } from '@/lib/return-to';

export const metadata: Metadata = {
  title: 'Edit customer',
};

/** Up to two initials for the avatar (presentation only). */
function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = parts[0][0] ?? '';
  const last = parts.length > 1 ? (parts[parts.length - 1][0] ?? '') : '';
  return (first + last).toUpperCase();
}

function HistoryIcon() {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      className="mt-0.5 h-4 w-4 shrink-0"
      aria-hidden
    >
      <circle cx="10" cy="10" r="7" />
      <path d="M10 6v4l2.5 1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Edit screen: the same form as the create screen, pre-filled from the customer and
 * its primary address. Archived customers are not editable — an administrator has to
 * restore them first — so this 404s for them, exactly like a missing record.
 */
export default async function EditCustomerPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string | string[] }>;
}) {
  const { id } = await params;
  const from = fromParam((await searchParams).from);

  const customer = await getCustomer(id);
  if (!customer || customer.deleted_at) notFound();

  await verifySession();
  const { statuses, industries, owners } = await getLookupOptions();
  const customFields = await getActiveCustomFields('customer');
  const customValues = customFieldFormValues(
    customFields,
    await readCustomFieldValues('customer', customer.id)
  );

  const values: CustomerFormValues = {
    name: customer.name,
    email: customer.email ?? '',
    phone: customer.phone ?? '',
    statusId: customer.status_id ?? '',
    industryId: customer.industry_id ?? '',
    owner: customer.assigned_to
      ? `user:${customer.assigned_to}`
      : customer.assigned_group_id
        ? `group:${customer.assigned_group_id}`
        : '',
    address: customer.address ?? '',
    address_line2: customer.address_line2 ?? '',
    town: customer.town ?? '',
    city: customer.city ?? '',
    county: customer.county ?? '',
    postcode: customer.postcode ?? '',
    country: customer.country ?? '',
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Link
        href={withFrom(`/customers/${customer.id}`, from)}
        className="inline-flex items-center gap-1 text-sm text-zinc-500 transition hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-50"
      >
        <span aria-hidden>←</span> Back to {customer.name}
      </Link>

      <header className="flex items-center gap-4 rounded-2xl border border-zinc-200/80 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-zinc-900 text-lg font-semibold tracking-tight text-white shadow-sm dark:bg-zinc-100 dark:text-zinc-900">
          {initialsOf(customer.name)}
        </div>
        <div className="min-w-0">
          <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            Editing
          </p>
          <h1 className="truncate text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
            Edit customer
          </h1>
          <p className="truncate text-sm text-zinc-600 dark:text-zinc-400">{customer.name}</p>
        </div>
      </header>

      <div className="flex items-start gap-2.5 rounded-xl border border-zinc-200/80 bg-zinc-50 px-4 py-3 text-sm text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-400">
        <HistoryIcon />
        <p>Every change is recorded on the customer&apos;s Updates tab.</p>
      </div>

      <CustomerForm
        mode="edit"
        customerId={customer.id}
        values={values}
        statuses={statuses}
        industries={industries}
        owners={owners}
        customFields={customFields}
        customValues={customValues}
        from={from}
      />
    </div>
  );
}