/**
 * Applies scripts/sql/012_email_webhook_id.sql to `curo_next_db`, idempotently.
 *
 *   npm run db:migrate-webhook-id
 *
 * Adds `email_provider_configs.webhook_id`: the id Brevo returned when this CRM created
 * its marketing webhook. Brevo cannot list marketing webhooks, so that id is the only
 * handle there is — it is what makes "register" update the existing webhook instead of
 * leaving a second one behind. Safe to run repeatedly (see
 * scripts/lib/run-sql-migration.mjs for the contract).
 */
import { describeTable, migrateSqlFile } from './lib/run-sql-migration.mjs';

await migrateSqlFile({
  sqlFile: '012_email_webhook_id.sql',
  title: 'Email webhook id',
  verify: async (conn) => {
    await describeTable(conn, 'email_provider_configs');
  },
});
