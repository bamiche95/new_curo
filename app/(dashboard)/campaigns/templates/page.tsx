import type { Metadata } from 'next';
import Link from 'next/link';

import { CampaignTemplateCreateDialog } from '@/components/campaign-template-create-dialog';
import { CampaignTemplatesTable } from '@/components/campaign-templates-table';
import { verifySession } from '@/lib/auth/dal';
import { listCampaignTemplates } from '@/lib/data/campaign-templates';
import { requestOrigin } from '@/lib/email/origin';
import { formatNumber } from '@/lib/format';

export const metadata: Metadata = {
  title: 'Campaign templates',
};

/**
 * The reusable content, kept apart from any campaign.
 *
 * A template holds only words — subject, preheader, body, plain text — so saving one
 * cannot look like a send that is going somewhere: there is no audience, no status and
 * no report behind it. The composer offers the list as a starting point, and a campaign
 * copies the text at that moment, which is why editing a template here never rewrites a
 * mail that has already gone out.
 *
 * Everyone may read this screen, because everyone who composes picks from it; only an
 * administrator is offered the buttons that change it.
 */
export default async function CampaignTemplatesPage() {
  const user = await verifySession();
  const [templates, origin] = await Promise.all([listCampaignTemplates(), requestOrigin()]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href="/campaigns" className="text-sm text-zinc-600 underline dark:text-zinc-400">
            ← Back to campaigns
          </Link>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
            Campaign templates
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-zinc-600 dark:text-zinc-400">
            Subject, preheader and body, saved once and reused in any campaign. The send adds the
            footer and unsubscribe link, so neither belongs in the body here.
          </p>
        </div>

        {user.isAdmin ? <CampaignTemplateCreateDialog /> : null}
      </div>

      {!user.isAdmin ? (
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          You can use every template in the composer; only an administrator can add, edit or remove
          one.
        </p>
      ) : null}

      <section className="crm-panel overflow-hidden rounded-xl border">
        <div className="crm-section-heading flex items-center justify-between border-b px-4 py-3">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
            All templates{' '}
            <span className="font-normal text-zinc-500 dark:text-zinc-400">
              ({formatNumber(templates.length)})
            </span>
          </h2>
        </div>

        <CampaignTemplatesTable templates={templates} canManage={user.isAdmin} origin={origin} />
      </section>
    </div>
  );
}
