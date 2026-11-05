/**
 * Applies scripts/sql/013_documents.sql to `curo_next_db`, idempotently.
 *
 *   npm run db:migrate-documents
 *
 * Adds what a real upload needs to `documents` (`original_name`, `description`), turns
 * `document_expiry_date` from a DATE into a DATETIME so an expiry carries an hour, adds
 * the mark-for-delete pair (`delete_requested_at`, `delete_requested_by` and their index
 * and foreign key) and creates `document_deletion_log`. Safe to run repeatedly (see
 * scripts/lib/run-sql-migration.mjs for the contract).
 */
import { describeTable, migrateSqlFile } from './lib/run-sql-migration.mjs';

/** The columns the feature reads, printed at the end so the result is visible. */
const COLUMNS = [
  'original_name',
  'description',
  'document_expiry_date',
  'delete_requested_at',
  'delete_requested_by',
];

await migrateSqlFile({
  sqlFile: '013_documents.sql',
  title: 'Document uploads',
  verify: async (conn) => {
    const [rows] = await conn.query(
      `SELECT COLUMN_NAME, COLUMN_TYPE
         FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'documents'
          AND COLUMN_NAME IN (${COLUMNS.map(() => '?').join(', ')})
        ORDER BY ORDINAL_POSITION`,
      COLUMNS
    );

    console.log('\n--- documents ---');
    for (const row of rows) {
      console.log(`  ${row.COLUMN_NAME}: ${row.COLUMN_TYPE}`);
    }

    const found = new Set(rows.map((row) => row.COLUMN_NAME));
    for (const column of COLUMNS.filter((name) => !found.has(name))) {
      console.log(`  ${column}: ❌ MISSING`);
    }

    await describeTable(conn, 'document_deletion_log');
  },
});
