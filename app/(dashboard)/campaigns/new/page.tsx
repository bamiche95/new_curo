import type { Metadata } from 'next';
import Link from 'next/link';

import { Pill } from '@/components/badges';
import { CampaignForm } from '@/components/campaign-form';
import { verifyAdminPage } from '@/lib/auth/dal';
import { listCampaignTemplates } from '@/lib/data/campaign-templates';
import { previewCampaignAudience } from '@/lib/data/campaigns';
import { loadEmailProviderSettings } from '@/lib/data/email-settings';
import { getReportCustomFields } from '@/lib/data/reports';
import { formatNumber } from '@/lib/format';
import { parseReportQuery, toSearchParams } from '@/lib/report-query';
import { describeReport } from '@/lib/report-sql';

export const metadata: Metadata = {
  title: 'New campaign',
};

/** A body that renders well in every client and gives the author somewhere to start. */
const STARTER_BODY = `<p>Hello,</p>
<p>We wanted to let you know about the service we can offer you.</p>
<p>Reply to this email and we will put a price together.</p>
<p>Kind regards,<br>The team</p>`;

/**
 * The composer, opened from a report.
 *
 * The audience panel runs the very query the send will, so the number it shows is the
 * number of addresses that will be mailed rather than an estimate. A report with no
 * usable addresses, or one longer than a campaign may be, says so before anything is
 * written.
 */
export default async function NewCampaignPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await verifyAdminPage();
  const params = await searchParams;
  const extras = await getReportCustomFields();
  const state = parseReportQuery(params, { isAdmin: user.isAdmin, extras });
  const settings = await loadEmailProviderSettings();
  const preview = await previewCampaignAudience(state, {
    consentPolicy: settings.consentPolicy,
    sampleSize: 8,
  });
  const templates = await listCampaignTemplates();

  const reportName = describeReport(state);
  const query = toSearchParams(state).toString();
  const reportHref = `/reports?${query}`;

  return (
    <div className="space-y-6">
      <div>
        <Link href={reportHref} className="text-sm text-zinc-600 underline dark:text-zinc-400">
          ← Back to the report
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
          New campaign
        </h1>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          Built from <strong>{reportName}</strong>. The audience is frozen when you press Send, so
          editing the report afterwards cannot change who was mailed.
        </p>
      </div>

      {preview.ok ? (
        <section className="crm-panel rounded-xl border p-5">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Who this reaches</h2>

          <div className="mt-3 flex flex-wrap gap-6 text-sm">
            <span>
              <strong className="text-lg">{formatNumber(preview.sendable)}</strong>{' '}
              <span className="text-zinc-600 dark:text-zinc-400">will be emailed</span>
            </span>
            <span>
              <strong className="text-lg">{formatNumber(preview.total)}</strong>{' '}
              <span className="text-zinc-600 dark:text-zinc-400">addresses in the report</span>
            </span>
            {preview.suppressed > 0 ? (
              <span>
                <strong className="text-lg">{formatNumber(preview.suppressed)}</strong>{' '}
                <span className="text-zinc-600 dark:text-zinc-400">
                  skipped (unsubscribed, bounced or unconsented)
                </span>
              </span>
            ) : null}
          </div>

          {preview.truncated ? (
            <p className="mt-3 text-sm text-amber-800 dark:text-amber-300">
              This report is longer than one campaign may be. Narrow it before composing.
            </p>
          ) : null}

          {preview.sample.length > 0 ? (
            <ul className="mt-4 flex flex-wrap gap-2 text-xs">
              {preview.sample.map((row) => (
                <li
                  key={row.email}
                  className="rounded-full border border-zinc-200 px-2 py-0.5 text-zinc-600 dark:border-zinc-700 dark:text-zinc-300"
                >
                  {row.email}
                  {row.skipReason ? (
                    <span className="ml-1 text-amber-700 dark:text-amber-300">
                      ({row.skipReason.replace(/_/g, ' ')})
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}

          <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">
            Consent policy: {preview.consentPolicy === 'opt_in' ? 'opt-in only' : 'opt-out list'} —
            change it in Settings, Email and campaigns.
          </p>
        </section>
      ) : (
        <section className="rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
          <h2 className="text-sm font-semibold">This report cannot be emailed</h2>
          <p className="mt-2">{preview.error}</p>
          <p className="mt-2">
            <Link href={reportHref} className="underline">
              Go back and change the report
            </Link>
          </p>
        </section>
      )}

      {preview.ok && preview.sendable > 0 ? (
        <section className="crm-panel rounded-xl border p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">The email</h2>
            <Pill tone="warning">Draft — nothing is sent until you press Send</Pill>
          </div>

          <CampaignForm
            mode="create"
            initial={{
              name: reportName,
              subject: '',
              preheader: '',
              htmlBody: STARTER_BODY,
              textBody: '',
            }}
            report={{ query, name: reportName, base: state.base, rows: preview.total }}
            templates={templates}
          />
        </section>
      ) : null}
    </div>
  );
}
