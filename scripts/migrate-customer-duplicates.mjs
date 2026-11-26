/**
 * Applies scripts/sql/022_customer_duplicate_index.sql to `curo_next_db`, idempotently.
 *
 *   npm run db:migrate-customer-duplicates
 *
 * Two plain indexes on `customers`: no row is rewritten and a second run is a no-op. They
 * exist because the duplicate check in `lib/data/customer-duplicates.ts` searches names and
 * exact emails on every page view of /customers/duplicates and on every debounced keystroke
 * in the create form.
 */
import { migrateSqlFile } from './lib/run-sql-migration.mjs';

await migrateSqlFile({
  sqlFile: '022_customer_duplicate_index.sql',
  title: 'Customer duplicate indexes',
  verify: async (conn) => {
    const [indexes] = await conn.query(
      `SELECT INDEX_NAME, COLUMN_NAME, NON_UNIQUE
         FROM INFORMATION_SCHEMA.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers'
          AND INDEX_NAME IN ('idx_customers_name', 'idx_customers_email')
        ORDER BY INDEX_NAME`
    );

    console.log('\n--- duplicate lookup indexes ---');
    if (indexes.length === 0) {
      console.log('none — the duplicate check would scan the whole customers table');
      return;
    }

    for (const index of indexes) {
      console.log(
        `${index.INDEX_NAME} on ${index.COLUMN_NAME} (${index.NON_UNIQUE ? 'non-unique' : 'unique'})`
      );
    }

    const [counts] = await conn.query(
      'SELECT COUNT(*) AS live FROM customers WHERE deleted_at IS NULL'
    );
    console.log(`${counts[0].live} live customer(s) are compared by the duplicates screen.`);
  },
});
