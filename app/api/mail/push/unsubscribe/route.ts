import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth/dal';
import { endpointBody, removeMailPushSubscription } from '@/lib/mail-notify';

/**
 * `POST /api/mail/push/unsubscribe` — a browser turns its notifications off.
 *
 * The row is deleted, not deactivated: nothing should ever be delivered to this endpoint again, and a
 * row that is merely switched off is a row somebody later wonders about. The delete is scoped to the
 * signed-in person, so an endpoint cannot be removed from somebody else's list by anyone who learns
 * its URL.
 *
 * The browser also calls `PushSubscription.unsubscribe()` on its own side; this is the half that the
 * server needs to know about. Either can happen without the other — a profile wiped mid-request, a
 * push service deactivating an endpoint — which is why the delivery path treats 404 and 410 as "this
 * subscription is finished" rather than assuming this route ran.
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

  const { removed } = await removeMailPushSubscription({ userId: user.id, endpoint: body.endpoint });
  return NextResponse.json({ ok: true, removed });
}
