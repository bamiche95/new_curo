/**
 * `POST /api/email/reconcile` — pulls Brevo's campaign reports into the CRM.
 *
 * WHY THIS ROUTE EXISTS
 *
 * Brevo reports opens, clicks and bounces by POSTing to a webhook, and this CRM is a
 * machine on the office network: `crm.recman.com` does not resolve from the internet, so
 * no delivery Brevo attempts can ever succeed. Statistics therefore travel the other way
 * — this route calls Brevo, not the reverse (`lib/email/campaign-reconcile.ts`).
 *
 * WHY IT IS A ROUTE AND NOT A CRON IN THE APP
 *
 * Same reason as `/api/mail/sync`: one Next.js process, no scheduler. Windows Task
 * Scheduler calls this URL on a timer, and the token is what makes that safe:
 *
 * 1. **A token must be configured.** With neither `EMAIL_STATS_SYNC_TOKEN` nor
 *    `MAIL_SYNC_TOKEN` set the answer is `503` — a deployment that never set one has not
 *    switched the pull on, and "wrong token" would send somebody hunting for a typo in a
 *    value that does not exist.
 * 2. **The token must match**, compared with `timingSafeEqual` in `secretsMatch`, from
 *    `Authorization: Bearer <token>`.
 *
 * `POST`, not `GET`: a run writes rows and spends the Brevo account's rate limit, so a
 * URL that does that on a browser prefetch is a URL that hurts.
 *
 * WHAT A RUN COSTS
 *
 * One campaign costs one Brevo request when nothing is due: its report is read for display,
 * and the recipient export is only asked for again once it is stale (fifteen minutes for a
 * campaign sent today, six hours after that). When it is due, one export is queued — the
 * `all` file, which carries every status column — and the run collects it if Brevo has
 * finished, otherwise the next run does. `limit` defaults to five campaigns so a
 * fifteen-minute schedule stays comfortably inside the account's per-minute quota.
 */
import { NextResponse } from 'next/server';

import { secretsMatch } from '@/lib/crypto/secret-box';
import { getBrevoCredentials } from '@/lib/data/email-settings';
import { reconcileRecentCampaigns } from '@/lib/email/campaign-reconcile';
import { emailStatsSyncToken } from '@/lib/env';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Downloads can take a while on a large audience; this is not a browser request. */
export const maxDuration = 300;

/** The token the scheduler must present, from `Authorization: Bearer <token>`. */
function presentedToken(request: Request): string {
  const header = request.headers.get('authorization') ?? '';
  return header.replace(/^bearer\s+/i, '').trim();
}

/** `?days=` and `?limit=`, bounded. Anything unparsable falls back to the default. */
function bounded(raw: string | null, fallback: number, min: number, max: number): number {
  const value = Number(raw ?? '');
  if (!Number.isInteger(value) || value < min || value > max) return fallback;
  return value;
}

export async function POST(request: Request) {
  const expected = emailStatsSyncToken();
  if (!expected) {
    return NextResponse.json(
      {
        error:
          'Neither EMAIL_STATS_SYNC_TOKEN nor MAIL_SYNC_TOKEN is configured, so scheduled statistics pulls are refused. Set one in .env and call this URL with it.',
      },
      { status: 503 }
    );
  }

  if (!secretsMatch(expected, presentedToken(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let apiKey: string;
  try {
    apiKey = (await getBrevoCredentials()).apiKey;
  } catch (error) {
    // No saved key is a configuration answer, not a server fault: 503 says "not set up",
    // and the message is the one the settings screen would show.
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 503 }
    );
  }

  const url = new URL(request.url);
  const report = await reconcileRecentCampaigns({
    apiKey,
    days: bounded(url.searchParams.get('days'), 30, 1, 365),
    limit: bounded(url.searchParams.get('limit'), 5, 1, 50),
    // A scheduled run does not wait: an export it has just asked for is collected by the
    // next run, which keeps this answer fast and the job cheap.
    pollAttempts: 1,
  });

  // 200 even when a campaign failed, for the reason `/api/mail/sync` gives: a scheduler
  // that retries on any non-2xx would hammer a broken credential every minute, and the
  // reason is already on the campaign's row for the page to show.
  return NextResponse.json({
    ok: report.problems.length === 0,
    examined: report.examined,
    unchanged: report.unchanged,
    applied: report.applied,
    pending: report.pending,
    problems: report.problems,
    campaigns: report.campaigns.map((campaign) => ({
      campaign: campaign.name,
      providerCampaignId: campaign.providerCampaignId,
      unchanged: campaign.unchanged,
      applied: campaign.applied,
      duplicates: campaign.duplicates,
      ignored: campaign.ignored,
      requested: campaign.requested,
      pending: campaign.pending,
      stats: campaign.stats,
      problems: campaign.problems,
    })),
  });
}
