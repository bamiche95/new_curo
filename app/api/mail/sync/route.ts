/**
 * `POST /api/mail/sync` — the schedule's way in.
 *
 * Walks every mailbox with `sync_enabled = 1` that is active and speaks IMAP, and mirrors it with
 * the same `syncMailbox()` the CLI and the **Sync now** button use. Nothing about the mirroring
 * lives here; this route is the trigger and the report.
 *
 * The walk covers **every folder that holds mail** (`everyFolder: true`), not the button's
 * INBOX + Sent + Drafts. A screen syncs what somebody is reading; a schedule is the only thing
 * that can keep Archive current, because nobody opens Archive. Deleted Items stays listed and
 * uncopied — `selectFolderTargets` drops the trash from the `all` set, so a scheduled run cannot
 * import five thousand messages somebody deleted in Outlook.
 *
 * WHY IT IS A ROUTE AND NOT A CRON IN THE APP
 *
 * This is a single Next.js process with no scheduler. Windows Task Scheduler (or `curl` in a
 * `.bat`, or the hosting provider's cron) calls this URL on a timer, and the token below is what
 * makes that safe to expose:
 *
 * 1. **A token must be configured.** With no `MAIL_SYNC_TOKEN` the answer is `503`: a deployment
 *    that never set one has not turned the schedule on, and "wrong token" would send somebody
 *    looking for a typo in a value that does not exist.
 * 2. **The token must match**, compared with `timingSafeEqual` in `secretsMatch`, from
 *    `Authorization: Bearer <token>` — the same shape the Brevo webhook uses.
 *
 * `POST`, not `GET`: a sync opens IMAP sessions and writes rows, and a URL that does that when a
 * browser prefetches it is a URL that hurts.
 *
 * Every mailbox is walked even when an earlier one failed, and the answer says which: a scheduled
 * run that stopped at the first broken credential would leave every mailbox after it stale, and
 * the failure is already recorded on that mailbox's row for the settings screen to show.
 */
import { NextResponse, after } from 'next/server';

import { secretsMatch } from '@/lib/crypto/secret-box';
import { mailSyncToken } from '@/lib/env';
import { notifyMailboxes } from '@/lib/mail-notify';
import { listSyncableMailboxes, syncMailboxById } from '@/lib/mail-sync';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** A scheduled walk can take minutes; this is not a request anybody should wait on in a browser. */
export const maxDuration = 300;

/** The token the scheduler must present, from `Authorization: Bearer <token>`. */
function presentedToken(request: Request): string {
  const header = request.headers.get('authorization') ?? '';
  return header.replace(/^bearer\s+/i, '').trim();
}

export async function POST(request: Request) {
  const expected = mailSyncToken();
  if (!expected) {
    return NextResponse.json(
      {
        error:
          'No MAIL_SYNC_TOKEN is configured, so scheduled syncs are refused. Set one in .env and call this URL with it.',
      },
      { status: 503 }
    );
  }

  if (!secretsMatch(expected, presentedToken(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const mailboxes = await listSyncableMailboxes();
  const results: {
    mailbox: string;
    status: string;
    folders: number;
    fetched: number;
    inserted: number;
    problems: string[];
  }[] = [];

  for (const mailbox of mailboxes) {
    const result = await syncMailboxById(mailbox.id, { everyFolder: true });

    results.push({
      mailbox: mailbox.email,
      status: result.status,
      folders: result.synced,
      fetched: result.fetched,
      inserted: result.inserted,
      problems: result.problems,
    });
  }

  const failed = results.filter((row) => row.status === 'error').length;

  // Push notifications for whatever this walk brought in. Deferred with `after`, so the scheduler
  // gets its answer without waiting on FCM, Mozilla or Apple — a push service that is slow or
  // blocked must not turn a successful sync into a timeout. It is also the reason nothing about
  // notification is in the answer: this route reports the mirror, and the listener is the fast path
  // for mail that wants announcing in seconds rather than in fifteen minutes.
  after(async () => {
    try {
      await notifyMailboxes(mailboxes.map((mailbox) => mailbox.id));
    } catch (error) {
      // A failed announcement is not a failed sync. `mail_notifications` keeps the reason; the next
      // run drains the outbox.
      console.error('mail push after sync failed:', error);
    }
  });

  // 200 even when a mailbox failed: a scheduler that retries on any non-2xx would hammer a broken
  // credential every minute, and the reason is already on the mailbox row either way.
  return NextResponse.json({
    ok: failed === 0,
    mailboxes: results.length,
    failed,
    fetched: results.reduce((total, row) => total + row.fetched, 0),
    inserted: results.reduce((total, row) => total + row.inserted, 0),
    results,
  });
}
