/**
 * Re-decides the mail that was filed by an address that was never the customer's.
 *
 *   npm run mail:repoint -- --customer 013335 --customer 014821            # report, change nothing
 *   npm run mail:repoint -- --customer 013335 --customer 014821 --apply    # do it
 *
 * WHY IT EXISTS
 *
 * The address rule matches on any address a message carries, and our own mailbox address is the one
 * address every message in a mailbox is guaranteed to carry. So a staff address typed in as a
 * contact — or an alias of ours typed in as an account's address — wins every message in both
 * directions, and that customer's record quietly becomes a copy of the mailbox. The rule itself is
 * fixed in `lib/exchange/mail-mirror-sql` (`notOurAddress`); this script repairs what the old rule
 * already filed.
 *
 * WHAT IT DOES, AND WHAT IT DOES NOT
 *
 * It takes the messages that were linked *by the rule* — `linked_by IS NULL` — on the customers
 * named, releases them, and runs the same three steps the sync runs over exactly those messages, so
 * each one is filed again from its own addresses. A message somebody linked by hand, or one composed
 * in the CRM, is never touched: `linked_by` records that a person chose it, and that answer is
 * better than one guessed from an address.
 *
 * A message with nothing of the customer's on it stays unlinked, which is the honest answer — it was
 * never about that customer. That is why the report prints how many of each, and where the rest
 * went, before anything is committed.
 *
 * NOTHING HERE TALKS TO EXCHANGE
 *
 * The statements come from `lib/exchange/mail-mirror-sql`, which needs no server: it is a module of
 * SQL strings, its only runtime import is `node:crypto`, and it is loaded here by path. Nothing in
 * this script opens IMAP or EWS, moves a message or writes a flag on a server — the only table
 * written is `mail_messages`, and the only columns are the CRM's own `customer_id`, `contact_id`,
 * `linked_at` and `updated_at`. The mail on the server is not read and cannot be affected.
 *
 * Every run — report or apply — happens in one transaction. Without `--apply` it is rolled back, so
 * the report is the exact result of the run rather than a second query that might disagree.
 */
import mysql from 'mysql2/promise';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { loadEnv, newDbConfig } from './lib/load-env.mjs';

loadEnv();

const mirror = await import('../lib/exchange/mail-mirror-sql.ts');

/** A filename-safe timestamp, so a second run cannot overwrite the first one's undo file. */
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

const argv = process.argv.slice(2);

/** Every value given for a repeatable `--name value` flag. */
function flagAll(name) {
  const values = [];
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] !== `--${name}`) continue;
    const value = argv[index + 1];
    if (value && !value.startsWith('--')) values.push(value);
  }
  return values;
}

const USAGE = [
  'Usage: npm run mail:repoint -- --customer <id|account_no> [--customer ...] [--apply]',
  '',
  '  --customer <id|account_no>  the customer whose auto-linked mail is re-decided (repeatable)',
  '  --apply                     write the changes; without it everything is rolled back',
].join('\n');

const selectors = flagAll('customer');
const apply = argv.includes('--apply');

if (selectors.length === 0) {
  console.error(`--customer is required.\n\n${USAGE}`);
  process.exit(1);
}

/* The batch statements take an id list, so a chunk of ids is one run of one step. */
const CHUNK = 500;

const placeholders = (count) => Array.from({ length: count }, () => '?').join(', ');

const connection = await mysql.createConnection(newDbConfig());

try {
  const customers = [];
  for (const selector of selectors) {
    const [rows] = await connection.query(
      `SELECT id, account_no, name FROM customers WHERE id = ? OR account_no = ?`,
      [selector, selector]
    );
    if (rows.length === 0) {
      console.error(`No customer matches "${selector}".`);
      process.exitCode = 1;
    } else if (rows.length > 1) {
      console.error(`"${selector}" matches ${rows.length} customers; use the id.`);
      process.exitCode = 1;
    } else {
      customers.push(rows[0]);
    }
  }

  if (process.exitCode !== 1) {
    const now = new Date();
    const ids = customers.map((customer) => customer.id);

    await connection.beginTransaction();
    let failure = null;
    let report = null;
    let undoFile = null;

    try {
      // The candidates, kept for the comparison at the end. `linked_by IS NULL` is what makes this
      // a repair rather than an override: a hand link is a person's answer and stays as it is.
      await connection.query(
        `CREATE TEMPORARY TABLE repoint_before AS
           SELECT id, customer_id FROM mail_messages
            WHERE customer_id IN (${placeholders(ids.length)})
              AND linked_by IS NULL`,
        ids
      );
      const [[before]] = await connection.query('SELECT COUNT(*) AS total FROM repoint_before');

      const [candidateRows] = await connection.query('SELECT id FROM repoint_before ORDER BY id');
      const candidateIds = candidateRows.map((row) => row.id);

      // Before anything is released, keep what the links were. The repair is derived from each
      // message's own addresses, so this file is the only record of what the old rule decided — the
      // one thing a rollback cannot reconstruct.
      if (apply && candidateIds.length > 0) {
        const [snapshot] = await connection.query(
          `SELECT b.id, b.customer_id, m.contact_id, m.linked_at
             FROM repoint_before b JOIN mail_messages m ON m.id = b.id`
        );
        undoFile = join(process.cwd(), `repoint-undo-${stamp()}.json`);
        writeFileSync(undoFile, JSON.stringify(snapshot, null, 1), 'utf8');
      }

      if (candidateIds.length > 0) {
        await connection.query(
          `UPDATE mail_messages m
             JOIN repoint_before b ON b.id = m.id
              SET m.customer_id = NULL,
                  m.contact_id  = NULL,
                  m.linked_at   = NULL,
                  m.updated_at  = ?
            WHERE m.linked_by IS NULL`,
          [now]
        );

        // Step 1 over every candidate before step 2 touches any of them: chunking must not reorder
        // the precedence, or a live contact address could lose to an account address in a later
        // chunk. Each step skips rows an earlier one linked.
        for (const sql of [
          mirror.linkMessagesSql,
          mirror.linkAccountMessagesSql,
          mirror.linkHistoryMessagesSql,
        ]) {
          for (let start = 0; start < candidateIds.length; start += CHUNK) {
            const chunk = candidateIds.slice(start, start + CHUNK);
            await connection.query(sql(chunk.length), [...chunk, now, now]);
          }
        }
      }

      const [[after]] = await connection.query(
        `SELECT
           SUM(m.customer_id IS NULL) AS unlinked,
           SUM(m.customer_id = b.customer_id) AS unchanged,
           SUM(m.customer_id IS NOT NULL AND m.customer_id <> b.customer_id) AS moved
         FROM repoint_before b JOIN mail_messages m ON m.id = b.id`
      );

      const [destinations] = await connection.query(
        `SELECT c.account_no, c.name, COUNT(*) AS total
           FROM repoint_before b
           JOIN mail_messages m ON m.id = b.id
           JOIN customers c ON c.id = m.customer_id
          GROUP BY c.id
          ORDER BY total DESC, c.account_no
          LIMIT 10`
      );

      // The addresses on these records that the rule now refuses. This is the diagnosis, not the
      // repair: the links are fixed above, but the record still says a staff address is the
      // customer's, and that is worth seeing.
      const [ownRows] = await connection.query(
        `SELECT 'account' AS kind, c.account_no AS reference, c.email AS email
           FROM customers c WHERE c.id IN (${placeholders(ids.length)})
          UNION ALL
          SELECT 'contact', c.account_no, ct.email
           FROM contacts ct JOIN customers c ON c.id = ct.customer_id
          WHERE ct.customer_id IN (${placeholders(ids.length)})`,
        [...ids, ...ids]
      );
      const refused = [];
      for (const row of ownRows) {
        if (!row.email || !row.email.trim()) continue;
        const [[verdict]] = await connection.query(
          `SELECT NOT (${mirror.notOurAddress('?')}) AS ours`,
          [row.email, row.email]
        );
        if (verdict.ours) refused.push(row);
      }

      report = {
        total: Number(before.total),
        unlinked: Number(after.unlinked ?? 0),
        unchanged: Number(after.unchanged ?? 0),
        moved: Number(after.moved ?? 0),
        destinations,
        refused,
      };
    } catch (error) {
      failure = error;
    } finally {
      await (apply && !failure ? connection.commit() : connection.rollback());
    }

    if (failure) {
      console.error(
        failure.code === 'ER_NO_SUCH_TABLE'
          ? '`customer_email_addresses` is missing — run `npm run db:migrate-mail-addresses` first.'
          : (failure.message ?? String(failure))
      );
      process.exitCode = 1;
    } else {
      for (const customer of customers) {
        console.log(`${customer.account_no} ${customer.name}`);
      }
      console.log(
        `\n${report.total} message(s) here were linked by the address rule rather than by a person.`
      );
      console.log(
        `  ${report.moved} move to another customer, ${report.unchanged} stay where they are, ` +
          `${report.unlinked} have nothing of that customer's on them.`
      );

      if (report.destinations.length > 0) {
        console.log('\nWhere they end up:');
        for (const row of report.destinations) {
          console.log(`  ${String(row.total).padStart(5)}  ${row.account_no} ${row.name}`);
        }
      }

      if (report.refused.length > 0) {
        console.log('\nThese addresses on the records are ours, so the rule ignores them now:');
        for (const row of report.refused) {
          console.log(`  ${row.reference} ${row.kind.padEnd(7)}  ${row.email}`);
        }
        console.log("  Correct or remove them if they are not the customer's real address.");
      }

      console.log(
        apply
          ? '\nApplied.'
          : '\nRolled back — nothing was written. Run again with --apply to commit.'
      );
      if (undoFile) console.log(`What the links were before this run: ${undoFile}`);
    }
  }
} finally {
  await connection.end();
}
