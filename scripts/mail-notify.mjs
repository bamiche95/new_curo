/**
 * Drains the mail-push outbox once, and says what it did.
 *
 *   npm run mail:notify                       every mailbox the listener watches
 *   npm run mail:notify -- --mailbox jay@recman.com
 *   npm run mail:notify -- --flush-only       send what is already queued, discover nothing
 *   npm run mail:notify -- --window 120       look two hours back instead of fifteen minutes
 *
 * WHY THIS EXISTS AS A COMMAND
 *
 * The listener queues and sends on every run that inserts something, and the fifteen-minute task
 * does the same after its walk, so this is not needed for the feature to work. It is the answer to
 * the two questions those cannot answer: *did the push path ever work at all* (run it after sending
 * yourself a mail, and read the counts) and *what is stuck in the outbox* (`--flush-only` retries
 * without touching the mirror, which is what to run when a push service was unreachable for an hour).
 *
 * The rules for who hears about what live in `lib/mail-notify-core.ts` — the same module the web app
 * and the listener import. Nothing is decided here.
 */
import mysql from 'mysql2/promise';

import { loadEnv, newDbConfig } from './lib/load-env.mjs';

loadEnv();

const { notifyNewMail, flushNotifications, vapidConfig, notifyWindowMinutes } = await import(
  '../lib/mail-notify-core.ts'
);

const argv = process.argv.slice(2);

/** `--name value`, or `undefined`. */
function flag(name) {
  const index = argv.findIndex((arg) => arg === `--${name}`);
  return index >= 0 ? argv[index + 1] : undefined;
}

const has = (name) => argv.includes(`--${name}`);

const config = vapidConfig();
if (!config) {
  console.error(
    '\n❌ Push is not configured: MAIL_VAPID_PUBLIC_KEY, MAIL_VAPID_PRIVATE_KEY and MAIL_PUSH_SUBJECT\n' +
      '   must be in .env (run `npm run mail:gen-vapid`), and MAIL_PUSH_ENABLED must not be 0.\n'
  );
  process.exit(1);
}

const windowMinutes = Number(flag('window') ?? notifyWindowMinutes());
const connection = await mysql.createConnection(newDbConfig());

try {
  if (has('flush-only')) {
    const result = await flushNotifications(connection);
    console.log(
      `\n📤 flushed: ${result.attempted} looked at, ${result.sent} sent, ${result.failed} failed, ` +
        `${result.deactivated} subscription(s) retired`
    );
  } else {
    const selector = flag('mailbox');
    const [mailboxes] = await connection.query(
      `SELECT id, email
         FROM exchange_mailboxes
        WHERE protocol = 'imap' AND is_active = 1 AND sync_enabled = 1
        ${selector ? 'AND (id = ? OR email = ?)' : ''}
        ORDER BY name`,
      selector ? [selector, selector] : []
    );

    if (mailboxes.length === 0) {
      console.log(`\nNo mailbox matches ${selector ? `"${selector}"` : 'the listener'} — nothing to announce.`);
    } else {
      const result = await notifyNewMail(connection, {
        mailboxIds: mailboxes.map((row) => row.id),
        windowMinutes,
      });

      console.log(`\n─── ${mailboxes.map((row) => row.email).join(', ')} ───`);
      console.log(`window: ${windowMinutes} minute(s) ago`);
      if (result.skipped) console.log(`nothing to do: ${result.skipped}`);
      console.log(
        `messages: ${result.messages}, queued: ${result.queued}, sent: ${result.sent}, failed: ${result.failed}`
      );
      if (result.queued === 0 && result.failed === 0) {
        console.log(
          '\nNothing new, or nobody has turned desktop alerts on. `npm run db:migrate-mail-push`\n' +
            'reports how many subscriptions exist.'
        );
      }
    }
  }
} catch (error) {
  console.error('\n❌ ' + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
} finally {
  await connection.end().catch(() => undefined);
}
