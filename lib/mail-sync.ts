import 'server-only';

/**
 * Syncing a mailbox from inside the app.
 *
 * Three places need it and none of them is a script: a folder that has not been read in a while
 * syncs while its page renders, the **Sync now** button in the folder rail, and the scheduled
 * `/api/mail/sync` route. All three call `syncMailbox()` from
 * `lib/exchange/mail-sync-runner.ts` — the same function `npm run mail:sync` runs — so there is
 * one implementation of the watermark and reconciliation rules, not four.
 *
 * WHY THE RUNNER IS SHARED RATHER THAN RE-IMPLEMENTED
 *
 * A second copy would drift the first time one of them was fixed, and the drift would show up as
 * "the CLI sees my new mail and the button does not", which is exactly the class of bug this
 * module exists to make impossible.
 *
 * WHY THERE IS A SINGLE-FLIGHT MAP
 *
 * A render, a button press and the scheduled route can all ask for the same mailbox at the same
 * moment — the first page load after a deploy is the obvious case. Two IMAP sessions mirroring
 * the same folder would both write the same rows and both move the watermark, and the slower one
 * would win. The map collapses them into one run whose result everybody awaiting it shares.
 */

import { mailboxCredentials } from '@/lib/data/exchange-mailboxes';
import { getPool, queryOne, queryRows } from '@/lib/db';
import { mailViewSyncSeconds } from '@/lib/env';
import {
  syncMailbox,
  type MailboxSyncResult,
  type MailboxTarget,
  type SyncDb,
} from '@/lib/exchange/mail-sync-runner';

/**
 * The pool the app already shares, in the shape the runner asks for: anything with mysql2's
 * `query()`. Passing the pool — not a fresh connection — is what keeps a page-view sync from
 * opening a second socket to MySQL.
 */
const pool: SyncDb = {
  query: (sql, params = []) => getPool().query(sql, params),
};

/**
 * The folders a full app-initiated sync copies. INBOX is implicit; these two follow what was just
 * sent and what is being composed, so the rail is right immediately after either.
 */
const APP_SYNC_ROLES = ['sent', 'drafts'];

/**
 * The ceiling on one app-initiated run, per folder.
 *
 * A first sync of a 2 000-message Inbox would otherwise be a request that runs for minutes and a
 * page that never answers. `limit` reads oldest first and moves the watermark only as far as it
 * got, so the next run continues where this one stopped — the mirror fills over a few page views
 * rather than in one, and nothing is ever skipped.
 *
 * The schedule inherits the same ceiling, which is why a scheduled run is short too: a fresh
 * mailbox fills at 200 messages per folder every five minutes, and a mailbox that is merely five
 * minutes behind catches up in the one run. Prime a brand-new mirror with
 * `npm run mail:sync -- --all-folders` rather than waiting for the timer.
 */
const APP_SYNC_LIMIT = 200;

/** One mailbox, by identity only: enough to sync it, no password. */
export type SyncableMailbox = { id: string; name: string; email: string };

const inFlight = new Map<string, Promise<MailboxSyncResult>>();

/**
 * Runs `work` once per key, however many callers ask at the same time.
 *
 * The entry is removed when the run settles — including when it throws — so a failed sync does
 * not poison the next attempt.
 */
function once(key: string, work: () => Promise<MailboxSyncResult>): Promise<MailboxSyncResult> {
  const running = inFlight.get(key);
  if (running) return running;

  const started = work().finally(() => {
    inFlight.delete(key);
  });
  inFlight.set(key, started);
  return started;
}

/** Whether a folder has gone longer than `MAIL_VIEW_SYNC_SECONDS` without a sync. */
export function folderNeedsSync(lastSyncedAt: Date | null): boolean {
  if (!lastSyncedAt) return true;
  const age = Date.now() - new Date(lastSyncedAt).getTime();
  return !Number.isFinite(age) || age >= mailViewSyncSeconds() * 1000;
}

/** The mailboxes the schedule should walk: active, IMAP, and not switched off. */
export async function listSyncableMailboxes(): Promise<SyncableMailbox[]> {
  return queryRows<SyncableMailbox>(
    `SELECT id, name, email
       FROM exchange_mailboxes
      WHERE sync_enabled = 1 AND is_active = 1 AND protocol = 'imap' AND imap_host IS NOT NULL
      ORDER BY name`
  );
}

/** A failure the runner never saw, in the shape its callers already handle. */
function failure(error: string): MailboxSyncResult {
  return {
    ok: false,
    status: 'error',
    synced: 0,
    problems: [error],
    fetched: 0,
    inserted: 0,
    updated: 0,
    attachments: 0,
    renumbered: [],
  };
}

/**
 * One mailbox, ready to hand to the runner: its name and email for the log, and its decrypted
 * IMAP settings. `error` is a sentence the caller can show as-is.
 */
async function targetOf(
  mailboxId: string
): Promise<{ ok: true; target: MailboxTarget } | { ok: false; error: string }> {
  const row = await queryOne<{ id: string; name: string; email: string }>(
    'SELECT id, name, email FROM exchange_mailboxes WHERE id = ? LIMIT 1',
    [mailboxId]
  );
  if (!row) return { ok: false, error: 'That mailbox no longer exists.' };

  const credentials = await mailboxCredentials(mailboxId);
  if (!credentials.ok) return { ok: false, error: credentials.error };
  if (credentials.protocol !== 'imap') {
    return { ok: false, error: 'That mailbox is set up for EWS, and the mirror reads IMAP.' };
  }

  return { ok: true, target: { ...row, settings: credentials.settings } };
}

/** What asked for the run: a button on a screen, or the schedule. */
export type MailboxSyncRequest = {
  /** The folder the screen is showing, refreshed along with the default set (Sync now). */
  alsoFolder?: string;
  /**
   * Mirror every folder that holds mail, rather than INBOX + Sent + Drafts.
   *
   * The schedule asks for this. Nobody is looking at Archive at 03:00, and without it a folder
   * only refreshes when somebody opens it — which is exactly the folder nobody opens. Deleted
   * Items is still left alone: `selectFolderTargets` drops the trash from the `all` set, because
   * what is in it was deleted somewhere else.
   */
  everyFolder?: boolean;
};

/**
 * Syncs one mailbox, reconciled: INBOX plus Sent and Drafts, the folder on screen when the caller
 * names one — pressing Sync now while reading Archive should refresh Archive — or every mail
 * folder when the schedule asks for that.
 *
 * `onLog` is left off, so a sync does not write a page of narration into the server log on every
 * click. The same facts end up in `exchange_mailboxes.last_sync_*` and `mail_folders`, which is
 * where the screens read them.
 */
export async function syncMailboxById(
  mailboxId: string,
  request: MailboxSyncRequest = {}
): Promise<MailboxSyncResult> {
  return once(`mailbox:${mailboxId}`, async () => {
    const prepared = await targetOf(mailboxId);
    if (!prepared.ok) return failure(prepared.error);

    return syncMailbox({
      db: pool,
      mailbox: prepared.target,
      // `all` answers the folder question outright — `selectFolderTargets` returns before it reads
      // `roles` or `also` — so passing them alongside it would be dead arguments.
      ...(request.everyFolder
        ? { all: true }
        : {
            roles: APP_SYNC_ROLES,
            also: request.alsoFolder ? [request.alsoFolder] : undefined,
          }),
      reconcile: true,
      sweepTrash: true,
      limit: APP_SYNC_LIMIT,
    });
  });
}

/**
 * Syncs the one folder somebody is looking at.
 *
 * No reconciliation: that pass walks every folder the mirror holds, and a page render is not the
 * place to ask a mail server five questions about folders nobody opened. No trash sweep either —
 * Delete and Restore keep their own promises, and this run is about the list in front of the
 * reader.
 */
export async function syncFolderForView(input: {
  mailboxId: string;
  folderPath: string;
}): Promise<MailboxSyncResult> {
  const key = `folder:${input.mailboxId}:${input.folderPath.toLowerCase()}`;

  return once(key, async () => {
    const prepared = await targetOf(input.mailboxId);
    if (!prepared.ok) return failure(prepared.error);

    return syncMailbox({
      db: pool,
      mailbox: prepared.target,
      folders: [input.folderPath],
      reconcile: false,
      sweepTrash: false,
      limit: APP_SYNC_LIMIT,
    });
  });
}
