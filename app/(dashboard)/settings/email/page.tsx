import type { Metadata } from 'next';
import Link from 'next/link';

import { Pill } from '@/components/badges';
import { CopyButton } from '@/components/copy-button';
import { EmailSettingsForm } from '@/components/email-settings-form';
import { verifyAdminPage } from '@/lib/auth/dal';
import {
  describeEmailReadiness,
  getEmailProviderSettings,
} from '@/lib/data/email-settings';
import { brevoWebhookUrl, requestOrigin } from '@/lib/email/origin';
import { formatDateTime } from '@/lib/format';

export const metadata: Metadata = {
  title: 'Email & campaigns',
};

/**
 * The Brevo connection, for administrators.
 *
 * The page is a mirror: everything it shows is computed from what was saved, so it can
 * never claim a state that is not true. The key and the webhook token are write-only —
 * saving one and reading one back in the same page is exactly the leak this screen is
 * designed not to have.
 */
export default async function EmailSettingsPage() {
  await verifyAdminPage();

  const [settings, readiness, origin] = await Promise.all([
    getEmailProviderSettings(),
    describeEmailReadiness(),
    requestOrigin(),
  ]);

  const webhookUrl = brevoWebhookUrl(origin);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href="/settings" className="text-sm text-zinc-600 underline dark:text-zinc-400">
            ← Settings
          </Link>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
            Email &amp; campaigns
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-zinc-600 dark:text-zinc-400">
            One Brevo account sends every campaign. Campaigns are built from a report, so the
            audience is whatever that report reaches — nothing is mailed that the report would not
            have shown.
          </p>
        </div>

        <Pill tone={readiness.ready ? 'positive' : 'warning'}>
          {readiness.ready ? 'Ready to send' : 'Not ready yet'}
        </Pill>
      </div>

      {!readiness.ready ? (
        <section className="rounded-xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/60 dark:text-amber-200">
          <h2 className="font-semibold">Before a campaign can be sent</h2>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {readiness.blockers.map((blocker) => (
              <li key={blocker}>{blocker}</li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="crm-panel rounded-xl border p-5">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Connection</h2>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          Last checked:{' '}
          {settings.lastCheckedAt ? formatDateTime(settings.lastCheckedAt) : 'never'}
          {settings.lastCheckStatus ? (
            <>
              {' — '}
              <span
                className={
                  settings.lastCheckStatus === 'ok'
                    ? 'text-emerald-700 dark:text-emerald-300'
                    : 'text-red-700 dark:text-red-300'
                }
              >
                {settings.lastCheckMessage}
              </span>
            </>
          ) : null}
        </p>

        <div className="mt-5">
          <EmailSettingsForm settings={settings} />
        </div>
      </section>

      <section className="crm-panel rounded-xl border p-5">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
          Brevo webhook (delivery statistics)
        </h2>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          Opens, clicks, bounces and unsubscribes arrive here, and none of them arrive until the
          webhook exists in Brevo. Brevo&apos;s dashboard has no screen for a{' '}
          <strong>marketing</strong> webhook — its Webhooks page lists transactional ones only —
          so registering one means calling Brevo&apos;s API. The button above does exactly that:
          it generates the token, stores it encrypted, and subscribes this address to the events
          below. Running the connection check then asks Brevo whether that webhook is still there
          and still subscribed to them.
        </p>

        <dl className="mt-4 space-y-2 text-sm">
          <div className="flex flex-wrap gap-2">
            <dt className="w-28 shrink-0 text-zinc-500 dark:text-zinc-400">URL</dt>
            <dd className="flex flex-wrap items-center gap-2">
              <span className="break-all font-mono text-xs text-zinc-900 dark:text-zinc-100">
                {webhookUrl}
              </span>
              <CopyButton value={webhookUrl} />
            </dd>
          </div>
          <div className="flex flex-wrap gap-2">
            <dt className="w-28 shrink-0 text-zinc-500 dark:text-zinc-400">Events</dt>
            <dd className="text-zinc-700 dark:text-zinc-300">
              delivered, opened, click, hard bounce, soft bounce, unsubscribed, spam. Do not add
              <em> sent</em>: Brevo does not post it, and the send is already recorded.
            </dd>
          </div>
          <div className="flex flex-wrap gap-2">
            <dt className="w-28 shrink-0 text-zinc-500 dark:text-zinc-400">Unsubscribe</dt>
            <dd className="text-zinc-700 dark:text-zinc-300">
              Every campaign footer links to <code className="text-xs">{origin}/unsubscribe</code>,
              which is public on purpose — it is clicked from an email, not from inside the CRM.
            </dd>
          </div>
        </dl>

        <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">
          Registering again is safe. Brevo&apos;s API cannot list marketing webhooks, so this CRM
          remembers the id it was given and updates that webhook in place rather than adding a
          second one, rotating the token at the same time.
        </p>
      </section>
    </div>
  );
}
