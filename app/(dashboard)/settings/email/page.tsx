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
          Delivery statistics
        </h2>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          Opens, clicks, bounces and unsubscribes reach a campaign one of two ways, and the
          connection check above reports which one this deployment uses.
        </p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-zinc-600 dark:text-zinc-400">
          <li>
            <strong>Pulled</strong> is the normal case for a CRM on the office network: the app
            asks Brevo for each campaign&apos;s report on a schedule, and the campaign pages show
            Brevo&apos;s own numbers. Nothing has to be reachable from outside, and no webhook is
            needed. <code className="text-xs">npm run email:reconcile</code> does one pull by hand.
          </li>
          <li>
            <strong>Pushed</strong> is for a deployment with a public https address: Brevo posts
            each event to the webhook below, the moment it happens.
          </li>
        </ul>

        <dl className="mt-4 space-y-2 text-sm">
          <div className="flex flex-wrap gap-2">
            <dt className="w-28 shrink-0 text-zinc-500 dark:text-zinc-400">Webhook URL</dt>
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
              Every campaign footer carries Brevo&apos;s own{' '}
              <code className="text-xs">{'{{ unsubscribe }}'}</code> merge tag, so the link is
              one Brevo generates per recipient and it keeps working whether or not this app is
              reachable. Brevo records the unsubscribe against the contact, which stops that
              address being mailed even before this CRM hears about it; the next pull of
              campaign statistics copies it into the subscription list, and from then on the
              composer skips the address. A test send has no merge tag to resolve, so it uses{' '}
              <code className="text-xs">{`${origin}/unsubscribe`}</code> instead — or no link at
              all when that address is not reachable from the internet.
            </dd>
          </div>
        </dl>

        <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">
          Registering again is safe. Brevo&apos;s API cannot list marketing webhooks, so this CRM
          remembers the id it was given and updates that webhook in place rather than adding a
          second one, rotating the token at the same time. On a CRM the internet cannot reach, the
          button refuses rather than registering a webhook that would fail every delivery.
        </p>
      </section>
    </div>
  );
}
