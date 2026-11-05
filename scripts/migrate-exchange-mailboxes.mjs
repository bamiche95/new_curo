/**
 * Applies scripts/sql/011_exchange_mailboxes.sql to `curo_next_db`, idempotently.
 *
 *   npm run db:migrate-exchange
 *
 * The Exchange 2016 foundation: the mailbox table the health check reads. No
 * sending, no synchronisation and no reply ingestion yet.
 */
import { describeTable, migrateSqlFile } from './lib/run-sql-migration.mjs';

await migrateSqlFile({
  sqlFile: '011_exchange_mailboxes.sql',
  title: 'Exchange mailboxes',
  verify: async (conn, tables) => {
    for (const table of tables) await describeTable(conn, table);
  },
});
