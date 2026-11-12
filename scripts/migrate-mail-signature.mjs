/**
 * Applies scripts/sql/018_mail_signature.sql to `curo_next_db`, idempotently.
 *
 *   npm run db:migrate-mail-signature
 *
 * One column on a table that already exists: no mail is fetched, no password is needed, and
 * running this before the first sync is fine.
 *
 * The summary is worth reading once on a deployment: which mailboxes already carry a signature,
 * and how large the largest one is. A signature is invisible until somebody composes a message,
 * so a mailbox with none is the state everybody expects and nobody notices -- saying it out loud
 * is the difference between "it is not working" and "it has not been written yet".
 */
import { describeTable, migrateSqlFile } from './lib/run-sql-migration.mjs';

await migrateSqlFile({
  sqlFile: '018_mail_signature.sql',
  title: 'Mailbox signatures',
  verify: async (conn, tables) => {
    for (const table of tables) await describeTable(conn, table);

    const [mailboxes] = await conn.query(
      `SELECT COUNT(*) AS total,
              SUM(signature_html IS NOT NULL) AS signed,
              MAX(LENGTH(signature_html)) AS largest
         FROM exchange_mailboxes`
    );

    const row = mailboxes[0];
    console.log('\n--- signatures ---');
    console.log(
      Number(row.signed | 0) === 0
        ? 'none yet — every compose window starts empty until one is written on Settings → Mailboxes'
        : `${row.signed | 0} of ${row.total} mailbox(es) have one, largest ${Math.round(
            Number(row.largest) / 1024
          )} KB`
    );
  },
});
