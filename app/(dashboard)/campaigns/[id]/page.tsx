import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

import { Pill } from '@/components/badges';
import { CampaignRecipientEmail } from '@/components/campaign-recipient-email';
import { CampaignSendPanel } from '@/components/campaign-send-panel';
import { CampaignStatsRefresh } from '@/components/campaign-stats-refresh';
import { Pager } from '@/components/customer-detail/section';
import { verifySession } from '@/lib/auth/dal';
import {
  CAMPAIGN_STATUS_LABELS,
  CAMPAIGN_STATUS_TONES,
  isEditableCampaignStatus,
} from '@/lib/campaign-status';
import {
  getCampaign,
  getCampaignBounces,
  getCampaignEvents,
  getCampaignRecipients,
} from '@/lib/data/campaigns';
import { describeEmailReadiness } from '@/lib/data/email-settings';
import { loadStoredCampaignStats } from '@/lib/email/campaign-reconcile';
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
  searchParams: Promise<{ page?: string | string[]; bouncePage?: string | string[] }>;
}) {
  const user = await verifySession();
  const { id } = await params;
  const query = await searchParams;

  const campaign = await getCampaign(id);
  if (!campaign) notFound();

  const page = pageNumber(query.page);
  // The bounce report pages on its own query key, so reading it never moves the audience
  // table (and the reverse): the two tables answer different questions and a person is
  // usually looking at one of them.
  const bouncePage = pageNumber(query.bouncePage);
  const [recipients, events, readiness, storedStats, bounces] = await Promise.all([
    getCampaignRecipients(id, { page, size: 50 }),
    getCampaignEvents(id, 20),
    user.isAdmin ? describeEmailReadiness() : Promise.resolve(null),
    // Stored, never fetched here: a page view must not depend on Brevo answering.
    campaign.providerCampaignId ? loadStoredCampaignStats(id) : Promise.resolve(null),
    // The bounced addresses are the one part of this page somebody acts on, so they are
    // read with it rather than behind a link of their own.
    getCampaignBounces(id, { page: bouncePage, size: 25 }),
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

      {campaign.providerCampaignId ? (
        <BrevoReport
          campaignId={campaign.id}
          campaignName={campaign.name}
          stored={storedStats}
          isAdmin={user.isAdmin}
        />
      ) : null}

      {campaign.providerCampaignId ? (
        <BounceReport
          campaignId={campaign.id}
          bounces={bounces}
          recipientsPage={recipients.page}
        />
      ) : null}

      <CampaignRecord
        campaignId={campaign.id}
        recipients={recipients}
        events={events}
        bouncePage={bounces.page}
      />
    </div>
  );
}

/** One number out of Brevo's report. `undefined` is unknown, never zero. */
function ReportValue({ label, value, note }: { label: string; value?: number; note?: string }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
        {label}
      </dt>
      <dd className="mt-0.5 text-sm text-zinc-900 dark:text-zinc-100">
        {typeof value === 'number' ? formatNumber(value) : '—'}
        {note ? (
          <span className="block text-xs text-zinc-500 dark:text-zinc-400">{note}</span>
        ) : null}
      </dd>
    </div>
  );
}

/**
 * Brevo's own report for this campaign.
 *
 * These are the numbers Brevo reports, not a recount of the events below: on this network
 * nothing is pushed, so the app asks Brevo for them (`lib/email/campaign-reconcile.ts`)
 * and stores the answer. Showing both is deliberate — a total of 40 opens by 31 people
 * next to 31 recipient rows each with one open is the difference between two readings of
 * the word "open", and hiding either one would make the other look wrong.
 */
function BrevoReport({
  campaignId,
  campaignName,
  stored,
  isAdmin,
}: {
  campaignId: string;
  campaignName: string;
  stored: Awaited<ReturnType<typeof loadStoredCampaignStats>>;
  isAdmin: boolean;
}) {
  const stats = stored?.stats ?? null;
  const opened = stats?.uniqueViews ?? stats?.viewed;
  const clicked = stats?.uniqueClicks ?? stats?.clickers;
  const unsubscribed = stats?.unsubscribed ?? stats?.unsubscriptions;

  // Brevo's aggregate report can be empty while its own recipient export shows delivery
  // and opens (seen on this account for campaign 3). Saying "Sent 0" beside a delivered
  // recipient would be worse than saying the report is empty.
  const totals =
    (stats?.sent ?? 0) +
    (stats?.delivered ?? 0) +
    (stats?.viewed ?? 0) +
    (stats?.uniqueViews ?? 0) +
    (stats?.uniqueClicks ?? 0);
  const brevoHasTotals = totals > 0;

  return (
    <section className="crm-panel rounded-xl border p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
            What Brevo reports
          </h2>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            {stored
              ? `Totals read from Brevo ${formatDateTime(stored.at)}${
                  stored.exportedAt
                    ? `; per-recipient detail read ${formatDateTime(stored.exportedAt)}`
                    : '; no per-recipient detail has been read yet'
                }.${
                  stored.pending > 0
                    ? ' An export is still being prepared there; the next pull collects it.'
                    : ''
                }`
              : `Nothing has been pulled from Brevo for ${campaignName} yet. The scheduled pull reads it, or an administrator can ask now.`}
          </p>
        </div>

        {isAdmin ? <CampaignStatsRefresh campaignId={campaignId} /> : null}
      </div>

      {stats && brevoHasTotals ? (
        <>
          <dl className="mt-4 grid gap-4 sm:grid-cols-3 lg:grid-cols-6">
            <ReportValue label="Sent" value={stats.sent} />
            <ReportValue label="Delivered" value={stats.delivered} />
            <ReportValue
              label="People who opened"
              value={opened}
              note={
                typeof stats.viewed === 'number' && typeof stats.uniqueViews === 'number'
                  ? `${formatNumber(stats.viewed)} opens in total`
                  : undefined
              }
            />
            <ReportValue label="People who clicked" value={clicked} />
            <ReportValue label="Hard bounces" value={stats.hardBounces} />
            <ReportValue
              label="Unsubscribed"
              value={unsubscribed}
              note={
                typeof stats.complaints === 'number' && stats.complaints > 0
                  ? `${formatNumber(stats.complaints)} spam complaint(s)`
                  : undefined
              }
            />
          </dl>

          <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">
            Pulled over Brevo&apos;s API because Brevo cannot reach this CRM: it is on the office
            network, so a webhook could never be delivered. The recipient list below is filled in
            from Brevo&apos;s own export of who opened, clicked and bounced.
          </p>
        </>
      ) : null}

      {stats && !brevoHasTotals ? (
        <p className="mt-3 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
          Brevo&apos;s aggregate report for this campaign is empty — every counter it returns reads
          zero — while its own recipient export does record what happened. The counts on this page
          come from that export, so the recipients below are the record to trust here. A campaign
          Brevo computed totals for would show them above instead.
        </p>
      ) : null}

      {stored?.lastError ? (
        <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/60 dark:text-amber-200">
          The last pull reported: {stored.lastError}
        </p>
      ) : null}
    </section>
  );
}

/**
 * Who bounced, and what can still be done about it.
 *
 * The kinds come from the event table, not from the audience row: `bounced_at` records that
 * something failed, and only `email_campaign_events` says whether Brevo called it hard or
 * soft. A row here is a person whose address did not work — so the last column changes the
 * *record*, not the campaign. The send is history; a corrected address is what makes the
 * next campaign reach them.
 */
function BounceReport({
  campaignId,
  bounces,
  recipientsPage,
}: {
  campaignId: string;
  bounces: Awaited<ReturnType<typeof getCampaignBounces>>;
  recipientsPage: number;
}) {
  const { summary } = bounces;

  /** The report's own page, leaving the audience table where it was left. */
  const hrefFor = (next: number) => {
    const params = new URLSearchParams();
    if (recipientsPage > 1) params.set('page', String(recipientsPage));
    params.set('bouncePage', String(next));
    return `/campaigns/${campaignId}?${params.toString()}`;
  };

  return (
    <section className="crm-panel overflow-hidden rounded-xl border">
      <div className="crm-section-heading flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
          Bounced addresses{' '}
          <span className="font-normal text-zinc-500 dark:text-zinc-400">
            ({formatNumber(summary.addresses)})
          </span>
        </h2>
        {summary.addresses > 0 ? (
          <span className="flex items-center gap-2">
            <Pill tone="danger">{formatNumber(summary.hard)} hard</Pill>
            <Pill tone="warning">{formatNumber(summary.soft)} soft</Pill>
          </span>
        ) : null}
      </div>

      {bounces.rows.length === 0 ? (
        <p className="px-5 py-6 text-sm text-zinc-500 dark:text-zinc-400">
          Nothing bounced. Brevo has not reported a failed address for this campaign — a soft
          bounce counts here as a failed delivery too, so this stays empty only while every
          address arrived.
        </p>
      ) : (
        <>
          <p className="px-5 pt-3 text-xs text-zinc-500 dark:text-zinc-400">
            Correcting an address updates the contact or customer record; it does not resend
            this campaign. The next campaign composed from the same report reaches the new
            address instead.
          </p>

          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-zinc-200 text-left text-xs uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                  <th className="px-5 py-2 font-medium">Bounced address</th>
                  <th className="px-5 py-2 font-medium">Bounce</th>
                  <th className="px-5 py-2 font-medium">When</th>
                  <th className="px-5 py-2 font-medium">Person</th>
                  <th className="px-5 py-2 font-medium">On record</th>
                  <th className="px-5 py-2 font-medium">History</th>
                  <th className="px-5 py-2 font-medium">Fix</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-900">
                {bounces.rows.map((row) => {
                  const personHref = row.contactId
                    ? `/contacts/${row.contactId}`
                    : row.customerId
                      ? `/customers/${row.customerId}`
                      : null;
                  const name = row.contactName ?? row.customerName ?? row.sentName;
                  const recordLabel = row.contactId ? 'contact' : 'customer';
                  const history = [
                    row.hardCampaigns > 0 ? `${formatNumber(row.hardCampaigns)} hard` : null,
                    row.softCampaigns > 0 ? `${formatNumber(row.softCampaigns)} soft` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ');

                  return (
                    <tr key={row.recipientId} className="align-top">
                      <td className="px-5 py-2 font-mono text-xs text-zinc-800 dark:text-zinc-200">
                        {row.sentTo}
                      </td>

                      <td className="px-5 py-2">
                        <span className="flex flex-wrap items-center gap-1">
                          {row.hard ? <Pill tone="danger">Hard</Pill> : null}
                          {row.soft ? <Pill tone="warning">Soft</Pill> : null}
                        </span>
                        {row.eventCount > 1 ? (
                          <span className="mt-1 block text-xs text-zinc-500 dark:text-zinc-400">
                            {formatNumber(row.eventCount)} events
                          </span>
                        ) : null}
                      </td>

                      <td className="px-5 py-2 whitespace-nowrap text-xs text-zinc-600 dark:text-zinc-400">
                        {formatDateTime(row.at)}
                      </td>

                      <td className="px-5 py-2 text-zinc-700 dark:text-zinc-300">
                        {name ? (
                          personHref ? (
                            <Link href={personHref} className="crm-record-link font-medium">
                              {name}
                            </Link>
                          ) : (
                            <span>{name}</span>
                          )
                        ) : (
                          '—'
                        )}
                        {row.contactName && row.customerName ? (
                          <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                            {row.customerName}
                          </span>
                        ) : null}
                        {personHref ? null : (
                          <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                            Not linked to a record
                          </span>
                        )}
                      </td>

                      <td className="px-5 py-2">
                        {row.recordEmail ? (
                          <span className="font-mono text-xs text-zinc-800 dark:text-zinc-200">
                            {row.recordEmail}
                          </span>
                        ) : (
                          <span className="text-xs text-zinc-500 dark:text-zinc-400">
                            No address on record
                          </span>
                        )}
                        {row.fixed ? (
                          <span className="mt-1 block">
                            <Pill tone="positive">Fixed</Pill>
                          </span>
                        ) : null}
                      </td>

                      <td className="px-5 py-2 text-xs text-zinc-600 dark:text-zinc-400">
                        {history || '—'}
                        <span className="block text-zinc-500 dark:text-zinc-400">
                          {row.hardCampaigns + row.softCampaigns > 1
                            ? 'across campaigns'
                            : 'this campaign'}
                        </span>
                        {row.subscriptionStatus === 'unsubscribed' ? (
                          <span className="mt-1 block">
                            <Pill>Unsubscribed</Pill>
                          </span>
                        ) : null}
                      </td>

                      <td className="px-5 py-2">
                        {personHref ? (
                          <CampaignRecipientEmail
                            recipientId={row.recipientId}
                            recordEmail={row.recordEmail}
                            recordLabel={recordLabel}
                          />
                        ) : (
                          <span className="text-xs text-zinc-500 dark:text-zinc-400">
                            No contact or customer to correct
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      <Pager page={bounces.page} pageCount={bounces.pageCount} hrefFor={hrefFor} />
    </section>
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
  bouncePage,
}: {
  campaignId: string;
  recipients: Awaited<ReturnType<typeof getCampaignRecipients>>;
  events: Awaited<ReturnType<typeof getCampaignEvents>>;
  /** Where the bounce report was left, so paging this table does not move it. */
  bouncePage: number;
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
          hrefFor={(next) =>
            `/campaigns/${campaignId}?page=${next}${bouncePage > 1 ? `&bouncePage=${bouncePage}` : ''}`
          }
        />
      </section>

      <section className="crm-panel rounded-xl border p-5">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Delivery events</h2>
        {events.length === 0 ? (
          <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">
            Nothing has come back from Brevo yet. Events arrive after the send and are pulled
            from Brevo by the scheduled sync — this CRM is not reachable from the internet, so
            nothing can be posted to it.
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


