import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { CampaignForm } from '@/components/campaign-form';
import { verifyAdminPage } from '@/lib/auth/dal';
import { isEditableCampaignStatus } from '@/lib/campaign-status';
import { listCampaignTemplates } from '@/lib/data/campaign-templates';
import { getCampaign } from '@/lib/data/campaigns';

export const metadata: Metadata = {
  title: 'Edit campaign',
};

/**
 * The composer, reopened.
 *
 * Only a draft (or a failed run that never reached Brevo) can be edited: once a list has
 * been imported or a campaign created, the saved audience and the mail that is queued at
 * Brevo both belong to the older text. The page says so instead of offering a form that
 * would be refused.
 */
export default async function EditCampaignPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await verifyAdminPage();
  const { id } = await params;

  const campaign = await getCampaign(id);
  if (!campaign) notFound();

  const templates = await listCampaignTemplates();

  if (!isEditableCampaignStatus(campaign.status)) {
    return (
      <div className="space-y-4">
        <Link
          href={`/campaigns/${campaign.id}`}
          className="text-sm text-zinc-600 underline dark:text-zinc-400"
        >
          ← Back to the campaign
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
          This campaign can no longer be edited
        </h1>
        <p className="max-w-2xl text-sm text-zinc-600 dark:text-zinc-400">
          It has already started reaching Brevo, so its audience and the campaign queued there both
          belong to the text it was sent with. Compose a new campaign from the same report instead.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <Link
          href={`/campaigns/${campaign.id}`}
          className="text-sm text-zinc-600 underline dark:text-zinc-400"
        >
          ← Back to the campaign
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
          Edit campaign
        </h1>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          Saving puts the campaign back to draft. Nothing is sent until you press Send.
        </p>
      </div>

      <section className="crm-panel rounded-xl border p-5">
        <CampaignForm
          mode="edit"
          campaignId={campaign.id}
          initial={{
            name: campaign.name,
            subject: campaign.subject,
            preheader: campaign.preheader ?? '',
            htmlBody: campaign.htmlBody,
            textBody: campaign.textBody ?? '',
          }}
          report={
            campaign.report ?? {
              query: '',
              name: campaign.reportName ?? 'Report',
              base: 'customers',
              rows: 0,
            }
          }
          templates={templates}
        />
      </section>
    </div>
  );
}
