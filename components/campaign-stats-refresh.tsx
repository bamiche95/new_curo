'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';

import { refreshCampaignStatisticsAction } from '@/lib/campaign-actions';

const secondaryButton =
  'rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 transition hover:border-zinc-300 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:border-zinc-700';

/**
 * Asks Brevo for this campaign's report, now.
 *
 * The scheduled pull is what keeps the numbers current, so this button is not the normal
 * path — it is how somebody who has just sent a test and wants to see the open appear
 * avoids waiting fifteen minutes. It calls the same `reconcileCampaign` the schedule
 * calls, then refreshes the server-rendered page so the numbers come from the database
 * rather than from anything held here.
 *
 * The answer is reported as words, because the honest answer is often partial: Brevo's
 * totals are ready immediately, its per-recipient export is a background job, so
 * "the totals are here, the detail is still being prepared" is a success, not a failure.
 */
export function CampaignStatsRefresh({ campaignId }: { campaignId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={pending}
        className={secondaryButton}
        onClick={() =>
          startTransition(async () => {
            const result = await refreshCampaignStatisticsAction(campaignId);
            setMessage({ ok: result.ok, text: result.message });
            router.refresh();
          })
        }
      >
        {pending ? 'Asking Brevo…' : 'Refresh from Brevo'}
      </button>

      {message ? (
        <p
          role="status"
          className={
            message.ok
              ? 'text-xs text-zinc-600 dark:text-zinc-400'
              : 'text-xs text-red-700 dark:text-red-300'
          }
        >
          {message.text}
        </p>
      ) : null}
    </div>
  );
}
