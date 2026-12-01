/**
 * Applies scripts/sql/024_calendar_events.sql to `curo_next_db`, idempotently.
 *
 *   npm run db:migrate-calendar
 *
 * Creates the three tables the calendar needs: `calendar_events` (one dated event, attached
 * to a customer and optionally a contact), `calendar_event_reminders` (the leads that fire
 * for it — 30, 14, 2 and 1 days before by default) and `calendar_reminder_responses` (one
 * person's acknowledge/snooze answer per event per lead). Safe to run repeatedly (see
 * scripts/lib/run-sql-migration.mjs for the contract).
 */
import { describeTable, migrateSqlFile } from './lib/run-sql-migration.mjs';

await migrateSqlFile({
  sqlFile: '024_calendar_events.sql',
  title: 'Calendar',
  verify: async (conn) => {
    for (const table of ['calendar_events', 'calendar_event_reminders', 'calendar_reminder_responses']) {
      await describeTable(conn, table);
    }
  },
});
