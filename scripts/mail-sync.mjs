/**
 * Mirrors a mailbox into the CRM's own tables, so the mail screens can read MySQL instead of
 * holding an IMAP connection per page view — and so the messages that already arrived can be
 * searched, counted and linked to customers.
 *
 *   npm run mail:sync                                  # INBOX of every active IMAP mailbox
 *   npm run mail:sync -- --mailbox peter@recman.com
 *   npm run mail:sync -- --folder INBOX --folder Archive
 *   npm run mail:sync -- --all-folders                  # every folder that holds mail
 *   npm run mail:sync -- --limit 500                    # first slice of a big Inbox
 *   npm run mail:sync -- --full                         # re-read from UID 1, refreshing flags
 *   npm run mail:sync -- --with-trash                   # also copy Deleted Items
 *   npm run mail:sync -- --no-reconcile                 # do not forget messages the server lost
 *   npm run mail:sync -- --dry-run                      # read the server, write nothing
 *   npm run mail:sync -- --no-snippets                   # envelopes only, ~12 kB lighter per message
 *
 * WHERE THE WORK LIVES
 *
 * In `lib/exchange/mail-sync-runner.ts`. The **Sync now** button on /mail and the scheduled
 * `/api/mail/sync` route call the same `syncMailbox()`, so all three ways in share one set of
 * rules about watermarks, UIDVALIDITY and reconciliation. This file is only the front end: flag
 * parsing, the mailbox query, and the exit code.
 *
 * WHAT IT DOES
 *
 * Reads, per folder, the UID range the mirror does not have yet (see `syncFolder` in
 * lib/exchange/mail-sync.ts for why UIDs and not a timestamp), and upserts the envelopes in
 * batches of 200. The sync never changes a flag on the server: it reads with `BODY.PEEK`, records
 * the `\Seen` the server already holds, and stores no message body. Opening a message in the app
 * is what sets `\Seen`, in `lib/mail-read.ts`. A folder that fails leaves its watermark untouched,
 * so the next run retries it.
 *
 * WHICH FOLDERS
 *
 * Every run *lists* the folders mail is written in — INBOX, Sent Items, Drafts, Archive, Junk
 * and anything nested under them, plus the Deleted Items folder — so the rail shows the mailbox
 * as it is even on a run that copies nothing but INBOX. A folder is only *copied* when it is
 * chosen: INBOX by default, everything with `--all-folders`, or the ones named with `--folder`.
 *
 * Calendar, Contacts, Tasks, Notes, Journal, Outbox and the Sync Issues tree are not listed at
 * all (see lib/exchange/folder-kind.ts for how they are told apart, and why); they belong to
 * Outlook, and copying a calendar into a message list helps nobody. `--folder` still names any
 * of them by hand.
 *
 * Deleted Items is listed but not copied, because its five thousand messages were deleted in
 * Outlook and are not this CRM's to mirror. What the CRM *does* hold there is the messages
 * deleted from its own screens: deleting MOVEs the message into Deleted Items and the row
 * follows it, which is what makes Restore one more MOVE rather than a re-download. This run
 * keeps that promise honest — a pointer older than TRASH_HOLD_DAYS (lib/mail-retention.ts) is
 * dropped, and so is one whose message has left Deleted Items (emptied in Outlook, or already
 * restored by hand). `--with-trash` copies the folder's contents as well, which is 5 796
 * messages on this server and is almost never what anybody wants.
 *
 * RECONCILIATION
 *
 * IMAP cannot say "this message is gone"; it can only answer which UIDs a folder holds now. So
 * after the folders are read, each mirrored folder's UIDs are compared with the server's list
 * and rows the server no longer has are dropped — a message deleted or moved away in Outlook
 * would otherwise sit in the CRM's inbox forever. A folder whose UIDVALIDITY changed skips this
 * entirely: every stored UID is already meaningless there and `syncFolder` has just re-read it.
 * `--no-reconcile` turns the pass off for a mailbox somebody is repairing by hand.
 *
 * `--dry-run` still talks to the server and still reads `mail_folders`, but writes nothing at
 * all — it is the way to see how far behind a mailbox is before committing to it.
 *
 * Credentials come from `exchange_mailboxes`, decrypted with `EMAIL_SECRET_KEY`, which is why
 * this script talks to the same database the app does and never asks for a password.
 *
 * The `.ts` imports work because Node strips the types as it loads; the modules are
 * deliberately free of `server-only` and of `@/` aliases so a plain Node process can run them.
 */
import mysql from 'mysql2/promise';

import { loadEnv, newDbConfig } from './lib/load-env.mjs';

loadEnv();

const { decodeSecretKey, decryptSecretWith } = await import('../lib/crypto/secret-box-core.ts');
const { syncMailbox } = await import('../lib/exchange/mail-sync-runner.ts');
const mirror = await import('../lib/exchange/mail-mirror-sql.ts');

const argv = process.argv.slice(2);

/** `--name value`, or `undefined` when the flag is absent. */
function flag(name) {
  const index = argv.indexOf(`--${name}`);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  return value && !value.startsWith('--') ? value : '';
}

/** Every `--name value` occurrence, for flags that can be given more than once. */
function flagAll(name) {
  const values = [];
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] !== `--${name}`) continue;
    const value = argv[index + 1];
    if (value && !value.startsWith('--')) values.push(value);
  }
  return values;
}

function has(name) {
  return argv.includes(`--${name}`);
}

const USAGE = [
  'Usage: npm run mail:sync -- [options]',
  '',
  '  --mailbox <email|id>  which mailbox (default: every active IMAP mailbox)',
  '  --folder <path>       folder to mirror, repeatable (default: INBOX)',
  '  --all-folders         mirror every folder that holds mail',
  '  --limit <n>           stop after n messages per folder, oldest first',
  '  --full                re-read from UID 1 instead of above the watermark',
  '  --with-trash          copy Deleted Items too (it is normally listed only)',
  '  --no-reconcile        keep rows whose message the server no longer has',
  '  --no-snippets         skip the 12 kB per message that produces the preview',
  '  --dry-run             connect and read, write nothing to the database',
].join('\n');

const dryRun = has('dry-run');
const allFolders = has('all-folders');
const full = has('full');
const withTrash = has('with-trash');
const reconcile = !has('no-reconcile');
const snippets = !has('no-snippets');

const limitFlag = flag('limit');
const requestedFolders = flagAll('folder');
const mailboxSelector = flag('mailbox');

const limit = limitFlag === undefined ? undefined : Number(limitFlag);
if (limitFlag !== undefined && (limitFlag === '' || !Number.isInteger(limit) || limit <= 0)) {
  console.error(`--limit needs a positive whole number, not "${limitFlag}".\n\n${USAGE}`);
  process.exit(1);
}

if (allFolders && requestedFolders.length > 0) {
  console.error(`--all-folders already means every folder; drop the --folder arguments.\n\n${USAGE}`);
  process.exit(1);
}

const connection = await mysql.createConnection(newDbConfig());

let failed = false;

try {
  const [rows] = await connection.query(
    `SELECT id, name, email, username, password_cipher, protocol, imap_host, imap_port,
            imap_secure, verify_tls, sent_folder
       FROM exchange_mailboxes
      ${mailboxSelector ? 'WHERE id = ? OR email = ?' : ''}
      ORDER BY name`,
    mailboxSelector ? [mailboxSelector, mailboxSelector] : []
  );

  // Only IMAP mailboxes can be mirrored by reading a server: an EWS mailbox is a different
  // protocol and it is the settings screen, not this script, that decides to convert one.
  const targets = rows.filter((row) => row.protocol === 'imap' && row.imap_host);

  if (rows.length === 0) {
    const [stored] = await connection.query(
      'SELECT email, protocol FROM exchange_mailboxes ORDER BY name'
    );
    console.error(
      mailboxSelector
        ? `No mailbox matches "${mailboxSelector}". Stored: ${
            stored.map((row) => `${row.email} (${row.protocol})`).join(', ') || '(none)'
          }`
        : 'No mailbox is stored yet. Add one on /settings/mailboxes first.'
    );
    failed = true;
  }

  for (const row of rows) {
    if (targets.includes(row)) continue;
    console.log(
      `⏭️  ${row.email}: ${
        row.protocol === 'ews' ? 'this mailbox uses EWS' : 'no IMAP host is set'
      }, skipped.`
    );
  }

  if (targets.length > 0) {
    let key = null;
    try {
      key = decodeSecretKey(process.env.EMAIL_SECRET_KEY);
    } catch (error) {
      console.error(`🔐 ${error instanceof Error ? error.message : String(error)}`);
      console.error('   The stored passwords are encrypted, so nothing can be synced without it.');
      failed = true;
    }

    if (key) {
      console.log(
        `Mail sync${dryRun ? ' (dry run)' : ''}: ${targets.length} mailbox(es)` +
          `${full ? ', reading from UID 1' : ''}${limit ? `, at most ${limit} per folder` : ''}`
      );

      for (const row of targets) {
        const ok = await syncOne(connection, key, row);
        if (!ok) failed = true;
      }
    }
  }
} finally {
  await connection.end();
}

if (failed) process.exitCode = 1;

/* ------------------------------------------------------------------------------------------
 * One mailbox
 * ------------------------------------------------------------------------------------------ */

/**
 * Decrypts the stored password and hands the mailbox to the shared runner.
 *
 * The decryption happens here rather than in the runner because `EMAIL_SECRET_KEY` is the
 * script's business: the app already has the same value in its environment, and its own
 * `lib/crypto/secret-box.ts` does this same decryption behind a `server-only` import.
 */
async function syncOne(connection, key, row) {
  let password;
  try {
    password = decryptSecretWith(key, row.password_cipher);
  } catch {
    const message =
      'The stored password could not be decrypted with EMAIL_SECRET_KEY. Enter it again on /settings/mailboxes.';
    console.error(`❌ ${message}`);
    const now = new Date();
    await connection.query(mirror.MAILBOX_SYNCED, [
      now,
      'error',
      mirror.shortError(message),
      now,
      row.id,
    ]);
    return false;
  }

  const result = await syncMailbox({
    db: connection,
    mailbox: {
      id: row.id,
      name: row.name,
      email: row.email,
      settings: {
        host: row.imap_host,
        port: Number(row.imap_port),
        secure: Number(row.imap_secure) === 1,
        username: row.username,
        password,
        verifyTls: Number(row.verify_tls) === 1,
      },
    },
    folders: requestedFolders.length > 0 ? requestedFolders : undefined,
    all: allFolders,
    withTrash,
    reconcile,
    sweepTrash: true,
    full,
    limit,
    snippets,
    dryRun,
    onLog: (line) => console.log(line),
  });

  return result.ok;
}
