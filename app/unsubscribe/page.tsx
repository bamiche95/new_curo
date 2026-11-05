import type { Metadata } from 'next';

import { getSubscription, normaliseEmail } from '@/lib/email/subscriptions';

import { UnsubscribeForm } from './unsubscribe-form';

export const metadata: Metadata = {
  title: 'Unsubscribe',
  // Never indexed: the URL carries an email address.
  robots: { index: false, follow: false },
};

/**
 * The page a campaign's footer links to.
 *
 * Public by design (see `proxy.ts`) and deliberately quiet: it shows the address it
 * was given, explains what unsubscribing does and does not stop, and waits for a click.
 * Unsubscribing on the GET would be acted on by link scanners that fetch every URL in
 * a message before the recipient has opened it.
 *
 * Nothing here says whether the address belongs to a customer — the state of the
 * consent list is all it reports.
 */
export default async function UnsubscribePage({
  searchParams,
}: {
  searchParams: Promise<{ e?: string | string[] }>;
}) {
  const params = await searchParams;
  const raw = Array.isArray(params.e) ? params.e[0] : params.e;
  const email = normaliseEmail(raw);
  const subscription = email ? await getSubscription(email) : null;

  return (
    <main className="flex flex-1 items-center justify-center bg-zinc-50 px-4 py-16 dark:bg-black">
      <div className="w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-8 shadow-sm dark:border-zinc-800 dark:bg-zinc-950">
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
          Marketing email
        </h1>

        {subscription?.status === 'unsubscribed' ? (
          <p
            role="status"
            className="mt-4 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
          >
            {subscription.email} is already unsubscribed. You will not receive further marketing
            email from us.
          </p>
        ) : (
          <>
            <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
              Unsubscribing stops marketing campaigns. Quotes, invoices and order updates still
              reach you, because they are part of the service you asked for.
            </p>
            <UnsubscribeForm email={email ?? ''} />
          </>
        )}

        <p className="mt-6 text-xs text-zinc-500 dark:text-zinc-500">
          If this page did not open with your address, type it in the box above — a forwarded copy
          of an email keeps the original recipient&apos;s link.
        </p>
      </div>
    </main>
  );
}
