/**
 * Applies scripts/sql/023_email_campaign_templates.sql to `curo_next_db`, idempotently.
 *
 *   npm run db:migrate-campaign-templates
 *
 * Creates the one table behind the composer's template picker: reusable subject,
 * preheader and body, with no audience and no status. Safe to run repeatedly (see
 * scripts/lib/run-sql-migration.mjs for the contract).
 */
import { describeTable, migrateSqlFile } from './lib/run-sql-migration.mjs';

const TABLES = ['email_campaign_templates'];

await migrateSqlFile({
  sqlFile: '023_email_campaign_templates.sql',
  title: 'Email campaign templates',
  verify: async (conn, tables) => {
    for (const table of tables.filter((name) => TABLES.includes(name))) {
      await describeTable(conn, table);
    }
  },
});
