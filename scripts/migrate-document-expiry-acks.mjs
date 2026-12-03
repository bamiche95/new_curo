/**
 * Applies scripts/sql/026_document_expiry_acks.sql to `curo_next_db`, idempotently.
 *
 *   npm run db:migrate-document-expiry-acks
 *
 * Creates the one table the expiry reminder needs: `document_expiry_acks`, one person's
 * acknowledge or snooze against one document's expiry. The reminder itself is computed from
 * `documents.document_expiry_date` on every request, so without this table everybody is asked
 * again on every poll — nothing is lost, nothing crashes — but the answers cannot be kept until
 * it exists. Run it **before** the code that writes to it is deployed. Safe to run repeatedly
 * (see scripts/lib/run-sql-migration.mjs for the contract).
 */
import { describeTable, migrateSqlFile } from './lib/run-sql-migration.mjs';

await migrateSqlFile({
  sqlFile: '026_document_expiry_acks.sql',
  title: 'Document expiry acknowledgements',
  verify: async (conn) => {
    await describeTable(conn, 'document_expiry_acks');
  },
});
