'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';

import {
  cancelCampaignAction,
  deleteCampaignAction,
  sendCampaignAction,
} from '@/lib/campaign-actions';
import {
  isResumableCampaignStatus,
  type CampaignStatus,
} from '@/lib/campaign-status';

type Message = { ok: boolean; text: string } | null;

const primaryButton =
  'rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-zinc-50 dark:text-zinc-900 dark:hover:bg-zinc-200';
const secondaryButton =
  'rounded-lg border border-zinc-200 bg-white px-4 py-2 text-sm font-medium text-zinc-700 transition hover:border-zinc-300 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:border-zinc-700';
const dangerButton =
  'rounded-lg border border-red-200 bg-white px-4 py-2 text-sm font-medium text-red-700 transition hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-red-900 dark:bg-zinc-900 dark:text-red-300 dark:hover:bg-red-950';

/**
 * Send, resume, cancel and delete.
 *
 * The button's label is the state's own word for it — "Send campaign", "Try again",
 * "Continue sending" — because a resumable pipeline should not look like a fresh start.
 * A send always asks first: it cannot be recalled, and the confirm names how many
 * addresses will be mailed.
 */
export function CampaignSendPanel({
  campaignId,
  status,
  sendableCount,
  blockers,
}: {
  campaignId: string;
  status: CampaignStatus;
  sendableCount: number;
  /** What is missing before a send can work; empty when it can. */
  blockers: string[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<Message>(null);

  const finished = status === 'sent' || status === 'cancelled';
  const resumable = isResumableCampaignStatus(status);
  const blocked = blockers.length > 0;
  const label =
    status === 'failed'
      ? 'Try again'
      : resumable
        ? 'Continue sending'
        : status === 'sending'
          ? 'Check the send'
          : 'Send campaign';

  return (
    <div className="space-y-3">
      {blocked ? (
        <ul className="list-disc space-y-1 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 pl-8 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/60 dark:text-amber-200">
          {blockers.map((blocker) => (
            <li key={blocker}>{blocker}</li>
          ))}
        </ul>
      ) : null}

      {message ? (
        <p
          role="status"
          className={
            message.ok
              ? 'rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200'
              : 'rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300'
          }
        >
          {message.text}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {!finished ? (
          <button
            type="button"
            disabled={pending || blocked}
            className={primaryButton}
            onClick={() => {
              const confirmed = window.confirm(
                `Send "${sendableCount.toLocaleString('en-GB')}" address(es) through Brevo? An email cannot be recalled.`
              );
              if (!confirmed) return;

              startTransition(async () => {
                const result = await sendCampaignAction(campaignId);
                setMessage({ ok: result.ok, text: result.message });
                router.refresh();
              });
            }}
          >
            {pending ? 'Working…' : label}
          </button>
        ) : null}

        {!finished && status !== 'draft' ? (
          <button
            type="button"
            disabled={pending}
            className={secondaryButton}
            onClick={() =>
              startTransition(async () => {
                const result = await cancelCampaignAction(campaignId);
                setMessage(
                  result.ok
                    ? { ok: true, text: 'Campaign cancelled. Nothing further will be sent.' }
                    : { ok: false, text: result.error ?? 'The campaign could not be cancelled.' }
                );
                router.refresh();
              })
            }
          >
            Cancel campaign
          </button>
        ) : null}

        {status === 'draft' || status === 'failed' || status === 'cancelled' ? (
          <button
            type="button"
            disabled={pending}
            className={dangerButton}
            onClick={() => {
              if (!window.confirm('Delete this campaign? The record of its audience is removed.')) {
                return;
              }
              startTransition(async () => {
                const result = await deleteCampaignAction(campaignId);
                if (!result.ok) setMessage({ ok: false, text: result.error ?? 'It could not be deleted.' });
              });
            }}
          >
            Delete
          </button>
        ) : null}
      </div>
    </div>
  );
}
