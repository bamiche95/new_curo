import type { Metadata } from 'next';
import Link from 'next/link';
import { Building2, Clock3, ContactRound, MessageCircleMore } from 'lucide-react';

import { CustomerScopeNotice } from '@/components/customer-scope-notice';
import { IndustryBarChart, type IndustryBar } from '@/components/dashboard/industry-bar-chart';
import { StatusDonutChart, type StatusSlice } from '@/components/dashboard/status-donut-chart';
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
 * The counter row's tints and the icon colour that sits on each. The card's surface
 * itself comes from `.crm-stat-card` + `.crm-stat-card--<tone>` in `globals.css`.
 */
const CARD_TONES = {
  green: {
    card: 'crm-stat-card--green',
    icon: 'bg-white/75 text-emerald-700 dark:bg-white/10 dark:text-emerald-300',
  },
  blue: {
    card: 'crm-stat-card--blue',
    icon: 'bg-white/75 text-sky-700 dark:bg-white/10 dark:text-sky-300',
  },
  amber: {
    card: 'crm-stat-card--amber',
    icon: 'bg-white/75 text-amber-700 dark:bg-white/10 dark:text-amber-300',
  },
  rose: {
    card: 'crm-stat-card--rose',
    icon: 'bg-white/75 text-rose-700 dark:bg-white/10 dark:text-rose-300',
  },
} as const;

export default async function DashboardPage() {
  const [stats, statusBreakdown, industries, watchlist, communications, scopeSummary] = await Promise.all([
    getDashboardStats(),
    getStatusBreakdown(),
    getTopIndustries(8),
    getWatchlist(),
    getRecentCommunications(10),
    getCustomerScopeSummary(),
  ]);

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
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">Dashboard</h1>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">Customer activity migrated from Vtiger.</p>
      </div>

      <CustomerScopeNotice summary={scopeSummary} />

      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map((card) => {
          const tone = CARD_TONES[card.tone];

          return (
            <div
              key={card.label}
              className={`crm-stat-card ${tone.card} relative overflow-hidden rounded-xl border p-5`}
            >
              <div className="flex items-start justify-between gap-3">
                <p className="text-sm font-medium text-zinc-600 dark:text-zinc-300">{card.label}</p>
                <span className={`grid size-10 place-items-center rounded-xl ${tone.icon}`}>
                  <card.icon aria-hidden="true" size={19} strokeWidth={1.9} />
                </span>
              </div>
              <p className="mt-2 text-3xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
                {formatNumber(card.value)}
              </p>
              <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">{card.hint}</p>
            </div>
          );
        })}
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="crm-panel rounded-xl border">
          <div className="crm-section-heading flex items-center justify-between border-b px-5 py-3">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Customers by status</h2>
            <Link href="/customers" className="text-xs text-zinc-600 underline dark:text-zinc-400">
              View all
            </Link>
          </div>
          <StatusDonutChart slices={statusSlices} total={stats.customers} />
        </section>

        <section className="crm-panel rounded-xl border">
          <div className="crm-section-heading flex items-center justify-between border-b px-5 py-3">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Top industries</h2>
            <Link href="/customers" className="text-xs text-zinc-600 underline dark:text-zinc-400">
              Filter
            </Link>
          </div>
          <IndustryBarChart bars={industryBars} />
        </section>
      </div>

      <section className="crm-panel rounded-xl border">
        <div className="crm-section-heading border-b px-5 py-3">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Compliance &amp; pipeline watchlist</h2>
        </div>
        <dl className="grid grid-cols-1 divide-y divide-zinc-200 sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 dark:divide-zinc-800">
          {watchlistItems.map((item) => (
            <div key={item.label} className="px-5 py-4">
              <dt className="text-xs text-zinc-500 dark:text-zinc-400">{item.label}</dt>
              <dd className="mt-1 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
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

      <section className="crm-panel rounded-xl border">
        <div className="crm-section-heading flex items-center justify-between border-b px-5 py-4">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Recent communications</h2>
          <Link
            href="/customers"
            className="text-sm text-zinc-600 underline hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
          >
            Browse customers
          </Link>
        </div>

        {communications.length === 0 ? (
          <p className="px-5 py-8 text-sm text-zinc-500 dark:text-zinc-400">No communications recorded yet.</p>
        ) : (
          <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {communications.map((item) => (
              <li key={item.id} className="px-5 py-4">
                <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                  <span className="rounded-full bg-zinc-100 px-2 py-0.5 font-medium text-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                    {item.communication_type}
                  </span>
                  <Link
                    href={`/customers/${item.customer_id}`}
                    className="font-medium text-zinc-900 underline-offset-2 hover:underline dark:text-zinc-100"
                  >
                    {item.customer_name}
                  </Link>
                  <span>· {formatDateTime(item.created_at)}</span>
                  {item.author_name ? <span>· {item.author_name}</span> : null}
                </div>
                <p className="mt-2 whitespace-pre-line text-sm text-zinc-700 dark:text-zinc-300">{item.content}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
