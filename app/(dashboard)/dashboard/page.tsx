import type { Metadata } from 'next';
import Link from 'next/link';
import { Building2, Clock3, ContactRound, MessageCircleMore } from 'lucide-react';

import { CustomerScopeNotice } from '@/components/customer-scope-notice';
import { IndustryBarChart, type IndustryBar } from '@/components/dashboard/industry-bar-chart';
import { StatusDonutChart, type StatusSlice } from '@/components/dashboard/status-donut-chart';
import { verifySession } from '@/lib/auth/dal';
import {
  getDashboardStats,
  getRecentCommunications,
  getStatusBreakdown,
  getTopIndustries,
  getWatchlist,
} from '@/lib/data/dashboard';
import { getCustomerScopeSummary } from '@/lib/data/scope-summary';
import { formatDateTime, formatNumber } from '@/lib/format';

export const metadata: Metadata = {
  title: 'Dashboard',
};

/**
 * The counter row's icon colour for each metric.
 */
const CARD_TONES = {
  green: {
    icon: 'bg-[#e9dfce] text-[#8d622c]',
  },
  blue: {
    icon: 'bg-[#eee2d5] text-[#9a6840]',
  },
  amber: {
    icon: 'bg-[#f1e3cf] text-[#a66b2b]',
  },
  rose: {
    icon: 'bg-[#f0dfd6] text-[#a65f43]',
  },
} as const;

const DASHBOARD_SURFACE_STYLE = {
  backgroundColor: '#f8f3ec',
  borderColor: '#e7dbcd',
  boxShadow: '0 8px 22px rgb(75 55 35 / 9%), 0 2px 4px rgb(75 55 35 / 5%)',
};

/**
 * The headline's greeting for the hour it is rendered. The hour comes from the
 * server's clock: the greeting is a courtesy rather than data, so a timezone
 * mismatch only ever changes the wording.
 */
function greetingFor(hour: number): string {
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

export default async function DashboardPage() {
  const user = await verifySession();
  const [stats, statusBreakdown, industries, watchlist, communications, scopeSummary] = await Promise.all([
    getDashboardStats(),
    getStatusBreakdown(),
    getTopIndustries(8),
    getWatchlist(),
    getRecentCommunications(10),
    getCustomerScopeSummary(),
  ]);

  const hour = Number(
    new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23' }).format(new Date()),
  );

  const cards = [
    { label: 'Customers', value: stats.customers, hint: 'Migrated accounts', icon: Building2, tone: 'green' },
    { label: 'Contacts', value: stats.contacts, hint: 'People on file', icon: ContactRound, tone: 'blue' },
    { label: 'Communications', value: stats.communications, hint: 'Comments & mentions', icon: MessageCircleMore, tone: 'amber' },
    { label: 'Last 30 days', value: stats.recentCommunications, hint: 'New communications', icon: Clock3, tone: 'rose' },
  ] as const;

  // The donut's arcs: the statuses in their configured order, then the customers
  // holding none. The component closes the ring if a switched-off status leaves a gap.
  const statusSlices: StatusSlice[] = statusBreakdown.statuses.map((status) => ({
    id: status.id,
    name: status.name,
    colour: status.colour,
    count: status.customer_count,
    href: `/customers?status=${status.id}`,
  }));

  if (statusBreakdown.unassigned > 0) {
    statusSlices.push({
      id: 'none',
      name: 'No status',
      colour: null,
      count: statusBreakdown.unassigned,
      href: '/customers?status=none',
    });
  }

  const industryBars: IndustryBar[] = industries.map((industry) => ({
    id: industry.id,
    name: industry.name,
    count: industry.customer_count,
    href: `/customers?industry=${industry.id}`,
  }));

  const watchlistItems = [
    { label: 'Documents expiring (30 days)', value: watchlist.documentsExpiringSoon, href: null },
    { label: 'Expired documents', value: watchlist.documentsExpired, href: null },
    { label: 'Open quotes', value: watchlist.openQuotes, href: null },
    { label: 'Customers with no status', value: watchlist.customersWithoutStatus, href: '/customers?status=none' },
  ];

  return (
    <div className="mx-auto w-full max-w-[1440px] space-y-6">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight text-zinc-900 sm:text-4xl">
          {greetingFor(hour)}
          {user.firstName ? `, ${user.firstName}` : ''}
        </h1>
        <p className="mt-1 text-sm text-zinc-600">Customer activity migrated from Vtiger.</p>
      </div>

      <CustomerScopeNotice summary={scopeSummary} />

      <section aria-label="Customer statistics" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map((card) => {
          const tone = CARD_TONES[card.tone];

          return (
            <div
              key={card.label}
              className="relative overflow-hidden rounded-2xl border p-5"
              style={DASHBOARD_SURFACE_STYLE}
            >
              <div className="flex items-start justify-between gap-3">
                <p className="text-sm font-medium text-zinc-600">{card.label}</p>
                <span className={`grid size-10 place-items-center rounded-xl ${tone.icon}`}>
                  <card.icon aria-hidden="true" size={19} strokeWidth={1.9} />
                </span>
              </div>
              <p className="mt-2 text-3xl font-semibold tracking-tight text-zinc-900">
                {formatNumber(card.value)}
              </p>
              <p className="mt-1 text-xs text-zinc-600">{card.hint}</p>
            </div>
          );
        })}
      </section>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <section className="crm-panel overflow-hidden rounded-2xl border" style={DASHBOARD_SURFACE_STYLE}>
          <div className="crm-section-heading flex items-center justify-between border-b px-5 py-4">
            <h2 className="text-base font-semibold text-zinc-900">Customers by status</h2>
            <Link href="/customers" className="text-xs font-medium text-zinc-600 underline underline-offset-4">
              View all
            </Link>
          </div>
          <StatusDonutChart slices={statusSlices} total={stats.customers} />
        </section>

        <section className="crm-panel overflow-hidden rounded-2xl border" style={DASHBOARD_SURFACE_STYLE}>
          <div className="crm-section-heading flex items-center justify-between border-b px-5 py-4">
            <h2 className="text-base font-semibold text-zinc-900">Top industries</h2>
            <Link href="/customers" className="text-xs font-medium text-zinc-600 underline underline-offset-4">
              Filter
            </Link>
          </div>
          <IndustryBarChart bars={industryBars} />
        </section>
      </div>

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(280px,0.85fr)_minmax(0,1.65fr)]">
        <section className="crm-panel overflow-hidden rounded-2xl border" style={DASHBOARD_SURFACE_STYLE}>
          <div className="crm-section-heading border-b px-5 py-4">
            <h2 className="text-base font-semibold text-zinc-900">Compliance &amp; pipeline watchlist</h2>
          </div>
          <dl className="grid grid-cols-1 gap-2 p-4 sm:grid-cols-2 xl:grid-cols-1">
            {watchlistItems.map((item) => (
              <div key={item.label} className="flex items-center justify-between gap-4 rounded-xl border border-[#e8ddcf] bg-white/50 px-4 py-3">
                <dt className="text-sm text-zinc-600">{item.label}</dt>
                <dd className="text-xl font-semibold tabular-nums text-zinc-900">
                  {item.href ? (
                    <Link href={item.href} className="underline-offset-2 hover:underline">
                      {formatNumber(item.value)}
                    </Link>
                  ) : (
                    formatNumber(item.value)
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="crm-panel overflow-hidden rounded-2xl border" style={DASHBOARD_SURFACE_STYLE}>
          <div className="crm-section-heading flex items-center justify-between border-b px-5 py-4">
            <h2 className="text-base font-semibold text-zinc-900">Recent communications</h2>
            <Link
              href="/customers"
              className="text-xs font-medium text-zinc-600 underline underline-offset-4 hover:text-zinc-900"
            >
              Browse customers
            </Link>
          </div>

          {communications.length === 0 ? (
            <p className="px-5 py-8 text-sm text-zinc-500">No communications recorded yet.</p>
          ) : (
            <ul className="max-h-[34rem] space-y-2 overflow-y-auto p-4">
              {communications.map((item) => (
                <li key={item.id} className="rounded-xl border border-[#e8ddcf] bg-white/50 px-4 py-3">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-500">
                    <span className="rounded-full bg-[#efe2d1] px-2 py-1 font-medium text-[#765531]">
                      {item.communication_type}
                    </span>
                    <Link
                      href={`/customers/${item.customer_id}`}
                      className="font-medium text-zinc-900 underline-offset-2 hover:underline"
                    >
                      {item.customer_name}
                    </Link>
                    <span>· {formatDateTime(item.created_at)}</span>
                    {item.author_name ? <span>· {item.author_name}</span> : null}
                  </div>
                  <p className="mt-2 whitespace-pre-line text-sm text-zinc-700">{item.content}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
