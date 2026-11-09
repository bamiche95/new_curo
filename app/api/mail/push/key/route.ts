import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth/dal';
import { mailPushKey } from '@/lib/mail-notify';

/**
 * The public VAPID key a browser needs before it can subscribe.
 *
 * Served at runtime rather than inlined into the bundle as `NEXT_PUBLIC_…` during the build, so
 * rotating the key pair is an `.env` edit and a restart. It is not a secret — it is handed to every
 * browser that asks — but a signed-out visitor has no reason to have it, and the route answers 401
 * rather than trusting `proxy.ts` alone.
 *
 * `enabled: false` means push is not configured on this deployment. The bell still works; only the
 * opt-in button has nothing to offer, and it says so instead of failing silently.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  return NextResponse.json(mailPushKey(), { headers: { 'cache-control': 'no-store' } });
}
