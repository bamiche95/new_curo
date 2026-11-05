/**
 * Applies scripts/sql/010_email_campaigns.sql to `curo_next_db`, idempotently.
 *
 *   npm run db:migrate-campaigns
 *
 * Creates the marketing-campaign tables: the provider connection, a campaign and
 * its frozen recipient snapshot, the per-address consent list, and the delivery
 * events the Brevo webhook writes. Safe to run repeatedly (see
 * scripts/lib/run-sql-migration.mjs for the contract).
 */
import { describeTable, migrateSqlFile } from './lib/run-sql-migration.mjs';

const TABLES = [
  'email_provider_configs',
  'email_campaigns',
  'email_campaign_recipients',
  'email_marketing_subscriptions',
  'email_campaign_events',
  'email_webhook_events',
];

await migrateSqlFile({
  sqlFile: '010_email_campaigns.sql',
  title: 'Email campaigns',
  verify: async (conn, tables) => {
    for (const table of tables.filter((name) => TABLES.includes(name))) {
      await describeTable(conn, table);
    }
  },
});
