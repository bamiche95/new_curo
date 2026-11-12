import type { Metadata } from 'next';
import Link from 'next/link';

import { MailboxManager } from '@/components/mailbox-manager';
import { MailboxSignatureManager } from '@/components/mailbox-signature-manager';
import { verifyAdminPage } from '@/lib/auth/dal';
import { listMailboxes } from '@/lib/data/exchange-mailboxes';

export const metadata: Metadata = {
  title: 'Mailboxes',
};

/**
 * The mailboxes the CRM reads.
 *
 * This screen is honest about being a foundation: it stores credentials (encrypted) and runs a
 * health check, and it says so. Reading mail into the CRM and sending through SMTP are later
 * work, and promising them here would be a promise the code does not keep.
 */
export default async function MailboxesPage() {
  const actor = await verifyAdminPage();
  const mailboxes = await listMailboxes();

  return (
    <div className="space-y-6">
      <div>
        <Link href="/settings" className="text-sm text-zinc-600 underline dark:text-zinc-400">
          ← Settings
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
          Mailboxes
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-zinc-600 dark:text-zinc-400">
          The mailboxes the CRM reads over IMAP. An administrator saves the credentials here and
          the check proves the server, the password and the folders work;{' '}
          <code className="text-xs">npm run mail:sync</code> then mirrors the folders into the CRM,
          which is what <Link href="/mail" className="underline">Mail</Link> shows. Sending uses
          the same settings, and what a message signs off with is written in the signatures
          section below.
        </p>
        <p className="mt-2 text-sm">
          <Link href="/mail" className="crm-secondary-button inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition">
            Open the mailbox →
          </Link>
        </p>
      </div>

      <section className="rounded-xl border border-zinc-200 bg-zinc-50 px-5 py-4 text-sm text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
        <h2 className="font-semibold text-zinc-900 dark:text-zinc-50">What the check does</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>
            One IMAP connection: sign in, <code className="text-xs">LIST</code> the folders, then
            remember the one flagged <code className="text-xs">\Sent</code> — or the one simply
            called Sent — so a sent copy has a home.
          </li>
          <li>
            TLS from the first byte on 993, with the certificate verified — a certificate problem
            is reported, never bypassed.
          </li>
          <li>
            Passwords are stored with AES-256-GCM under{' '}
            <code className="text-xs">EMAIL_SECRET_KEY</code> and are never shown again.
          </li>
          <li>
            A mailbox saved before IMAP keeps its EWS check until it is switched over with{' '}
            <em>Switch to IMAP</em>.
          </li>
        </ul>
      </section>

      <MailboxManager mailboxes={mailboxes} />

      <MailboxSignatureManager
        previewSender={{
          firstName: actor.firstName,
          lastName: actor.lastName,
          email: actor.email,
          jobTitle: actor.jobTitle,
        }}
        mailboxes={mailboxes.map((mailbox) => ({
          id: mailbox.id,
          name: mailbox.name,
          email: mailbox.email,
          signatureHtml: mailbox.signatureHtml,
        }))}
      />
    </div>
  );
}
