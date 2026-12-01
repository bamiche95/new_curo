/**
 * Applies scripts/sql/025_calendar_event_shares.sql to `curo_next_db`, idempotently.
 *
 *   npm run db:migrate-calendar-shares
 *
 * Creates the one table the private calendar needs: `calendar_event_shares`, the list of
 * people an event's author has shared it with. Without it an event is visible to its author
 * and to administrators only — so this has to be run **before** the code that reads it is
 * deployed. Safe to run repeatedly (see scripts/lib/run-sql-migration.mjs for the contract).
 */
import { describeTable, migrateSqlFile } from './lib/run-sql-migration.mjs';

await migrateSqlFile({
  sqlFile: '025_calendar_event_shares.sql',
  title: 'Calendar shares',
  verify: async (conn) => {
    await describeTable(conn, 'calendar_event_shares');
  },
});
