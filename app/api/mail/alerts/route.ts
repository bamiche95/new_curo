import { NextResponse, type NextRequest } from 'next/server';

import { getCurrentUser } from '@/lib/auth/dal';
import { mailAlertFeed } from '@/lib/mail-alerts';

/**
 * What the bell in the top bar polls: how much of the inbox is unread, and what arrived since the
 * browser last asked.
 *
 * `?since=` is the instant from the previous answer (`cursor` in the body). Omitted, unparseable,
 * in the future or older than a day, it is treated as "from now on" — see `lib/mail-alerts` for why
 * a stale cursor must not replay.
 *
 * The session is checked here rather than trusted from `proxy.ts`, the way every other route does
 * it: a 401 is an answer the browser can act on (it stops polling), while a redirect to `/login`
 * would come back as HTML and be parsed as JSON.
 *
 * `no-store` twice over — on the request the client makes and on this response — because a cached
 * answer would tell a person about mail that arrived an hour ago, or hide mail that arrived a
 * minute ago.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const raw = request.nextUrl.searchParams.get('since');
  const feed = await mailAlertFeed(user, raw ? new Date(raw) : null);

  return NextResponse.json(feed, { headers: { 'cache-control': 'no-store' } });
}
