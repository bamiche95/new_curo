import type { Metadata } from 'next';
import Link from 'next/link';

import { MailboxManager } from '@/components/mailbox-manager';
import { verifyAdminPage } from '@/lib/auth/dal';
import { listMailboxes } from '@/lib/data/exchange-mailboxes';

export const metadata: Metadata = {
  title: 'Exchange mailboxes',
};

/**
 * The Exchange 2016 mailboxes the CRM may one day use.
 *
 * This screen is honest about being a foundation: it stores credentials (encrypted) and
 * runs a health check, and it says so. Sending through Exchange and reading replies are
 * later work, and promising them here would be a promise the code does not keep.
 */
export default async function MailboxesPage() {
  await verifyAdminPage();
  const mailboxes = await listMailboxes();

  return (
    <div className="space-y-6">
      <div>
        <Link href="/settings" className="text-sm text-zinc-600 underline dark:text-zinc-400">
          ← Settings
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
          Exchange mailboxes
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-zinc-600 dark:text-zinc-400">
          Mailboxes on your Exchange 2016 server. Today these are used for one thing: verifying
          that the server, the credentials and the Inbox work. Nothing is sent from them yet and no
          message is read.
        </p>
      </div>

      <section className="rounded-xl border border-zinc-200 bg-zinc-50 px-5 py-4 text-sm text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
        <h2 className="font-semibold text-zinc-900 dark:text-zinc-50">What the check does</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>Two SOAP calls to EWS: <code className="text-xs">GetFolder</code> on the Inbox, then <code className="text-xs">FindItem</code> for one item.</li>
          <li>HTTPS only, TLS always verified — a certificate problem is reported, never bypassed.</li>
          <li>Passwords are stored with AES-256-GCM under <code className="text-xs">EMAIL_SECRET_KEY</code> and are never shown again.</li>
        </ul>
      </section>

      <MailboxManager mailboxes={mailboxes} />
    </div>
  );
}
