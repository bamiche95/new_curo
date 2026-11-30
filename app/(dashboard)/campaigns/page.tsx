import type { Metadata } from 'next';
import Link from 'next/link';

import { Pill } from '@/components/badges';
import { Pager } from '@/components/customer-detail/section';
import { verifySession } from '@/lib/auth/dal';
import { CAMPAIGN_STATUS_LABELS, CAMPAIGN_STATUS_TONES } from '@/lib/campaign-status';
import { listCampaigns } from '@/lib/data/campaigns';
import { describeEmailReadiness } from '@/lib/data/email-settings';
import { formatDateTime, formatNumber } from '@/lib/format';

export const metadata: Metadata = {
  title: 'Campaigns',
};

/** The page a link asks for, or the first one — a stale `?page=99` must not blank the list. */
function pageNumber(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? value[0] : value;
  const parsed = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

/**
 * Every campaign, newest first.
 *
 * The list is readable by everyone — knowing what a customer was mailed is part of
 * looking after them — while composing and sending stay administrator-only, which is
 * why the header offers a link into the report builder rather than a form that would
 * be refused on submit.
 */
export default async function CampaignsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  const user = await verifySession();
  const params = await searchParams;
  const page = pageNumber(params.page);

  const [campaigns, readiness] = await Promise.all([
    listCampaigns({ page, size: 25 }),
    user.isAdmin ? describeEmailReadiness() : Promise.resolve(null),
  ]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
            Campaigns
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-zinc-600 dark:text-zinc-400">
            A campaign is a report, emailed. Build the audience in the report builder, then choose
            Compose campaign: exactly the rows the report reaches are the rows it mails, and
            everyone reached is recorded on their customer page.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/campaigns/templates"
            className="inline-flex items-center gap-2 rounded-lg border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-900"
          >
            Templates
          </Link>
          <Link
            href="/reports"
            className="inline-flex items-center gap-2 rounded-lg bg-zinc-900 px-3 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
          >
            Build the audience
          </Link>
        </div>
      </div>

      {readiness && !readiness.ready ? (
        <section className="rounded-xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/60 dark:text-amber-200">
          <h2 className="font-semibold">Sending is not set up yet</h2>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {readiness.blockers.map((blocker) => (
              <li key={blocker}>{blocker}</li>
            ))}
          </ul>
          <p className="mt-2">
            <Link href="/settings/email" className="underline">
              Open Email &amp; campaigns
            </Link>
          </p>
        </section>
      ) : null}

      <section className="crm-panel overflow-hidden rounded-xl border">
        <div className="crm-section-heading flex items-center justify-between border-b px-5 py-3">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
            All campaigns{' '}
            <span className="font-normal text-zinc-500 dark:text-zinc-400">
              ({formatNumber(campaigns.total)})
            </span>
          </h2>
        </div>

        {campaigns.rows.length === 0 ? (
          <p className="px-5 py-8 text-sm text-zinc-500 dark:text-zinc-400">
            No campaigns yet. Build a report, then choose <strong>Compose campaign</strong> on it.
          </p>
        ) : (
          <CampaignTable rows={campaigns.rows} />
        )}

        <Pager
          page={campaigns.page}
          pageCount={campaigns.pageCount}
          hrefFor={(next) => `/campaigns?page=${next}`}
        />
      </section>
    </div>
  );
}


/**
 * The list's table, kept in the same file as the page because nothing else renders it.
 *
 * The audience column reads "sendable of total": a campaign that deliberately did not
 * mail an unsubscribed address is telling the reader something, and showing only the
 * total would hide it.
 */
function CampaignTable({ rows }: { rows: Awaited<ReturnType<typeof listCampaigns>>['rows'] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-zinc-200 text-left text-xs uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
            <th className="px-5 py-2 font-medium">Campaign</th>
            <th className="px-5 py-2 font-medium">Status</th>
            <th className="px-5 py-2 text-right font-medium">Audience</th>
            <th className="px-5 py-2 font-medium">Created</th>
            <th className="px-5 py-2 font-medium">Sent</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100 dark:divide-zinc-900">
          {rows.map((campaign) => (
            <tr key={campaign.id}>
              <td className="px-5 py-3">
                <Link
                  href={`/campaigns/${campaign.id}`}
                  className="font-medium text-zinc-900 underline-offset-2 hover:underline dark:text-zinc-50"
                >
                  {campaign.name}
                </Link>
                <p className="mt-0.5 max-w-md truncate text-xs text-zinc-500 dark:text-zinc-400">
                  {campaign.subject}
                </p>
                {campaign.reportName ? (
                  <p className="mt-0.5 text-xs text-zinc-400 dark:text-zinc-500">
                    from {campaign.reportName}
                  </p>
                ) : null}
              </td>
              <td className="whitespace-nowrap px-5 py-3">
                <Pill tone={CAMPAIGN_STATUS_TONES[campaign.status]}>
                  {CAMPAIGN_STATUS_LABELS[campaign.status]}
                </Pill>
              </td>
              <td className="whitespace-nowrap px-5 py-3 text-right text-zinc-700 dark:text-zinc-300">
                {campaign.recipientCount === 0 ? (
                  '—'
                ) : (
                  <>
                    {formatNumber(campaign.sendableCount)} of {formatNumber(campaign.recipientCount)}
                    {campaign.skippedCount > 0 ? (
                      <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                        {formatNumber(campaign.skippedCount)} not emailed
                      </span>
                    ) : null}
                  </>
                )}
              </td>
              <td className="whitespace-nowrap px-5 py-3 text-zinc-600 dark:text-zinc-400">
                {formatDateTime(campaign.createdAt)}
                {campaign.createdByName ? (
                  <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                    {campaign.createdByName}
                  </span>
                ) : null}
              </td>
              <td className="whitespace-nowrap px-5 py-3 text-zinc-600 dark:text-zinc-400">
                {campaign.sentAt ? formatDateTime(campaign.sentAt) : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
