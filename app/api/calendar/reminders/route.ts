import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth/dal';
import { calendarReminderFeed } from '@/lib/calendar-reminders';

/**
 * What the reminder modal and the sidebar badge poll: every event this person owes an answer
 * to today, and how many there are.
 *
 * No parameters, unlike the mail bell's `?since=`: a reminder is not a stream of arrivals but
 * a standing answer to "what is due right now", computed from rows on every request. Nothing
 * to catch up on, nothing to replay, and no cursor that can go stale.
 *
 * The session is checked here rather than trusted from `proxy.ts`, the way every other route
 * does it: a 401 is an answer the browser can act on (it stops polling), while a redirect to
 * `/login` would come back as HTML and be parsed as JSON.
 *
 * `no-store`, because a cached answer would tell someone about an appointment they answered
 * an hour ago, or hide one that came due this morning.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const feed = await calendarReminderFeed(user);

  return NextResponse.json(feed, { headers: { 'cache-control': 'no-store' } });
}
