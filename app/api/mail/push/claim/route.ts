import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth/dal';
import { claimMailPushSubscription, endpointBody } from '@/lib/mail-notify';

/**
 * `POST /api/mail/push/claim` — this browser's subscription belongs to whoever is signed in now.
 *
 * Called by the shell on every page load, because that is the only moment anything knows both facts:
 * which browser is asking (`endpoint`, asked of the browser itself) and who is signed in (`user_id`,
 * from the session). Two things can be true, and the body says which:
 *
 *   * `enabled: true` — notifications are allowed here, so the row is re-pointed at this person. On a
 *     shared PC that is the whole mechanism: the previous user stops receiving mail on this screen
 *     the moment somebody else signs in.
 *   * `enabled: false` — the profile has a subscription but notifications are not allowed, which means
 *     somebody turned them off on this machine. The row is deleted, so nothing can arrive here.
 *
 * `claimed: false` is not an error: a browser that has never subscribed has no row to claim, and the
 * client treats it as "nothing to do".
 *
 * `known: false` is the interesting answer: the server holds no row for this endpoint, because alerts
 * were turned off somewhere else — from `/account/alerts`, or on this PC by the person who was here
 * before. The page drops its own subscription when it hears that, which is the only thing that stops
 * a browser showing "on" while nothing is being sent to it.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = endpointBody(await request.json().catch(() => null));
  if (!body) {
    return NextResponse.json({ error: 'An endpoint is required.' }, { status: 400 });
  }

  const { claimed, known } = await claimMailPushSubscription({
    userId: user.id,
    endpoint: body.endpoint,
    enabled: body.enabled,
  });

  return NextResponse.json({ ok: true, claimed, known });
}
