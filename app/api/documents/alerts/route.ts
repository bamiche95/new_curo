import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth/dal';
import { documentExpiryFeed } from '@/lib/document-alerts';

/**
 * What the expiry dialog and the sidebar badge poll: every document this person owes an answer
 * about, and how many there are.
 *
 * No parameters, unlike the mail bell's `?since=`: an expiry reminder is not a stream of arrivals
 * but a standing answer to "what is about to run out right now", computed from rows on every
 * request. Nothing to catch up on, nothing to replay, and no cursor that can go stale.
 *
 * The session is checked here rather than trusted from `proxy.ts`, the way every other route does
 * it: a 401 is an answer the browser can act on (it stops polling), while a redirect to `/login`
 * would come back as HTML and be parsed as JSON.
 *
 * `no-store`, because a cached answer would tell somebody about a document they answered an hour
 * ago, or hide one whose expiry was corrected this morning.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const feed = await documentExpiryFeed(user);

  return NextResponse.json(feed, { headers: { 'cache-control': 'no-store' } });
}
