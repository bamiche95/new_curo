import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

import { Pill } from '@/components/badges';
import { CampaignSendPanel } from '@/components/campaign-send-panel';
import { Pager } from '@/components/customer-detail/section';
import { verifySession } from '@/lib/auth/dal';
import {
  CAMPAIGN_STATUS_LABELS,
  CAMPAIGN_STATUS_TONES,
  isEditableCampaignStatus,
} from '@/lib/campaign-status';
import { getCampaign, getCampaignEvents, getCampaignRecipients } from '@/lib/data/campaigns';
import { describeEmailReadiness } from '@/lib/data/email-settings';
import { formatDateTime, formatNumber } from '@/lib/format';

export const metadata: Metadata = {
  title: 'Campaign',
};

/** The page a link asks for, or the first one — a stale `?page=99` must not blank the table. */
function pageNumber(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? value[0] : value;
  const parsed = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

/** One fact in the campaign's header: a label and its value. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
        {label}
      </dt>
      <dd className="mt-0.5 text-sm text-zinc-900 dark:text-zinc-100">{children}</dd>
    </div>
  );
}

/**
 * One campaign: what it said, who it reached, and what happened.
 *
 * The page is the record, so it never hides a failure: a run that stopped mid-pipeline
 * shows Brevo's own reason, and the send button offers to continue rather than to start
 * again.
 */
export default async function CampaignDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  const user = await verifySession();
  const { id } = await params;
  const query = await searchParams;

  const campaign = await getCampaign(id);
  if (!campaign) notFound();

  const page = pageNumber(query.page);
  const [recipients, events, readiness] = await Promise.all([
    getCampaignRecipients(id, { page, size: 50 }),
    getCampaignEvents(id, 20),
    user.isAdmin ? describeEmailReadiness() : Promise.resolve(null),
  ]);

  const finished = campaign.status === 'sent' || campaign.status === 'cancelled';

  return (
    <div className="space-y-6">
      <div>
        <Link href="/campaigns" className="text-sm text-zinc-600 underline dark:text-zinc-400">
          ← Campaigns
        </Link>

        <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
              {campaign.name}
            </h1>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{campaign.subject}</p>
          </div>

          <div className="flex items-center gap-2">
            <Pill tone={CAMPAIGN_STATUS_TONES[campaign.status]}>
              {CAMPAIGN_STATUS_LABELS[campaign.status]}
            </Pill>
            {isEditableCampaignStatus(campaign.status) ? (
              <Link
                href={`/campaigns/${campaign.id}/edit`}
                className="rounded-lg border border-zinc-200 px-3 py-1.5 text-sm font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-900"
              >
                Edit
              </Link>
            ) : null}
          </div>
        </div>
      </div>

      {campaign.failedReason ? (
        <section className="rounded-xl border border-red-200 bg-red-50 px-5 py-4 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
          <h2 className="font-semibold">The last attempt stopped</h2>
          <p className="mt-1">{campaign.failedReason}</p>
          <p className="mt-1 text-xs">
            Fix what it says, then press the button below: the run continues from the step it
            reached, it does not start again.
          </p>
        </section>
      ) : null}

      <section className="crm-panel rounded-xl border p-5">
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Fact label="Audience">
            {campaign.recipientCount === 0 ? (
              'Not frozen yet'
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
          </Fact>
          <Fact label="Sent">
            {campaign.sentAt ? formatDateTime(campaign.sentAt) : 'Not sent yet'}
          </Fact>
          <Fact label="Created">
            {formatDateTime(campaign.createdAt)}
            {campaign.createdByName ? (
              <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                by {campaign.createdByName}
              </span>
            ) : null}
          </Fact>
          <Fact label="Brevo">
            {campaign.providerCampaignId ? (
              <span className="font-mono text-xs">campaign #{campaign.providerCampaignId}</span>
            ) : (
              'Not created yet'
            )}
            {campaign.providerListId ? (
              <span className="block font-mono text-xs text-zinc-500 dark:text-zinc-400">
                list #{campaign.providerListId}
                {campaign.listPrunedAt ? ' (deleted)' : ''}
              </span>
            ) : null}
          </Fact>
        </dl>

        {campaign.report ? (
          <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">
            Built from <strong>{campaign.report.name}</strong> ({formatNumber(campaign.report.rows)}{' '}
            rows){' '}
            <Link href={`/reports?${campaign.report.query}`} className="underline underline-offset-2">
              open the report
            </Link>
          </p>
        ) : null}

        {user.isAdmin && !finished ? (
          <div className="mt-5 border-t border-zinc-200 pt-4 dark:border-zinc-800">
            <CampaignSendPanel
              campaignId={campaign.id}
              status={campaign.status}
              sendableCount={campaign.sendableCount}
              blockers={readiness?.blockers ?? []}
            />
          </div>
        ) : null}
      </section>

      <CampaignRecord campaignId={campaign.id} recipients={recipients} events={events} />
    </div>
  );
}

/**
 * The frozen audience and the events that came back.
 *
 * Kept as two further sections rather than one table because they answer different
 * questions: who was reached (one row per address, with its own counters) and what
 * happened when (a timeline, newest first).
 */
function CampaignRecord({
  campaignId,
  recipients,
  events,
}: {
  campaignId: string;
  recipients: Awaited<ReturnType<typeof getCampaignRecipients>>;
  events: Awaited<ReturnType<typeof getCampaignEvents>>;
}) {
  return (
    <>
      <section className="crm-panel overflow-hidden rounded-xl border">
        <div className="crm-section-heading flex items-center justify-between border-b px-5 py-3">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
            Recipients{' '}
            <span className="font-normal text-zinc-500 dark:text-zinc-400">
              ({formatNumber(recipients.total)})
            </span>
          </h2>
        </div>

        {recipients.rows.length === 0 ? (
          <p className="px-5 py-6 text-sm text-zinc-500 dark:text-zinc-400">
            The audience is frozen when the send starts. Nothing has been decided yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-zinc-200 text-left text-xs uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                  <th className="px-5 py-2 font-medium">Address</th>
                  <th className="px-5 py-2 font-medium">Name</th>
                  <th className="px-5 py-2 font-medium">Status</th>
                  <th className="px-5 py-2 text-right font-medium">Opens</th>
                  <th className="px-5 py-2 text-right font-medium">Clicks</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-900">
                {recipients.rows.map((row) => (
                  <tr key={row.id}>
                    <td className="px-5 py-2 font-mono text-xs text-zinc-800 dark:text-zinc-200">
                      {row.email}
                    </td>
                    <td className="px-5 py-2 text-zinc-700 dark:text-zinc-300">{row.name ?? '—'}</td>
                    <td className="px-5 py-2">
                      {row.skipReason ? (
                        <Pill tone="warning">{row.skipReason.replace(/_/g, ' ')}</Pill>
                      ) : row.bouncedAt ? (
                        <Pill tone="danger">Bounced</Pill>
                      ) : row.clickCount > 0 ? (
                        <Pill tone="positive">Clicked</Pill>
                      ) : row.openCount > 0 ? (
                        <Pill tone="positive">Opened</Pill>
                      ) : (
                        <Pill>{row.status}</Pill>
                      )}
                    </td>
                    <td className="px-5 py-2 text-right text-zinc-700 dark:text-zinc-300">
                      {formatNumber(row.openCount)}
                    </td>
                    <td className="px-5 py-2 text-right text-zinc-700 dark:text-zinc-300">
                      {formatNumber(row.clickCount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <Pager
          page={recipients.page}
          pageCount={recipients.pageCount}
          hrefFor={(next) => `/campaigns/${campaignId}?page=${next}`}
        />
      </section>

      <section className="crm-panel rounded-xl border p-5">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Delivery events</h2>
        {events.length === 0 ? (
          <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">
            Nothing has come back from Brevo yet. Events arrive after the send, by webhook.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-zinc-100 text-sm dark:divide-zinc-900">
            {events.map((event) => (
              <li key={event.id} className="flex flex-wrap items-baseline gap-x-3 py-2">
                <span className="font-medium text-zinc-900 dark:text-zinc-100">{event.event}</span>
                <span className="font-mono text-xs text-zinc-600 dark:text-zinc-400">
                  {event.email}
                </span>
                <span className="ml-auto text-xs text-zinc-500 dark:text-zinc-400">
                  {formatDateTime(event.at)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}


