/**
 * Applies scripts/sql/014_mail_sync.sql to `curo_next_db`, idempotently.
 *
 *   npm run db:migrate-mail
 *
 * Two halves. The ALTERs give `exchange_mailboxes` the IMAP/SMTP endpoints, the Sent
 * folder a submitted message is filed to, and the ownership columns that decide who may
 * read the mailbox. The CREATEs add the mirror the mailbox UI reads from: folders and
 * their UID watermarks, message envelopes, and attachment parts.
 *
 * No mail is fetched by this script and no password is required — it only shapes the
 * database. The connection itself is proved by `npm run mail:check`, and the mailbox UI
 * arrives in the next phase.
 */
import { describeTable, migrateSqlFile } from './lib/run-sql-migration.mjs';

await migrateSqlFile({
  sqlFile: '014_mail_sync.sql',
  title: 'Mail sync',
  verify: async (conn, tables) => {
    for (const table of tables) await describeTable(conn, table);

    // The rows that predate this migration were written for EWS and keep that protocol;
    // anything the application saves from now on names its protocol explicitly.
    const [protocols] = await conn.query(
      'SELECT protocol, COUNT(*) AS n FROM exchange_mailboxes GROUP BY protocol ORDER BY protocol'
    );
    console.log('\n--- exchange_mailboxes by protocol ---');
    console.log(
      protocols.length === 0
        ? 'no mailboxes configured yet'
        : protocols.map((row) => `${row.protocol}: ${row.n}`).join(', ')
    );
  },
});
