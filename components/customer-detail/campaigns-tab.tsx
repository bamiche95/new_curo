import Link from 'next/link';

import { Pill } from '@/components/badges';
import { EmptyRow, SectionCard } from '@/components/customer-detail/section';
import type { CustomerCampaignRow } from '@/lib/data/campaigns';
import { formatDate, formatNumber } from '@/lib/format';

/**
 * What this customer was mailed, and what happened to it.
 *
 * The rows come from the campaign's frozen audience, not from the report the campaign
 * was built out of, so this list cannot change when a report is edited or a contact is
 * merged — it is a record of deliveries. A campaign that deliberately skipped this
 * customer's address (an unsubscribe, a hard bounce) is still shown, because "we did
 * not email you, and why" is part of the same record.
 */
export function CampaignsTab({
  campaigns,
}: {
  customerId: string;
  campaigns: CustomerCampaignRow[];
}) {
  return (
    <SectionCard title="Campaigns" count={campaigns.length}>
      {campaigns.length === 0 ? (
        <EmptyRow>
          This customer has not been included in a marketing campaign yet. Campaigns are built
          from a report, and everyone the report reaches is recorded here once the campaign is sent.
        </EmptyRow>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-zinc-200 text-left text-xs uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                <th className="px-5 py-2 font-medium">Campaign</th>
                <th className="px-5 py-2 font-medium">Sent</th>
                <th className="px-5 py-2 font-medium">This customer</th>
                <th className="px-5 py-2 font-medium">Engagement</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-900">
              {campaigns.map((row) => (
                <tr key={row.campaignId}>
                  <td className="px-5 py-3">
                    <Link
                      href={`/campaigns/${row.campaignId}`}
                      className="font-medium text-zinc-900 underline-offset-2 hover:underline dark:text-zinc-50"
                    >
                      {row.campaignName}
                    </Link>
                    <p className="mt-0.5 max-w-md truncate text-xs text-zinc-500 dark:text-zinc-400">
                      {row.subject}
                    </p>
                  </td>
                  <td className="whitespace-nowrap px-5 py-3 text-zinc-600 dark:text-zinc-400">
                    {row.sentAt ? formatDate(row.sentAt) : '—'}
                  </td>
                  <td className="px-5 py-3">
                    {row.skipReason ? (
                      <Pill tone="warning">Not emailed — {row.skipReason.replace(/_/g, ' ')}</Pill>
                    ) : row.bouncedAt ? (
                      <Pill tone="danger">Bounced</Pill>
                    ) : row.unsubscribedAt ? (
                      <Pill tone="warning">Unsubscribed</Pill>
                    ) : row.clickedAt ? (
                      <Pill tone="positive">Clicked</Pill>
                    ) : row.openedAt ? (
                      <Pill tone="positive">Opened</Pill>
                    ) : (
                      <Pill>Emailed</Pill>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-5 py-3 text-zinc-600 dark:text-zinc-400">
                    {formatNumber(row.clickCount ?? 0)} click
                    {row.clickCount === 1 ? '' : 's'} · {formatNumber(row.openCount ?? 0)} open
                    {row.openCount === 1 ? '' : 's'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </SectionCard>
  );
}
