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
 * find out would be absurd: the addresses are already in the table, so three statements answer
 * for all of them (`linkPendingSql`, `linkPendingAccountSql`, `linkPendingHistorySql` in
 * `lib/exchange/mail-mirror-sql.ts`, the same three steps the sync applies per batch).
 *
 * The order of the three is the rule's precedence and it is what makes them one rule: a live
 * contact's address wins, then the account's own address, then an address the record has since
 * replaced (`customer_email_addresses`, filled by `npm run db:migrate-mail-addresses` and kept by
 * every address edit). Each step skips rows an earlier one linked.
 *
 * Only rows with no customer are touched, so this is safe to run again at any time: a message a
 * person linked by hand, or one sent from a quote, keeps the link it has.
 *
 * Run it after `npm run db:migrate-mail-addresses`: the third step reads the history table, and
 * without it there is nothing to read.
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
    const scoped = mailboxId !== null;

    // The three steps of one rule, in order. The mailbox narrowing is inside each statement's
    // derived table, so it comes before the timestamps in the binds either way.
    const steps = [
      mirror.linkPendingSql(scoped),
      mirror.linkPendingAccountSql(scoped),
      mirror.linkPendingHistorySql(scoped),
    ];
    const binds = scoped ? [mailboxId, now, now] : [now, now];

    // A dry run is the real statements inside a transaction that is rolled back: it counts exactly
    // what the real run would change, rather than a JOIN written a second time that could disagree.
    // All three share the transaction, so a dry run proves the precedence too — the second and
    // third only see what the first left behind.
    const linked = [0, 0, 0];
    let failure = null;

    await connection.beginTransaction();
    try {
      for (const [index, sql] of steps.entries()) {
        const [result] = await connection.query(sql, binds);
        linked[index] = Number(result.affectedRows ?? 0);
      }
    } catch (error) {
      failure = error;
    } finally {
      await (dryRun || failure ? connection.rollback() : connection.commit());
    }

    if (failure) {
      console.error(
        failure.code === 'ER_NO_SUCH_TABLE'
          ? '`customer_email_addresses` is missing — run `npm run db:migrate-mail-addresses` first.'
          : (failure.message ?? String(failure))
      );
      process.exitCode = 1;
    } else {
      const total = linked[0] + linked[1] + linked[2];
      const from = [
        `${linked[0]} from a live contact`,
        `${linked[1]} from an account address`,
        `${linked[2]} from a replaced address`,
      ].join(', ');

      const [left] = await connection.query(
        `SELECT COUNT(*) AS total FROM mail_messages WHERE customer_id IS NULL${
          scoped ? ' AND mailbox_id = ?' : ''
        }`,
        scoped ? [mailboxId] : []
      );
      const unlinked = Number(left[0]?.total ?? 0);

      if (dryRun) {
        console.log(`Would link ${total} message(s): ${from}.`);
        console.log(`${unlinked} are unlinked now. Rolled back.`);
      } else {
        console.log(`Linked ${total} message(s): ${from}.`);
        console.log(`${unlinked} still unlinked.`);
        if (unlinked > 0) {
          console.log(
            'A message stays unlinked while no contact address, account address or former address matches it.'
          );
        }
      }
    }
  }
} finally {
  await connection.end();
}
