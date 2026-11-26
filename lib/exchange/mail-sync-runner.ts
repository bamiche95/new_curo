/**
 * Mirroring one mailbox, as a function rather than a script.
 *
 * What used to be the body of `scripts/mail-sync.mjs` lives here, so that the three things that
 * need it — the CLI, the **Sync now** button on `/mail`, and the scheduled `/api/mail/sync`
 * route — run the same code. A second copy of this logic would be a second set of rules about
 * watermarks, UIDVALIDITY and reconciliation, and the two would drift the first time one of them
 * was fixed.
 *
 * WHAT THE CALLER OWNS
 *
 * - **The password.** `mailbox.settings` arrives decrypted, so this module never reads
 *   `EMAIL_SECRET_KEY` and never has a reason to touch a credential.
 * - **The database.** `db` is anything with mysql2's `query()` shape: the CLI passes its
 *   `mysql2/promise` connection, the app passes the shared pool.
 * - **The narration.** `onLog` receives the lines the CLI has always printed. The app passes
 *   nothing, so a request does not write a small novel to the server log.
 *
 * Nothing here imports `lib/db`, `server-only` or a `@/` alias, for the same reason
 * `lib/crypto/secret-box-core.ts` exists: a plain Node process loads this module too. The sibling
 * imports spell out `.ts` because Node resolves a relative specifier only when the extension is
 * there — see `allowImportingTsExtensions` in tsconfig.json.
 */
import { randomUUID } from 'node:crypto';

import type { ImapFlow } from 'imapflow';

import { isTrashFolder, mailFoldersOf, trashFolderOf } from './folder-kind.ts';
import {
  describeImapFailure,
  listFolders,
  withImapClient,
  type ImapConnectionSettings,
  type ImapFailureKind,
  type MailFolder,
} from './imap-client.ts';
import * as mirror from './mail-mirror-sql.ts';
import { syncFolder, type FolderSyncOutcome, type MirroredMessage } from './mail-sync.ts';
import { isHoldExpired, TRASH_HOLD_DAYS } from '../mail-retention.ts';

/**
 * How many message ids one DELETE carries.
 *
 * Declared at the top rather than beside the function that uses it, because everything below
 * runs before a caller can touch it: a `const` further down would still be in its temporal dead
 * zone when the first folder is processed.
 */
const DROP_BATCH = 500;

/** The only connection method this module uses, so a pool and a connection are interchangeable. */
export type SyncDb = {
  query(sql: string, params?: unknown[]): Promise<unknown>;
};

/** One mailbox to mirror. `settings.password` is already decrypted by the caller. */
export type MailboxTarget = {
  id: string;
  name: string;
  email: string;
  settings: ImapConnectionSettings;
};

export type SyncMailboxOptions = {
  db: SyncDb;
  mailbox: MailboxTarget;
  /** Folders to copy, by IMAP path. Undefined means the default set — see `selectFolderTargets`. */
  folders?: string[];
  /**
   * Roles to add to the default set, as `mail_folders.special_use` spells them: `sent`, `drafts`.
   * Ignored when `folders` names what to copy, because a named list is already an answer.
   */
  roles?: string[];
  /**
   * Extra folders to copy *in addition to* the default set, by IMAP path. A path the server does
   * not list is ignored: the screen that asked for it may be showing a folder that was renamed in
   * Outlook a second ago, and that is a reason to sync the rest, not to fail the run.
   */
  also?: string[];
  /** Copy every folder that holds mail (the CLI's `--all-folders`). */
  all?: boolean;
  /** Include Deleted Items in the chosen set; it is otherwise listed only. */
  withTrash?: boolean;
  /** Forget rows whose message the server no longer has. Off for a quick single-folder sync. */
  reconcile?: boolean;
  /** Keep the trash hold's promises. On unless a caller says otherwise. */
  sweepTrash?: boolean;
  full?: boolean;
  limit?: number;
  /** false skips the 12 kB per message that produces a snippet. */
  snippets?: boolean;
  batchSize?: number;
  dryRun?: boolean;
  onLog?: (line: string) => void;
};

export type MailboxSyncResult = {
  /** True when every folder copied and nothing needed reporting. */
  ok: boolean;
  status: 'ok' | 'partial' | 'error';
  /** Folders copied without a problem. */
  synced: number;
  /** One sentence per thing that went wrong, in the server's own terms. */
  problems: string[];
  /** Messages this run read from the server, across folders. */
  fetched: number;
  inserted: number;
  updated: number;
  attachments: number;
  /** Paths the server renumbered, so their stored UIDs are gone by definition. */
  renumbered: string[];
};

/** One `SELECT`: mysql2 answers `[rows, fields]`, and only the first half is wanted here. */
async function readRows<T>(db: SyncDb, sql: string, params: unknown[] = []): Promise<T[]> {
  const [result] = (await db.query(sql, params)) as [T[]];
  return result ?? [];
}

/** One write, when only the affected-row count matters. */
async function changed(db: SyncDb, sql: string, params: unknown[] = []): Promise<number> {
  const [result] = (await db.query(sql, params)) as [{ affectedRows?: number }];
  return Number(result?.affectedRows ?? 0);
}

/** What the mirror already holds for one folder, plus the administrator's off switch. */
type FolderState = {
  id: string;
  path: string;
  uidValidity: string | null;
  highestUid: number;
  syncEnabled: boolean;
};

/**
 * Connects and walks the chosen folders: the whole of "pull this mailbox into MySQL".
 *
 * A failure inside one folder is recorded against that folder and the next one still runs; a
 * failure of the connection itself ends the mailbox, because every later folder would only repeat
 * the sentence. Nothing is thrown: an unreachable mailbox comes back as `status: 'error'` with the
 * reason in `problems`, because all three callers have to survive it.
 */
export async function syncMailbox(options: SyncMailboxOptions): Promise<MailboxSyncResult> {
  const { db, mailbox } = options;
  const log = options.onLog ?? (() => undefined);
  const dryRun = options.dryRun === true;
  const reconcile = options.reconcile === true;
  const sweep = options.sweepTrash !== false;
  const settings = mailbox.settings;

  // The endpoint without the password, which is all any error sentence needs.
  const endpoint = { host: settings.host, port: settings.port, secure: settings.secure };

  const result: MailboxSyncResult = {
    ok: false,
    status: 'error',
    synced: 0,
    problems: [],
    fetched: 0,
    inserted: 0,
    updated: 0,
    attachments: 0,
    renumbered: [],
  };

  log(`\n=== ${mailbox.name} <${mailbox.email}> ===`);
  log(
    `  ${settings.secure ? 'imaps' : 'imap'}://${settings.host}:${settings.port} · ` +
      `${settings.secure ? 'implicit TLS' : 'STARTTLS'} · ` +
      `${settings.verifyTls ? 'certificate verified' : 'certificate NOT verified'}` +
      `${settings.username ? ` · ${settings.username}` : ''}`
  );

  try {
    await withImapClient(settings, async (client) => {
      const listed = await listFolders(client);
      const mail = mailFoldersOf(listed);
      const trash = trashFolderOf(mail);
      const chosen = selectFolderTargets(listed, mail, options);
      const named = (path: string) => isNamed(options, path);

      const states = new Map<string, FolderState>();
      for (const state of await readRows<{
        id: string;
        path: string;
        uid_validity: unknown;
        highest_uid: unknown;
        synced_uid: unknown;
        sync_enabled: unknown;
      }>(db, mirror.FOLDER_STATES, [mailbox.id])) {
        // `synced_uid` is what the last successful run proved it had read; `MAX(uid)` is the
        // fallback for folders that predate the column. Taking the larger of the two is wrong:
        // a restored message sits at the top of its folder without the rows underneath, so the
        // stored proof wins whenever there is one.
        const proven = Number(state.synced_uid);
        states.set(state.path, {
          id: state.id,
          path: state.path,
          uidValidity: state.uid_validity === null ? null : String(state.uid_validity),
          highestUid: proven > 0 ? proven : Number(state.highest_uid),
          syncEnabled: Number(state.sync_enabled) === 1,
        });
      }

      /** Row ids by path, for the reconcile and trash passes that run after this loop. */
      const folderIds = new Map<string, string>();
      /** Folders the server renumbered in this run: their stored UIDs mean nothing now. */
      const renumbered = new Set<string>();

      // One pass over the folders that hold mail, doing three different things: writing the row
      // every folder needs so the rail can list it, copying the ones this run asked for, and
      // recording the reason when a copy fails. A trash folder stops after its row.
      for (const folder of mail) {
        const stored = states.get(folder.path);
        const trashFolder = isTrashFolder(folder);
        const listedOnly = trashFolder && !options.withTrash && !named(folder.path);

        // The administrator's off switch. The trash folder is exempt: `sync_enabled = 0` is how
        // *the sync* records "listed but not copied", and honouring it as an opt-out would make
        // the Deleted Items row impossible to keep.
        if (stored && !stored.syncEnabled && !named(folder.path) && !trashFolder) {
          log(`  ⏭️  ${folder.path}: sync is switched off for this folder, skipped.`);
          folderIds.set(folder.path, stored.id);
          continue;
        }

        // The row is written before the folder is read, so that a folder which cannot be opened
        // still has somewhere to record why.
        const folderId = stored?.id ?? randomUUID();
        folderIds.set(folder.path, folderId);

        if (!dryRun) {
          await db.query(
            mirror.FOLDER_UPSERT,
            mirror.folderUpsertParams({
              id: folderId,
              mailboxId: mailbox.id,
              folder,
              now: new Date(),
              syncEnabled: !listedOnly,
            })
          );
        }

        if (listedOnly) {
          log(
            `  📋 ${folder.path}: listed only, its ${folder.messageCount ?? 0} message(s) stay in Outlook`
          );
          continue;
        }

        // Listed in the rail so the mailbox looks like itself, but not copied on this run.
        if (!chosen.includes(folder)) {
          log(`  ➕ ${folder.path}: listed, not copied by this run`);
          continue;
        }

        const outcome = await mirrorFolder({
          db,
          client,
          endpoint,
          mailboxId: mailbox.id,
          folder,
          folderId,
          state: stored ?? { id: folderId, path: folder.path, uidValidity: null, highestUid: 0 },
          options,
          log,
          totals: result,
        });

        if (outcome.ok) {
          if (outcome.reset) renumbered.add(folder.path);
          result.synced += 1;
          continue;
        }

        result.problems.push(`${folder.path}: ${outcome.error}`);
        if (outcome.fatal) break;
      }

      result.renumbered = [...renumbered];

      if (dryRun || !reconcile) return;

      for (const folder of mail) {
        if (isTrashFolder(folder)) continue;
        const stored = states.get(folder.path);
        // Nothing was stored before this run, so there is nothing that could have gone missing;
        // a folder whose sync is off is deliberately frozen; a renumbered folder was just read
        // from scratch and its old UIDs are already gone.
        if (!stored || !stored.syncEnabled || renumbered.has(folder.path)) continue;

        const folderId = folderIds.get(folder.path) ?? stored.id;
        const forgotten = await reconcileFolder(db, client, folder, folderId);

        if (forgotten === null) {
          result.problems.push(
            `${folder.path}: the server would not answer which messages it holds`
          );
          continue;
        }
        if (forgotten > 0) {
          log(`  🧹 ${folder.path}: forgot ${forgotten} message(s) the server no longer has`);
        }
      }

      if (trash && sweep) {
        const trashId = folderIds.get(trash.path) ?? states.get(trash.path)?.id ?? null;
        if (!trashId) return;

        const swept = await sweepTrashRows(db, client, trash, trashId);
        if (swept.searched === false) {
          result.problems.push(`${trash.path}: the server would not answer which messages it holds`);
        } else if (swept.dropped > 0) {
          log(
            `  🗑️  ${trash.path}: forgot ${swept.dropped} held message(s) — ` +
              `${swept.expired} past the ${TRASH_HOLD_DAYS}-day hold, ${swept.gone} gone from Deleted Items`
          );
        }
      }
    });
  } catch (error) {
    // A folder name the server does not have, and anything thrown before a folder was even
    // reached: the sentence is already written for a person, so it is not run through
    // `describeImapFailure`, which would wrap it in "not with anything this client understands".
    const sentence =
      error instanceof Error && error.name === 'FolderChoiceError'
        ? error.message
        : describeImapFailure(error, endpoint).error;
    result.problems.push(sentence);
    log(`  ❌ ${sentence}`);
  }

  result.status = result.problems.length === 0 ? 'ok' : result.synced > 0 ? 'partial' : 'error';
  result.ok = result.problems.length === 0;

  // Anything that could not be linked when it arrived — a contact added afterwards, an address
  // put on a record the day after the mail came in — is picked up here rather than waiting for
  // somebody to remember `npm run mail:backfill-links`. Three statements over this mailbox's
  // unlinked rows and no server traffic at all, so it runs after every sync, including one whose
  // folders failed: the link is about the database, not about the mailbox being reachable.
  //
  // It cannot spoil the run. A failure here is logged and dropped, because the folders are what
  // the run was about and the next run tries again.
  if (!dryRun) {
    try {
      const now = new Date();
      let linked = 0;

      for (const sql of [
        mirror.linkPendingSql(true),
        mirror.linkPendingAccountSql(true),
        mirror.linkPendingHistorySql(true),
      ]) {
        linked += await changed(db, sql, [mailbox.id, now, now]);
      }

      if (linked > 0) log(`  🔗 linked ${linked} earlier message(s) to a customer`);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      log(`  ⚠️  earlier messages could not be linked: ${reason}`);
    }
  }

  await recordMailboxHealth(db, mailbox.id, result.status, result.problems.join(' | '), dryRun);

  log(
    result.problems.length === 0
      ? `  🎉 ${result.synced} folder(s) up to date.`
      : `  ⚠️  ${result.synced} folder(s) synced, ${result.problems.length} with a problem.`
  );

  return result;
}

/** Whether this folder was named by the caller, which overrides every default below. */
function isNamed(options: SyncMailboxOptions, path: string): boolean {
  return (options.folders ?? []).some((want) => want.toLowerCase() === path.toLowerCase());
}

/**
 * Which folders this run should copy, and why it cannot copy any.
 *
 * `listed` is everything the server lists and `mail` is the subset that holds mail, so the two
 * questions are answered from the right list: an explicit folder is matched against everything
 * (somebody who names `Calendar` means the calendar, and this module is in no position to argue),
 * while the defaults only ever choose mail folders.
 *
 * The default is INBOX, plus whatever roles the caller asked for on top of it. The app asks for
 * Sent and Drafts, so a message just sent and the one being composed are both there without
 * waiting for a second run; the CLI asks for nothing and still mirrors INBOX alone.
 */
function selectFolderTargets(
  listed: MailFolder[],
  mail: MailFolder[],
  options: SyncMailboxOptions
): MailFolder[] {
  const wanted = options.folders ?? [];

  if (wanted.length > 0) {
    const byPath = new Map(listed.map((folder) => [folder.path.toLowerCase(), folder]));
    const chosen: MailFolder[] = [];

    for (const want of wanted) {
      // Case-insensitively: IMAP folder names are case-sensitive except INBOX, but a person
      // typing "sent items" means the folder, not a spelling lesson.
      const match = byPath.get(want.toLowerCase());
      if (!match) {
        const listing = listed.map((folder) => folder.path).join(', ') || '(none)';
        throw folderChoiceError(`No folder "${want}" on this mailbox. It lists: ${listing}`);
      }
      if (!chosen.includes(match)) chosen.push(match);
    }

    return chosen;
  }

  // Deleted Items holds mail, so it survives `mailFoldersOf`; it is still not copied unless asked
  // for by name or by flag, because most of what is in it was deleted somewhere else.
  if (options.all) return mail.filter((folder) => options.withTrash || !isTrashFolder(folder));

  const inbox = mail.find((folder) => folder.path.toUpperCase() === 'INBOX');
  if (!inbox) {
    const listing = listed.map((folder) => folder.path).join(', ') || '(none)';
    throw folderChoiceError(`This mailbox lists no INBOX. It lists: ${listing}`);
  }

  const chosen = [inbox];
  for (const role of options.roles ?? []) {
    const match = mail.find((folder) => folder.specialUse === role && !isTrashFolder(folder));
    if (match && !chosen.includes(match)) chosen.push(match);
  }

  // Folders the screen on top of the default set asked for by name — the one somebody is reading
  // when they press Sync now, which may well be neither INBOX nor a role.
  for (const extra of options.also ?? []) {
    const match = mail.find((folder) => folder.path.toLowerCase() === extra.toLowerCase());
    if (match && !chosen.includes(match)) chosen.push(match);
  }

  return chosen;
}

function folderChoiceError(message: string): Error {
  const error = new Error(message);
  error.name = 'FolderChoiceError';
  return error;
}

/** Everything one folder copy needs, gathered so the call site stays readable. */
type FolderJob = {
  db: SyncDb;
  client: ImapFlow;
  /** The endpoint without the password, for the error sentences. */
  endpoint: { host: string; port: number; secure: boolean };
  mailboxId: string;
  folder: MailFolder;
  folderId: string;
  /** What the mirror held for this folder before the run started. */
  state: { id: string; path: string; uidValidity: string | null; highestUid: number };
  options: SyncMailboxOptions;
  log: (line: string) => void;
  /** Accumulated across folders, so the caller can report the run as a whole. */
  totals: MailboxSyncResult;
};

/**
 * Reads one folder and writes what came back.
 *
 * `fatal` is the interesting return value: it says the failure belonged to the connection rather
 * than to the folder, which is what stops the caller from asking the remaining folders the same
 * question of a socket that is already gone.
 */
async function mirrorFolder(job: FolderJob): Promise<
  { ok: true; reset: boolean } | { ok: false; error: string; fatal: boolean }
> {
  const { db, client, endpoint, mailboxId, folder, folderId, state, options, log, totals } = job;
  const dryRun = options.dryRun === true;
  const limit = options.limit;

  const startedAt = Date.now();
  const stats = { fetched: 0, inserted: 0, updated: 0, attachments: 0, reported: 0, maxUid: 0 };

  try {
    const outcome = await syncFolder(client, folder, state, {
      full: options.full === true,
      limit,
      snippets: options.snippets !== false,
      batchSize: options.batchSize,

      onReset: async () => {
        if (dryRun) {
          log(`  ⟲ ${folder.path}: UIDVALIDITY changed, a real run would forget its messages`);
          return;
        }

        // Attachments before messages: there are no foreign keys in this schema, so deleting the
        // messages first would leave attachment rows pointing at ids that no longer exist.
        await db.query(mirror.ATTACHMENTS_IN_FOLDER_DELETE, [folderId]);
        const deleted = await changed(db, mirror.MESSAGES_IN_FOLDER_DELETE, [folderId]);
        log(`  ⟲ ${folder.path}: UIDVALIDITY changed, forgot ${deleted} stored message(s)`);
      },

      onBatch: async (messages) => {
        stats.fetched += messages.length;
        for (const message of messages) {
          stats.attachments += message.attachments.length;
          // The highest UID the run actually took, which is how far a `--limit`ed run has
          // advanced — and the only honest watermark it can record.
          if (message.uid > stats.maxUid) stats.maxUid = message.uid;
        }

        if (!dryRun) {
          const written = await writeBatch(db, mailboxId, folderId, messages);
          stats.inserted += written.inserted;
          stats.updated += written.updated;
        }

        // One line per thousand rather than per batch: 23 000 messages would otherwise be 115
        // lines for an event that ends in a single summary line anyway.
        if (stats.fetched - stats.reported >= 1000) {
          stats.reported = stats.fetched;
          log(`  … ${folder.path}: ${stats.fetched} read`);
        }
      },
    });

    if (!dryRun) {
      /**
       * What this run proved it had read.
       *
       *   * nothing read — the previous watermark stands, because this run learned nothing new;
       *   * read to the end — everything up to `uidNext - 1`, including UIDs the server has
       *     already expunged;
       *   * `--limit`ed — only as far as the highest UID it actually took.
       *
       * Never `MAX(uid)`: a restored message is appended at the top of its folder, and taking
       * that as the watermark would tell the next run that the six thousand messages underneath
       * are already mirrored.
       */
      const watermark =
        stats.fetched === 0
          ? state.highestUid
          : limit === undefined
            ? Number(outcome.uidNext) - 1
            : Math.max(state.highestUid, stats.maxUid);

      const now = new Date();
      await db.query(mirror.FOLDER_SYNCED, [
        outcome.uidValidity,
        outcome.uidNext,
        watermark,
        outcome.messageCount,
        now,
        now,
        folderId,
      ]);
      await db.query(mirror.FOLDER_UNREAD, [folderId]);
    }

    totals.fetched += stats.fetched;
    totals.inserted += stats.inserted;
    totals.updated += stats.updated;
    totals.attachments += stats.attachments;

    const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
    log(`  ✅ ${folder.path}: ${describeOutcome(outcome, stats, dryRun)} · ${seconds}s`);
    // `reset` says the server renumbered this folder, so the caller must not reconcile it: every
    // stored UID is gone by definition and the folder was just re-read from empty.
    return { ok: true, reset: outcome.reset };
  } catch (error) {
    // A NO or BAD from the server is about this folder — renamed, deleted, over quota — and reads
    // as such. Everything else goes through the same sentences the settings screen shows for a
    // broken connection.
    const refusal = serverRefusal(error);
    const failure: { kind: ImapFailureKind; error: string } = refusal
      ? { kind: 'protocol', error: `The server answered: ${refusal}.` }
      : describeImapFailure(error, endpoint);

    if (!dryRun) {
      await db.query(mirror.FOLDER_SYNC_ERROR, [
        mirror.shortError(failure.error),
        new Date(),
        folderId,
      ]);
    }

    log(`  ❌ ${folder.path}: ${failure.error}`);
    return {
      ok: false,
      error: failure.error,
      fatal: !refusal && isConnectionLevel(error, failure.kind),
    };
  }
}

/* ------------------------------------------------------------------------------------------
 * Reconciliation, and the trash hold
 * ------------------------------------------------------------------------------------------ */

/**
 * The UIDs a folder holds right now, or `null` when the server would not say.
 *
 * `null` and "the folder is empty" must never be confused: one means "stop, you know nothing",
 * the other means "everything stored here is gone". A rejected search, a closed connection and a
 * server that answers something unexpected all produce `null`, which every caller treats as
 * "leave the mirror alone".
 */
async function presentUids(client: ImapFlow, path: string): Promise<Set<number> | null> {
  try {
    const lock = await client.getMailboxLock(path);
    try {
      const uids = await client.search({ all: true }, { uid: true });
      return Array.isArray(uids) ? new Set(uids.map(Number)) : null;
    } finally {
      lock.release();
    }
  } catch {
    return null;
  }
}

/** Deletes mirror rows and the attachment rows that hang off them, in batches. */
async function dropMessages(db: SyncDb, ids: string[]): Promise<void> {
  for (let start = 0; start < ids.length; start += DROP_BATCH) {
    const batch = ids.slice(start, start + DROP_BATCH);
    await db.query(mirror.attachmentsForMessagesDeleteSql(batch.length), batch);
    await db.query(mirror.messagesDeleteSql(batch.length), batch);
  }
}

/**
 * Forgets the rows of one folder whose message the server no longer has.
 *
 * Returns how many were dropped, or `null` when the folder could not be compared at all. A
 * message deleted, moved or filed elsewhere in Outlook leaves a row here that the CRM would
 * otherwise show forever — IMAP has no notification for "this message left", only the current
 * list of UIDs, so this pass is the only thing that keeps the mirror honest.
 */
async function reconcileFolder(
  db: SyncDb,
  client: ImapFlow,
  folder: MailFolder,
  folderId: string
): Promise<number | null> {
  const stored = await readRows<{ id: string; uid: unknown }>(db, mirror.FOLDER_MESSAGE_UIDS, [
    folderId,
  ]);
  if (stored.length === 0) return 0;

  const present = await presentUids(client, folder.path);
  if (present === null) return null;

  const gone = stored.filter((row) => !present.has(Number(row.uid))).map((row) => row.id);
  if (gone.length === 0) return 0;

  await dropMessages(db, gone);
  return gone.length;
}

/**
 * Keeps the trash folder's promises: drops pointers past the hold, and pointers whose message is
 * no longer in the folder.
 *
 * The message itself is never touched. A held row is a *pointer* — the CRM moved the message to
 * Deleted Items and remembered where it came from — so dropping it costs the ability to restore
 * from here and nothing else. That happens for exactly two reasons, and both are reported:
 *
 *   * `expired` — deleted more than TRASH_HOLD_DAYS ago, so the offer to restore has lapsed.
 *   * `gone` — the message is not in Deleted Items any more. Outlook was told to empty the
 *     folder, a retention policy ran, or somebody restored it in Outlook itself. Whichever it
 *     was, the CRM cannot move back what is not there, and a row that says otherwise would put
 *     a dead message in the trash list.
 */
async function sweepTrashRows(
  db: SyncDb,
  client: ImapFlow,
  folder: MailFolder,
  folderId: string
): Promise<{ expired: number; gone: number; dropped: number; searched: boolean }> {
  const held = await readRows<{ id: string; uid: unknown; deleted_at: unknown }>(
    db,
    mirror.HELD_MESSAGES,
    [folderId]
  );
  if (held.length === 0) return { expired: 0, gone: 0, dropped: 0, searched: true };

  const now = new Date();
  const expired: string[] = [];
  const live: { id: string; uid: unknown; deleted_at: unknown }[] = [];
  for (const row of held) {
    // A row with no readable `deleted_at` cannot be judged, so it is kept: the pointer is cheaper
    // than the mistake of dropping a message somebody could still have restored.
    const deletedAt = row.deleted_at ? new Date(row.deleted_at as string) : null;
    if (deletedAt && isHoldExpired(deletedAt, now)) expired.push(row.id);
    else live.push(row);
  }

  const present = live.length > 0 ? await presentUids(client, folder.path) : new Set<number>();
  if (present === null) {
    // The hold still expires on time; only the "is it still there" half has to wait.
    if (expired.length > 0) await dropMessages(db, expired);
    return { expired: expired.length, gone: 0, dropped: expired.length, searched: false };
  }

  const gone = live.filter((row) => !present.has(Number(row.uid))).map((row) => row.id);
  const ids = [...expired, ...gone];
  if (ids.length > 0) await dropMessages(db, ids);

  return { expired: expired.length, gone: gone.length, dropped: ids.length, searched: true };
}

/* ------------------------------------------------------------------------------------------
 * Writing one batch
 * ------------------------------------------------------------------------------------------ */

/**
 * Writes one batch: the messages, then the attachments that hang off them.
 *
 * The order matters twice over. Messages come first because an attachment row carries a message
 * id, and the ids are read back after the upsert because `ON DUPLICATE KEY UPDATE` keeps an
 * existing one — a message mirrored last week is still identified by the id it was stored under,
 * not by the one generated for this batch.
 */
async function writeBatch(
  db: SyncDb,
  mailboxId: string,
  folderId: string,
  messages: MirroredMessage[]
): Promise<{ inserted: number; updated: number; attachments: number }> {
  const now = new Date();

  const existing = await readRows<{ uid: unknown; id: string }>(
    db,
    mirror.messageIdsByUidSql(messages.length),
    [folderId, ...messages.map((message) => message.uid)]
  );
  const storedIds = new Map(existing.map((row) => [Number(row.uid), row.id]));

  const rows = mirror.messageInsertRows({ mailboxId, folderId, messages, now });
  await db.query(mirror.messageUpsertSql(rows.length), mirror.messageUpsertParams(rows));

  // The customer these messages belong to, worked out from the addresses while they are the only
  // rows anybody is thinking about. Three statements over the same batch, in the order that makes
  // them a precedence (`lib/exchange/mail-mirror-sql`): a live contact's address, then the
  // account's own address, then an address that has been superseded. Each one skips rows an
  // earlier step has already linked, and none overwrites a link the application made, which is why
  // a customer's Emails tab fills itself as mail arrives instead of waiting for a backfill.
  const ids = rows.map((row) => storedIds.get(row.message.uid) ?? row.id);
  await db.query(mirror.linkMessagesSql(ids.length), [...ids, now, now]);
  await db.query(mirror.linkAccountMessagesSql(ids.length), [...ids, now, now]);
  await db.query(mirror.linkHistoryMessagesSql(ids.length), [...ids, now, now]);

  const attachments: ReturnType<typeof mirror.attachmentInsertRows> = [];
  for (const row of rows) {
    const message = row.message;
    if (message.attachments.length === 0) continue;
    attachments.push(
      ...mirror.attachmentInsertRows({
        messageId: storedIds.get(message.uid) ?? row.id,
        attachments: message.attachments,
        now,
      })
    );
  }

  if (attachments.length > 0) {
    await db.query(
      mirror.attachmentUpsertSql(attachments.length),
      mirror.attachmentUpsertParams(attachments)
    );
  }

  return {
    inserted: messages.length - storedIds.size,
    updated: storedIds.size,
    attachments: attachments.length,
  };
}

/** What a folder did, in one clause: nothing, or how much of what. */
function describeOutcome(
  outcome: FolderSyncOutcome,
  stats: { fetched: number; inserted: number; updated: number; attachments: number },
  dryRun: boolean
): string {
  const onServer = `${outcome.messageCount} on the server`;
  // Only a `--limit`ed run knows the real queue length; the rest read everything waiting.
  const left =
    outcome.waiting !== null && outcome.waiting > outcome.fetched
      ? `, ${outcome.waiting - outcome.fetched} still waiting`
      : '';

  if (outcome.fetched === 0) return `already up to date, ${onServer}`;

  if (dryRun) {
    const parts = [`would read ${outcome.fetched} message(s)`];
    if (stats.attachments > 0) parts.push(`${stats.attachments} attachment part(s)`);
    return `${parts.join(' and ')}${left}, ${onServer}`;
  }

  const parts = [`${stats.inserted} new`, `${stats.updated} refreshed`];
  if (stats.attachments > 0) parts.push(`${stats.attachments} attachment part(s)`);
  return `${parts.join(', ')}${left}, ${onServer}`;
}

/** `last_sync_*` on the mailbox row. Skipped in a dry run, which writes nothing at all. */
async function recordMailboxHealth(
  db: SyncDb,
  mailboxId: string,
  status: 'ok' | 'partial' | 'error',
  detail: string,
  dryRun: boolean
): Promise<void> {
  if (dryRun) return;

  const now = new Date();
  await db.query(mirror.MAILBOX_SYNCED, [
    now,
    status,
    detail ? mirror.shortError(detail) : null,
    now,
    mailboxId,
  ]);
}

/** A NO or BAD answer from the server, without its trailing punctuation. */
function serverRefusal(error: unknown): string | null {
  const candidate = error as { response?: unknown; responseText?: unknown } | null;
  const text = String(candidate?.response ?? candidate?.responseText ?? '').trim();
  return text ? text.replace(/[.?!\s]+$/, '') : null;
}

/**
 * Whether the failure was the socket's rather than the folder's.
 *
 * imapflow throws `NoConnection` for anything asked of a connection that has closed, and every
 * later folder would produce that same sentence, so a run stops instead of repeating itself.
 */
function isConnectionLevel(error: unknown, kind: ImapFailureKind): boolean {
  if (kind !== 'protocol') return true;
  const candidate = error as { code?: unknown; message?: unknown } | null;
  const code = typeof candidate?.code === 'string' ? candidate.code : '';
  if (code === 'NoConnection') return true;
  return /connection (not available|closed|lost)/i.test(String(candidate?.message ?? ''));
}


