/**
 * Watches every synced mailbox, so new mail reaches the CRM in seconds instead of at the next
 * poll.
 *
 *   npm run mail:listen                                   # every active IMAP mailbox
 *   npm run mail:listen -- --mailbox peter@recman.com      # one mailbox
 *   npm run mail:listen -- --verbose --debounce 1          # watch it work
 *   npm run mail:listen -- --once                          # one sweep of each mailbox, then exit
 *
 * WHY THIS EXISTS
 *
 * Everything else in the mail path *pulls*. The /mail page syncs on view (throttled by
 * MAIL_VIEW_SYNC_SECONDS) and the "Curo Mail Sync" scheduled task posts /api/mail/sync every
 * five minutes, so a message that arrives at 09:01 is on screen at 09:01 only if somebody opens
 * the page, and at 09:06 in every other case. IMAP has an answer: IDLE, where the server pushes
 * "this folder has 41 messages now" down a socket that is otherwise silent.
 *
 * So this is one long-lived process. Per mailbox it holds an IDLE connection to INBOX, and when
 * the count changes or a message is expunged it runs the *same* `syncMailbox()` the Sync now
 * button, the /api/mail/sync route and `npm run mail:sync` run. There is no second copy of the
 * sync rules here.
 *
 * TWO CONNECTIONS PER MAILBOX
 *
 * A session that is idling cannot also SELECT folders and FETCH envelopes, so each mailbox
 * costs two IMAP sessions: one that idles (long-lived) and the one `syncMailbox()` opens per run
 * (short-lived). That separation is also why a failing run cannot disturb the watch. Exchange
 * allows 16 concurrent sessions per mailbox by default.
 *
 * THE TWO TIMINGS THAT MATTER (the `createImapClient` overrides)
 *
 * - `maxIdleTime`: IDLE may not last forever. RFC 9051 lets a server close a session that has
 *   idled for about half an hour and Exchange does. The client then breaks and re-arms IDLE on
 *   the wire every four minutes, which doubles as the heartbeat that notices a dead peer.
 * - `socketTimeout`: the app's 120 s would fire during IDLE, and imapflow's answer to that is a
 *   recovery NOOP that *ends* IDLE — with `disableAutoIdle` set, nothing restarts it. Fifteen
 *   minutes keeps that timer outside the four-minute re-arm.
 *
 * WHICH FOLDERS
 *
 * IDLE reports only on the selected folder, so the watch is INBOX. A change copies INBOX and
 * Sent Items (a message sent from Outlook belongs in the customer's timeline too) with
 * reconciliation on, because an `expunge` is how "deleted in Outlook" arrives and without
 * reconciliation the row would sit in the CRM for ever. The periodic sweep (`--interval`,
 * five minutes) copies *every* folder — that is what keeps Drafts, Junk and Archive current,
 * and what makes the mirror converge even if a session is dropped without a word.
 *
 * THE WATERMARK, AND WHY THE SCHEDULED TASK STAYS
 *
 * This process and the web app can sync the same folder at the same moment, and neither can see
 * the other. What that costs: a run that read nothing writes back the `synced_uid` it read at
 * the start, so a slower run can move the watermark backwards and the next run re-reads a
 * handful of envelopes the unique key already holds. What it cannot cost is a message — the
 * watermark only advances to `uidNext - 1` from a run that read to the end, and reconciliation
 * compares the server's UID list with the stored one, so two runs agree. The scheduled task
 * therefore stays, slowed down, as the safety net for the one case this process cannot cover
 * for itself: a stopped listener.
 *
 * Credentials come from `exchange_mailboxes`, decrypted with `EMAIL_SECRET_KEY`, exactly as in
 * `scripts/mail-sync.mjs`. The `.ts` imports work because Node strips the types as it loads;
 * those modules are deliberately free of `server-only` and of `@/` aliases.
 */
import mysql from 'mysql2/promise';

import { loadEnv, newDbConfig } from './lib/load-env.mjs';

loadEnv();

const { decodeSecretKey, decryptSecretWith } = await import('../lib/crypto/secret-box-core.ts');
const { closeImapClient, createImapClient, describeImapFailure } = await import(
  '../lib/exchange/imap-client.ts'
);
const { syncMailbox } = await import('../lib/exchange/mail-sync-runner.ts');
const mirror = await import('../lib/exchange/mail-mirror-sql.ts');
// The same module the web app uses to decide who to push to. It reads no configuration at import
// time, so a deployment without VAPID keys simply does nothing when it is called.
const { notifyNewMail } = await import('../lib/mail-notify-core.ts');

/* ------------------------------------------------------------------------------------------
 * Command line
 * ---------------------------------------------------------------------------------------- */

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
  'Usage: npm run mail:listen -- [options]',
  '',
  '  --mailbox <email|id>   which mailbox, repeatable (default: every mailbox with sync on)',
  '  --interval <seconds>   full sweep of every folder, 0 turns it off (default: 300)',
  '  --debounce <seconds>   wait this long after an event before syncing (default: 3)',
  '  --max-runs <n>         sync runs in flight at once, across mailboxes (default: 2)',
  '  --stagger <seconds>    space the mailboxes out at start-up (default: 2)',
  '  --once                 sweep each mailbox once and exit, for a smoke test',
  '  --verbose              the runner\'s own narration, plus every reconnect',
].join('\n');

/** A whole number, or a refusal: a typo in a service's arguments should not run for a week. */
function countFlag(name, fallback, minimum) {
  const raw = flag(name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (raw === '' || !Number.isInteger(value) || value < minimum) {
    console.error(
      `--${name} needs a whole number of at least ${minimum}, not "${raw}".\n\n${USAGE}`
    );
    process.exit(1);
  }
  return value;
}

const once = has('once');
const verbose = has('verbose');
const selectors = flagAll('mailbox');

const intervalSeconds = countFlag('interval', 300, 0);
const debounceSeconds = countFlag('debounce', 3, 0);
const maxRuns = countFlag('max-runs', 2, 1);
const staggerSeconds = countFlag('stagger', 2, 0);

/** How long any single IMAP command may take, on the idling connection. */
const IDLE_SOCKET_TIMEOUT_MS = 15 * 60_000;

/** How often the client breaks and re-arms IDLE: the heartbeat, and the dead-peer detector. */
const IDLE_MAX_IDLE_MS = 4 * 60_000;

/** First reconnect delay after a failed session; doubles up to the cap. */
const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 300_000;

/**
 * How long to leave a mailbox alone after the server refused the sign-in.
 *
 * Longer than any other backoff on purpose: a wrong or rotated password retried every few
 * seconds is how an Exchange account gets locked out, and only a person can fix it.
 */
const AUTH_RETRY_MS = 15 * 60_000;

/** How long a polite LOGOUT may take before the socket is closed anyway. */
const STOP_TIMEOUT_MS = 5_000;

/* ------------------------------------------------------------------------------------------
 * Logging
 * ---------------------------------------------------------------------------------------- */

/** `2026-11-06 09:12:04` — local time, because this is read while looking at a clock. */
function stamp() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  return (
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
    `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
  );
}

function log(line) {
  console.log(`${stamp()} ${line}`);
}

function warn(line) {
  console.error(`${stamp()} ${line}`);
}

function logVerbose(line) {
  if (verbose) console.log(`${stamp()} ${line}`);
}

/* ------------------------------------------------------------------------------------------
 * Waiting, and the run budget
 * ---------------------------------------------------------------------------------------- */

/** Every pending `nap()` resolver, so stopping does not have to wait out a five-minute backoff. */
const wake = new Set();

/** Sleeps for `ms`, returning early when `wakeAll()` is called. */
function nap(ms) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      wake.delete(done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    wake.add(done);
  });
}

/** Wakes every sleeper at once: the shutdown path. */
function wakeAll() {
  for (const done of [...wake]) done();
}

/**
 * How many sync runs may be in flight at once, across all mailboxes.
 *
 * One IDLE connection per mailbox is the whole point of this process, but the *runs* those
 * connections trigger are what touch Exchange and MySQL. A network blip that reconnects ten
 * mailboxes would otherwise fire ten runs in the same second, which is what an account gets
 * throttled for.
 */
let activeRuns = 0;
const runQueue = [];

async function withRunSlot(work) {
  if (activeRuns >= maxRuns) await new Promise((resolve) => runQueue.push(resolve));
  activeRuns += 1;
  try {
    return await work();
  } finally {
    activeRuns -= 1;
    const next = runQueue.shift();
    if (next) next();
  }
}

/* ------------------------------------------------------------------------------------------
 * Mailboxes
 * ---------------------------------------------------------------------------------------- */

/** The key the stored passwords were encrypted with, or a refusal. */
function readKey() {
  try {
    return decodeSecretKey(process.env.EMAIL_SECRET_KEY);
  } catch (error) {
    warn(`🔐 ${error instanceof Error ? error.message : String(error)}`);
    warn('   The stored passwords are encrypted, so nothing can be synced without it.');
    process.exit(1);
  }
}

/**
 * The mailboxes to watch.
 *
 * Without `--mailbox` this is the app's own definition of "synced" — `sync_enabled` and
 * `is_active`, which the settings screen owns — so the listener follows the screen rather than
 * keeping a list of its own. Naming one explicitly overrides both flags, which is what makes
 * `--once --mailbox x@y` usable on a mailbox that is switched off.
 */
async function listMailboxes(connection) {
  const [rows] = await connection.query(
    `SELECT id, name, email, username, password_cipher, protocol, imap_host, imap_port,
            imap_secure, verify_tls, sync_enabled, is_active
       FROM exchange_mailboxes
      ${selectors.length > 0 ? 'WHERE id IN (?) OR email IN (?)' : ''}
      ORDER BY name`,
    selectors.length > 0 ? [selectors, selectors] : []
  );

  // Only IMAP mailboxes can be watched by reading a server: EWS is a different protocol, and it
  // is the settings screen, not this script, that decides to convert one.
  const imap = rows.filter((row) => row.protocol === 'imap' && row.imap_host);

  for (const row of rows) {
    if (imap.includes(row)) continue;
    log(
      `⏭️  ${row.email}: ${
        row.protocol === 'ews' ? 'this mailbox uses EWS' : 'no IMAP host is set'
      }, skipped.`
    );
  }

  if (selectors.length > 0) return imap;

  const enabled = imap.filter(
    (row) => Number(row.sync_enabled) === 1 && Number(row.is_active) === 1
  );
  for (const row of imap) {
    if (enabled.includes(row)) continue;
    log(`⏭️  ${row.email}: sync is switched off on /settings/mailboxes, skipped.`);
  }
  return enabled;
}

/* ------------------------------------------------------------------------------------------
 * One run
 * ---------------------------------------------------------------------------------------- */

/** The message of an unknown throwable: everything here ends up in a log line. */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/** The connection settings for a row, with the password the caller decrypted. */
function settingsOf(row, password) {
  return {
    host: row.imap_host,
    port: Number(row.imap_port),
    secure: Number(row.imap_secure) === 1,
    username: row.username,
    password,
    verifyTls: Number(row.verify_tls) === 1,
  };
}

/**
 * What a run copies.
 *
 * `event` is the fast path — INBOX plus Sent Items, reconciled, because the trigger was a count
 * that changed or a message that was expunged and either is a reason to compare UIDs. `sweep`
 * is the full walk, and the only thing that keeps the folders IDLE cannot watch current.
 */
function runOptions(kind) {
  return kind === 'sweep'
    ? { all: true, reconcile: true, sweepTrash: true }
    : { roles: ['sent'], reconcile: true, sweepTrash: true };
}

/**
 * Records a failure the shared runner never sees.
 *
 * `syncMailbox()` writes its own failures against `exchange_mailboxes`, but a password the key
 * will not open fails before any IMAP work starts, so it is written here — that row is what the
 * settings screen shows.
 */
async function recordFailure(row, message) {
  try {
    const connection = await mysql.createConnection(newDbConfig());
    try {
      const now = new Date();
      await connection.query(mirror.MAILBOX_SYNCED, [
        now,
        'error',
        mirror.shortError(message),
        now,
        row.id,
      ]);
    } finally {
      await connection.end();
    }
  } catch (error) {
    warn(`   (and it could not be written to exchange_mailboxes: ${messageOf(error)})`);
  }
}

/** The password for a run, or null once the failure has been said out loud and recorded. */
async function passwordOf(row) {
  try {
    return decryptSecretWith(key, row.password_cipher);
  } catch {
    const message =
      'The stored password could not be decrypted with EMAIL_SECRET_KEY. Enter it again on ' +
      '/settings/mailboxes.';
    warn(`❌ ${row.email}: ${message}`);
    await recordFailure(row, message);
    return null;
  }
}

/**
 * One sync of one mailbox, on connections of its own.
 *
 * The MySQL connection is opened and closed per run rather than held: `wait_timeout` then never
 * matters, a MySQL restart leaves no stale handle behind, and a run that touches a handful of
 * envelopes pays a millisecond for it. It is also the only way the failure of one run can be
 * certain not to affect the next.
 */
async function syncNow(row, kind) {
  const password = await passwordOf(row);
  if (!password) return null;

  const startedAt = Date.now();

  return withRunSlot(async () => {
    const connection = await mysql.createConnection(newDbConfig());
    try {
      const result = await syncMailbox({
        db: connection,
        mailbox: {
          id: row.id,
          name: row.name,
          email: row.email,
          settings: settingsOf(row, password),
        },
        ...runOptions(kind),
        // The runner's narration is per folder and per batch; without --verbose it would be a
        // novel in the service log for every message that arrives.
        onLog: verbose ? (line) => logVerbose(`     ${line.trim()}`) : undefined,
      });

      const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
      const counts =
        `fetched ${result.fetched}, inserted ${result.inserted}, updated ${result.updated}`;

      if (result.ok) {
        log(`✅ ${row.email}: ${kind === 'sweep' ? 'swept' : 'synced'} ${counts} in ${seconds}s`);
      } else {
        warn(`⚠️  ${row.email}: ${kind} left ${counts} in ${seconds}s`);
        for (const problem of result.problems) warn(`     ${problem}`);
      }
      for (const path of result.renumbered) {
        warn(`     ${path}: the server renumbered this folder, its stored UIDs were dropped`);
      }

      // Announce what this run brought in. Only when something was inserted — most sweeps insert
      // nothing, and reading the Inbox to discover that would be work for no reason.
      if (result.inserted > 0) await notifyOn(connection, row);

      return result;
    } finally {
      await connection.end().catch(() => undefined);
    }
  });
}

/**
 * Tells the browsers that asked to be told.
 *
 * Never allowed to fail a sync. A push service that is unreachable, a mailbox nobody has subscribed
 * to, and a migration that has not been run are all reasons to say so in the log and carry on
 * mirroring mail: the rows are already written by this point, and an announcement is the part that
 * can be retried — the next sweep retries it, because `notifyNewMail` drains the whole outbox and not
 * only what it just queued.
 */
async function notifyOn(connection, row) {
  try {
    const result = await notifyNewMail(connection, { mailboxIds: [row.id] });

    if (!result.enabled) {
      logVerbose('     push notifications are off (no MAIL_VAPID_PUBLIC_KEY / MAIL_VAPID_PRIVATE_KEY)');
      return;
    }
    if (result.queued === 0 && result.sent === 0) return;

    const counts = `queued ${result.queued}, sent ${result.sent}`;
    if (result.failed > 0) warn(`🔔 ${row.email}: ${counts}, failed ${result.failed}`);
    else log(`🔔 ${row.email}: ${counts}`);
  } catch (error) {
    warn(`🔔 ${row.email}: could not announce new mail (${messageOf(error)})`);
  }
}

/* ------------------------------------------------------------------------------------------
 * The watch
 * ---------------------------------------------------------------------------------------- */

/** What the server advertised, when it got far enough to say. */
function capabilitiesOf(client) {
  try {
    return [...client.capabilities.keys()];
  } catch {
    return undefined;
  }
}

/** Resolves with `promise`, or after `ms` regardless — for a logout that will not finish. */
function withTimeout(promise, ms) {
  return Promise.race([promise.catch(() => undefined), nap(ms)]);
}

/**
 * One mailbox's watch: an IDLE session that reconnects for ever, and the runs it triggers.
 *
 * The reconnect loop is the outer `while` and the IDLE session is the inner one, so everything
 * that has to survive a dropped socket — what is due, and how long to wait before trying again —
 * is declared outside both.
 */
function startWatch(row, index) {
  let stopped = false;
  let client = null;
  let debounceTimer = null;
  let running = false;
  let inboxDue = false;
  let sweepDue = false;
  let retry = RETRY_MIN_MS;

  /** Asks for a run. The first request starts the timer; later ones simply join it. */
  function request(kind) {
    // A pending sweep already copies INBOX, so an event during one adds nothing.
    if (kind === 'sweep') sweepDue = true;
    else if (!sweepDue) inboxDue = true;
    if (stopped || running || debounceTimer) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void pump();
    }, debounceSeconds * 1000);
  }

  /** Runs whatever is due, then anything that was asked for while a run was in flight. */
  async function pump() {
    while (!stopped && (inboxDue || sweepDue)) {
      const kind = sweepDue ? 'sweep' : 'event';
      inboxDue = false;
      sweepDue = false;
      running = true;
      try {
        await syncNow(row, kind);
      } catch (error) {
        // A database that is down, or a key that does not fit: said once and then waited out,
        // rather than retried in a tight loop.
        warn(`❌ ${row.email}: ${messageOf(error)}`);
        await nap(RETRY_MIN_MS);
      } finally {
        running = false;
      }
    }
  }


  /** The IDLE session, reconnected until `stop()` is called. */
  async function watch() {
    // Spread the mailboxes out. Ten sign-ins in the same second is a pattern, not a schedule.
    if (index > 0) await nap(index * staggerSeconds * 1000);

    // One full sweep per start-up, so restarting the service catches up on the folders IDLE
    // does not watch instead of leaving them until the next interval.
    request('sweep');

    while (!stopped) {
      const password = await passwordOf(row);
      if (!password) {
        await nap(AUTH_RETRY_MS);
        continue;
      }

      const connection = createImapClient(settingsOf(row, password), {
        socketTimeout: IDLE_SOCKET_TIMEOUT_MS,
        maxIdleTime: IDLE_MAX_IDLE_MS,
      });
      client = connection;

      // `error` must have a listener: an unhandled one is thrown, which in this process would
      // take every other mailbox down with it. The failures worth reporting arrive through the
      // rejected promise below, and through `close` ending IDLE.
      connection.on('error', (error) => logVerbose(`… ${row.email}: ${messageOf(error)}`));
      connection.on('close', () => logVerbose(`… ${row.email}: the socket closed`));

      let delay = retry;

      try {
        await connection.connect();
        const opened = await connection.mailboxOpen('INBOX');

        connection.on('exists', (event) => {
          log(`📬 ${row.email}: INBOX ${event.prevCount} → ${event.count}`);
          request('event');
        });
        connection.on('expunge', (event) => {
          log(
            `🗑️  ${row.email}: ${event.path} lost a message${
              event.seq === undefined ? '' : ` (#${event.seq})`
            }, reconciling`
          );
          request('event');
        });

        log(`🔌 ${row.email}: watching INBOX (${opened.exists} message(s))`);
        retry = RETRY_MIN_MS;

        // Mail that arrived while the socket was down produced no event on it, so every new
        // session compares UIDs once.
        request('event');

        while (!stopped && !connection.isClosed) {
          const armedAt = Date.now();
          await connection.idle({ whenFree: true });
          if (stopped || connection.isClosed) break;

          // A resolve here is not a failure: `maxIdleTime` breaks and re-arms IDLE by itself, so
          // this fires only when the server ended the session or something else broke the idle
          // command. Arming it again is the right answer either way.
          const heldFor = Date.now() - armedAt;
          logVerbose(`… ${row.email}: IDLE ended after ${Math.round(heldFor / 1000)}s, re-arming`);
          // A server that answers IDLE by ending it immediately would otherwise spin here.
          if (heldFor < 1000) await nap(1000);
        }

        if (!stopped) log(`🔁 ${row.email}: the session ended, reconnecting`);
      } catch (error) {
        const failure = describeImapFailure(error, {
          host: row.imap_host,
          port: Number(row.imap_port),
          secure: Number(row.imap_secure) === 1,
          capabilities: capabilitiesOf(connection),
        });
        warn(`❌ ${row.email}: ${failure.error}`);

        // A refused sign-in is a person's job. Retrying it every few seconds is how an Exchange
        // account gets locked out; everything else gets the doubling backoff below.
        delay = failure.kind === 'auth' ? AUTH_RETRY_MS : retry;
      } finally {
        client = null;
        await withTimeout(closeImapClient(connection), STOP_TIMEOUT_MS);
      }

      if (stopped) break;

      // Jittered, so mailboxes that failed together do not come back together.
      await nap(delay + Math.round(Math.random() * delay * 0.25));
      if (delay !== AUTH_RETRY_MS) retry = Math.min(retry * 2, RETRY_MAX_MS);
    }

    log(`👋 ${row.email}: stopped watching`);
  }


  /** Ends the session so `idle()` resolves, and stops every timer. Safe to call twice. */
  async function stop() {
    if (stopped) return;
    stopped = true;
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    const connection = client;
    if (connection) await withTimeout(closeImapClient(connection), STOP_TIMEOUT_MS);
  }

  // A watch that throws is a bug, not a mailbox problem: say so and let the other ones carry on.
  const done = watch().catch((error) => {
    warn(`💥 ${row.email}: the watch gave up: ${messageOf(error)}`);
  });

  return { row, request, stop, done };
}

/* ------------------------------------------------------------------------------------------
 * Entry point
 * ---------------------------------------------------------------------------------------- */

const key = readKey();

/** The rows to watch, or an explanation and exit code 1. */
async function readMailboxes() {
  const connection = await mysql.createConnection(newDbConfig());
  try {
    const rows = await listMailboxes(connection);
    if (rows.length === 0) {
      const [stored] = await connection.query(
        'SELECT email, protocol FROM exchange_mailboxes ORDER BY name'
      );
      warn(
        selectors.length > 0
          ? `No mailbox matches ${selectors.join(', ')}. Stored: ${
              stored.map((row) => `${row.email} (${row.protocol})`).join(', ') || '(none)'
            }`
          : 'No mailbox is set up for syncing yet. Add one on /settings/mailboxes.'
      );
    }
    return rows;
  } finally {
    await connection.end();
  }
}

async function main() {
  const rows = await readMailboxes();
  if (rows.length === 0) {
    process.exitCode = 1;
    return;
  }

  if (once) {
    log(`Mail listen (once): sweeping ${rows.length} mailbox(es).`);
    let failed = 0;
    for (const row of rows) {
      try {
        const result = await syncNow(row, 'sweep');
        if (!result || !result.ok) failed += 1;
      } catch (error) {
        warn(`❌ ${row.email}: ${messageOf(error)}`);
        failed += 1;
      }
    }
    if (failed > 0) process.exitCode = 1;
    return;
  }

  log(
    `📡 Watching ${rows.length} mailbox(es): ` +
      `sweep every ${intervalSeconds > 0 ? `${intervalSeconds}s` : 'never'}, ` +
      `debounce ${debounceSeconds}s, at most ${maxRuns} run(s) at once.`
  );

  const watches = rows.map((row, index) => startWatch(row, index));

  // One timer for every mailbox rather than one each, so a single clearInterval stops them all.
  const sweepTimer =
    intervalSeconds > 0
      ? setInterval(() => {
          for (const watch of watches) watch.request('sweep');
        }, intervalSeconds * 1000)
      : null;

  let closing = false;
  const shutdown = async (signal) => {
    if (closing) return;
    closing = true;
    log(`⏹️  ${signal}: closing ${watches.length} watch(es).`);
    if (sweepTimer) clearInterval(sweepTimer);
    // Cut every backoff short, so a mailbox waiting out five minutes does not delay the stop.
    wakeAll();
    await Promise.race([
      Promise.all(watches.map((watch) => watch.stop())),
      nap(STOP_TIMEOUT_MS * 2),
    ]);
    log('👋 Stopped.');
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await Promise.all(watches.map((watch) => watch.done));

  // Only reached when every watch has ended by itself, which means something is badly wrong:
  // exiting non-zero is what asks the service manager to start this process again.
  warn('💥 Every watch has ended. Exiting so the service manager can restart the listener.');
  process.exit(1);
}

await main();

