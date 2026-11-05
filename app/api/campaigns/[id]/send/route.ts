/**
 * `POST /api/campaigns/[id]/send` — runs (or resumes) a campaign.
 *
 * A route handler rather than a Server Action because a send can take half a minute:
 * `maxDuration` is set explicitly, the response reports which step was reached, and a
 * partial run is a `409` the caller can retry rather than a thrown error. The one
 * caller in the UI is the campaign page's button, which shows the message verbatim.
 */
import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth/dal';
import { runCampaignSend } from '@/lib/email/campaign-send';

// A send polls the provider for an import, so it needs more than the default budget.
export const maxDuration = 60;
export const runtime = 'nodejs';

/** The public origin links in the email are built from. */
function baseUrl(request: Request): string {
  const configured = process.env.APP_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? '';
  const trimmed = configured.trim().replace(/\/+$/, '');
  return trimmed || new URL(request.url).origin;
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!user.isAdmin) {
    return NextResponse.json(
      { error: 'Only an administrator can send campaigns.' },
      { status: 403 }
    );
  }

  const { id } = await context.params;
  if (!id) return NextResponse.json({ error: 'Missing campaign.' }, { status: 400 });

  const result = await runCampaignSend({ campaignId: id, baseUrl: baseUrl(request) });

  // 200 sent, 409 "not finished yet, run it again", 502 the provider refused.
  const status = result.ok ? 200 : result.status === 'failed' ? 502 : 409;

  return NextResponse.json(result, { status });
}
