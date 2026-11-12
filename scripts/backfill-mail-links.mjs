/**
 * Links the mail already in the mirror to the customers and contacts it belongs to.
 *
 *   npm run mail:backfill-links                    # every mailbox the mirror holds
 *   npm run mail:backfill-links -- --mailbox peter@recman.com
 *   npm run mail:backfill-links -- --dry-run       # count what would be linked, change nothing
 *
 * WHY IT EXISTS
 *
 * `mail_messages.customer_id` is what the customer's Emails tab and a contact's card read. The
 * sync writes it as it mirrors each envelope, but the messages copied before that rule existed —
 * and any message whose contact was added afterwards — carry nothing. Re-reading them from IMAP to
 * find out would be absurd: the addresses are already in the table, so one statement answers for
 * all of them (`linkPendingSql` in `lib/exchange/mail-mirror-sql.ts`, which is the same rule the
 * sync applies per batch).
 *
 * Only rows with no customer are touched, so this is safe to run again at any time: a message a
 * person linked by hand, or one sent from a quote, keeps the link it has.
 *
 * The `.ts` import works because Node strips the types as it loads; that module is deliberately
 * free of `server-only` and of `@/` aliases so a plain Node process can run it.
 */
import mysql from 'mysql2/promise';

import { loadEnv, newDbConfig } from './lib/load-env.mjs';

loadEnv();

const mirror = await import('../lib/exchange/mail-mirror-sql.ts');

const argv = process.argv.slice(2);

/** `--name value`, or `undefined` when the flag is absent. */
function flag(name) {
  const index = argv.indexOf(`--${name}`);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  return value && !value.startsWith('--') ? value : '';
}

const USAGE = [
  'Usage: npm run mail:backfill-links -- [options]',
  '',
  '  --mailbox <email|id>  only this mailbox (default: every mailbox in the mirror)',
  '  --dry-run             report what would be linked, then roll it back',
].join('\n');

const dryRun = argv.includes('--dry-run');
const mailboxSelector = flag('mailbox');

if (mailboxSelector !== undefined && mailboxSelector.trim() === '') {
  console.error(`--mailbox needs an address or an id.\n\n${USAGE}`);
  process.exit(1);
}

const connection = await mysql.createConnection(newDbConfig());

let mailboxId = null;

try {
  if (mailboxSelector !== undefined) {
    const [rows] = await connection.query(
      `SELECT id, name, email FROM exchange_mailboxes WHERE id = ? OR LOWER(email) = LOWER(?) LIMIT 1`,
      [mailboxSelector, mailboxSelector]
    );
    if (rows.length === 0) {
      console.error(`No mailbox matches "${mailboxSelector}".`);
      process.exitCode = 1;
    } else {
      mailboxId = rows[0].id;
      console.log(`Mailbox: ${rows[0].name} <${rows[0].email}>`);
    }
  }

  if (process.exitCode !== 1) {
    const now = new Date();
    const sql = mirror.linkPendingSql(mailboxId !== null);
    const binds = mailboxId !== null ? [now, now, mailboxId] : [now, now];

    // A dry run is the real statement inside a transaction that is rolled back: it counts exactly
    // what the real run would change, rather than a JOIN written a second time that could disagree.
    await connection.beginTransaction();
    let linked = 0;
    try {
      const [result] = await connection.query(sql, binds);
      linked = Number(result.affectedRows ?? 0);
    } finally {
      await (dryRun ? connection.rollback() : connection.commit());
    }

    const [left] = await connection.query(
      `SELECT COUNT(*) AS total FROM mail_messages WHERE customer_id IS NULL${
        mailboxId !== null ? ' AND mailbox_id = ?' : ''
      }`,
      mailboxId !== null ? [mailboxId] : []
    );
    const unlinked = Number(left[0]?.total ?? 0);

    if (dryRun) {
      console.log(`Would link ${linked} message(s); ${unlinked} still unlinked. Rolled back.`);
    } else {
      console.log(`Linked ${linked} message(s); ${unlinked} still unlinked.`);
      if (unlinked > 0) {
        console.log(
          'A message stays unlinked while no contact of any customer uses one of its addresses.'
        );
      }
    }
  }
} finally {
  await connection.end();
}
