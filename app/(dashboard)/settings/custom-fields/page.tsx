import type { Metadata } from 'next';
import Link from 'next/link';

import { CustomFieldManager } from '@/components/custom-field-manager';
import { verifyAdminPage } from '@/lib/auth/dal';
import { listAllCustomFields } from '@/lib/data/custom-fields';

export const metadata: Metadata = {
  title: 'Custom fields',
};

/**
 * The custom-field library — administrators only.
 *
 * `verifyAdminPage()` 404s for everyone else, so the screen is invisible rather than a
 * dead end, and every write re-checks `isAdmin` in `lib/data/custom-fields.ts`, because
 * a 404 cannot stop a direct POST.
 *
 * Definitions are read with the switched-off ones included: this is the one screen that
 * has to show a field it is hiding from everybody else.
 */
export default async function CustomFieldsPage() {
  await verifyAdminPage();
  const fields = await listAllCustomFields();

  return (
    <div className="space-y-6">
      <div>
        <Link href="/settings" className="text-sm text-zinc-600 underline dark:text-zinc-400">
          ← Settings
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
          Custom fields
        </h1>
        <p className="mt-1 max-w-3xl text-sm text-zinc-600 dark:text-zinc-400">
          Add your own fields to customers, contacts and quotes without a code change. A field appears on the
          matching form and record page immediately; offering it as a column also puts it in the table&rsquo;s
          column picker and filters, and in the report builder. Switching a field off keeps every value it holds;
          deleting it removes them.
        </p>
      </div>

      <CustomFieldManager rows={fields} />
    </div>
  );
}
