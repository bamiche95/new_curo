/**
 * Applies scripts/sql/017_custom_fields.sql, idempotently.
 *
 *   npm run db:migrate-custom-fields
 *
 * Three empty tables and nothing else: the definitions an administrator creates, the
 * choices a picklist offers, and the values records hold. Running this changes no
 * existing row, so it is safe on a live database — and safe to run again, because the
 * shared runner checks INFORMATION_SCHEMA before every statement.
 *
 * The summary at the end is the thing to read after a deployment: how many definitions
 * exist per entity, and whether any value row points at a field that is switched off
 * (which is expected — deactivating a field keeps its data).
 */
import { describeTable, migrateSqlFile } from './lib/run-sql-migration.mjs';

await migrateSqlFile({
  sqlFile: '017_custom_fields.sql',
  title: 'Custom fields',
  verify: async (conn, tables) => {
    for (const table of tables) await describeTable(conn, table);

    const [definitions] = await conn.query(
      `SELECT entity,
              COUNT(*) AS total,
              SUM(is_active = 1) AS active,
              SUM(show_in_list = 1) AS listed
         FROM custom_fields
        GROUP BY entity
        ORDER BY entity`
    );
    console.log('\n--- definitions per entity ---');
    console.log(
      definitions.length === 0
        ? 'none yet — add fields at /settings/custom-fields'
        : definitions
            .map(
              (row) =>
                `${row.entity}: ${row.active | 0} active of ${row.total} (${row.listed | 0} shown in lists)`
            )
            .join(', ')
    );

    const [values] = await conn.query(
      `SELECT COUNT(*) AS total,
              COUNT(DISTINCT entity_id) AS records,
              SUM(field_type_hint IS NULL) AS orphaned
         FROM (
           SELECT v.entity_id, f.field_type AS field_type_hint
             FROM custom_field_values v
             LEFT JOIN custom_fields f ON f.id = v.field_id
         ) AS value_rows`
    );
    console.log('\n--- stored values ---');
    console.log(
      Number(values[0].total) === 0
        ? 'none yet — no record has a custom value'
        : `${values[0].total} value(s) across ${values[0].records} record(s), ${values[0].orphaned | 0} orphaned`
    );
  },
});
