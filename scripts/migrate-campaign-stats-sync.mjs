/**
 * Applies scripts/sql/011_email_campaign_stats_sync.sql to `curo_next_db`, idempotently.
 *
 *   npm run db:migrate-campaign-stats
 *
 * Creates the table a pulled Brevo campaign report is kept in: its totals, a hash of
 * them, and the ids of exports Brevo is still preparing. Safe to run repeatedly (see
 * scripts/lib/run-sql-migration.mjs for the contract).
 */
import { describeTable, migrateSqlFile } from './lib/run-sql-migration.mjs';

const TABLES = ['email_campaign_stat_sync'];

await migrateSqlFile({
  sqlFile: '011_email_campaign_stats_sync.sql',
  title: 'Campaign statistics sync',
  verify: async (conn, tables) => {
    for (const table of tables.filter((name) => TABLES.includes(name))) {
      await describeTable(conn, table);
    }
  },
});
