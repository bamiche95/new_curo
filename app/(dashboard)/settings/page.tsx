import type { Metadata } from 'next';

import { SettingsCard, type SettingsCardProps } from '@/components/settings-card';
import { verifySession } from '@/lib/auth/dal';
import { getAccessTotals } from '@/lib/data/access';
import { describeEmailReadiness } from '@/lib/data/email-settings';
import { listMailboxes } from '@/lib/data/exchange-mailboxes';
import { getSettingsOverview } from '@/lib/data/settings';
import { formatNumber } from '@/lib/format';

export const metadata: Metadata = {
  title: 'Settings',
};

/**
 * The customer-access card, built from the same totals its page shows.
 *
 * It is a function rather than an inline object because the figure is read only for an
 * administrator: `getSettingsOverview()` is deliberately not widened to carry it, so an
 * ordinary user's page load never touches the access tables.
 */
function accessCard(totals: { users: number; restricted: number }): SettingsCardProps {
  return {
    title: 'Customer access',
    description: 'Who may see which customers: everybody by default, or one account narrowed to its own and its groups’ customers.',
    stat:
      totals.restricted > 0
        ? `${formatNumber(totals.restricted)} of ${formatNumber(totals.users)} accounts narrowed`
        : `${formatNumber(totals.users)} accounts · everyone sees all customers`,
    href: '/settings/access',
    adminOnly: true,
  };
}

/**
 * The settings hub.
 *
 * One card per area of reference data, counted live by `getSettingsOverview()`
 * (which re-verifies the session itself, like every other read in `lib/data`).
 * A card is a link once its page exists and a dashed, non-clickable card until
 * then, so nothing here can lead to a 404. Areas whose page 404s for ordinary
 * users — see `verifyAdminPage()` — are only rendered for administrators, the same
 * way the Archived nav link is. Adding an area is one more entry in `areas`.
 */
export default async function SettingsPage() {
  const user = await verifySession();
  const overview = await getSettingsOverview();
  // Read only for an administrator: the card below is the only thing that uses it.
  const access = user.isAdmin ? await getAccessTotals() : null;
  // Only asked for when the card that shows it will actually be rendered.
  const readiness = user.isAdmin ? await describeEmailReadiness() : null;
  const emailReady = readiness?.ready ?? false;
  const mailboxCount = user.isAdmin ? (await listMailboxes()).length : 0;

  const areas: SettingsCardProps[] = [
    {
      title: 'Industries',
      description: 'The Industry picklist on the customers table and the Top industries panel on the dashboard.',
      stat:
        overview.industriesInactive > 0
          ? `${formatNumber(overview.industries)} industries · ${formatNumber(overview.industriesInactive)} switched off`
          : `${formatNumber(overview.industries)} industries`,
      href: '/settings/industries',
    },
    {
      title: 'Customer statuses',
      description: 'The status picklist, including the colour each status shows on the customers table.',
      stat: `${formatNumber(overview.statuses)} statuses`,
      href: '/settings/customer-statuses',
    },
    {
      title: 'Custom fields',
      description:
        'Your own fields on customers, contacts and quotes — on the forms, the tables, the record pages and the reports.',
      stat:
        overview.customFieldsInactive > 0
          ? `${formatNumber(overview.customFields)} fields · ${formatNumber(overview.customFieldsInactive)} switched off`
          : `${formatNumber(overview.customFields)} fields`,
      href: '/settings/custom-fields',
      adminOnly: true,
    },
    {
      title: 'Quote types',
      description: 'The types available when a quote is raised against a customer.',
      stat: `${formatNumber(overview.quoteTypes)} types`,
      href: null,
    },
    {
      title: 'Quote catalogue',
      description: 'The products and services a quote line is raised against, mirrored from the legacy CRM.',
      stat: `${formatNumber(overview.products)} products · ${formatNumber(overview.services)} services`,
      href: null,
    },
    {
      title: 'Users',
      description: 'Who can sign in, who is an administrator, and password resets.',
      stat: `${formatNumber(overview.users)} users · ${formatNumber(overview.admins)} administrators`,
      href: '/settings/users',
      adminOnly: true,
    },
    ...(access ? [accessCard(access)] : []),
    {
      title: 'Assignment groups',
      description: 'The owner groups a customer can be assigned to, and who belongs to each one.',
      stat: `${formatNumber(overview.assignmentGroups)} groups`,
      href: null,
      adminOnly: true,
    },
    {
      title: 'Email & campaigns',
      description:
        'The Brevo connection campaigns are sent through, the sender address, and the webhook that brings opens and bounces back.',
      stat: emailReady ? 'Ready to send campaigns' : 'Needs an API key and a sender',
      href: '/settings/email',
      adminOnly: true,
    },
    {
      title: 'Mailboxes',
      description:
        'The mailboxes the CRM reads, with the check that proves the server and the credentials work and finds the Sent folder.',
      stat: `${formatNumber(mailboxCount)} configured`,
      href: '/settings/mailboxes',
      adminOnly: true,
    },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">Settings</h1>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          The reference data behind the picklists. Everyone can add to a list; only an administrator can change or
          remove an entry.
        </p>
      </div>

      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {areas
          .filter((area) => !area.adminOnly || user.isAdmin)
          .map((area) => (
            <SettingsCard key={area.title} {...area} />
          ))}
      </section>
    </div>
  );
}