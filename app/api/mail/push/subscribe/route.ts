import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth/dal';
import { saveMailPushSubscription, subscriptionBody } from '@/lib/mail-notify';

/**
 * `POST /api/mail/push/subscribe` — a browser turns its notifications on.
 *
 * The body is `PushSubscription.toJSON()`: `{ endpoint, keys: { p256dh, auth } }`. The row is keyed
 * on the hashed endpoint, so subscribing twice (or resubscribing after the browser rotated its
 * endpoint) refreshes one row rather than piling up several, and signing in as somebody else *moves*
 * that row to them — see `claimSubscription` in `lib/mail-notify-core.ts` for why that is the point.
 *
 * The session is what decides `user_id`; nothing in the body can name a person. The user agent is
 * stored because `/account/alerts` shows it: "Chrome on Windows" is how somebody recognises the PC
 * they need to turn off.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = subscriptionBody(await request.json().catch(() => null));
  if (!body) {
    return NextResponse.json(
      { error: 'That is not a push subscription this browser could have created.' },
      { status: 400 }
    );
  }

  await saveMailPushSubscription({
    userId: user.id,
    body,
    userAgent: request.headers.get('user-agent'),
  });

  return NextResponse.json({ ok: true });
}
