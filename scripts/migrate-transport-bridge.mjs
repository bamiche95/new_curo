/**
 * Applies scripts/sql/008_transport_bridge.sql to `curo_next_db`.
 *
 *   npm run db:migrate-transport-bridge
 *
 * Additive and idempotent: each DDL statement is checked against INFORMATION_SCHEMA
 * first, and the two data statements only touch rows that have not been set yet.
 */
import mysql from 'mysql2/promise';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { loadEnv, newDbConfig } from './lib/load-env.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SQL_PATH = join(here, 'sql', '008_transport_bridge.sql');

loadEnv();

let conn;
try {
  conn = await mysql.createConnection(newDbConfig());
} catch (err) {
  console.error('❌ Could not connect to the database:', err.message);
  process.exit(1);
}

const anyRow = async (sql, params) => {
  const [rows] = await conn.query(sql, params);
  return rows.length > 0;
};

const columnExists = (table, column) =>
  anyRow(
    'SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
    [table, column]
  );

const indexExists = (table, index) =>
  anyRow(
    'SELECT 1 FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?',
    [table, index]
  );

const statements = readFileSync(SQL_PATH, 'utf8')
  .split(';')
  .map((chunk) =>
    chunk
      .split(/\r?\n/)
      .filter((line) => !/^\s*--/.test(line))
      .join('\n')
      .trim()
  )
  .filter((statement) => statement.length > 0);

try {
  let applied = 0;
  let skipped = 0;

  for (const statement of statements) {
    const alter = statement.match(/^ALTER TABLE `([^`]+)`\s+ADD (COLUMN|UNIQUE KEY|KEY|INDEX) `([^`]+)`/i);
    if (alter) {
      const [, table, kind, name] = alter;
      const isColumn = kind.toUpperCase() === "COLUMN";
      if (isColumn ? await columnExists(table, name) : await indexExists(table, name)) {
        console.log(`⏭  ${table}.${name} already present`);
        skipped += 1;
        continue;
      }
      await conn.query(statement);
      console.log(`✅ added ${table}.${name}`);
      applied += 1;
      continue;
    }

    if (/^UPDATE\s/i.test(statement)) {
      const [result] = await conn.query(statement);
      console.log(`✅ data statement applied (${result.affectedRows} row(s))`);
      applied += 1;
      continue;
    }

    console.log(`⚠️  unrecognised statement skipped: ${statement.slice(0, 70)}…`);
  }

  console.log(`\n📦 summary: ${applied} applied, ${skipped} already present.`);

  const [columns] = await conn.query(
    `SELECT COLUMN_NAME, COLUMN_TYPE, COLUMN_DEFAULT
       FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers'
        AND COLUMN_NAME IN ('transport_customer_id', 'transport_sync_status', 'transport_sync_error', 'transport_synced_at')
      ORDER BY ORDINAL_POSITION`
  );
  console.log('\n--- customers ---');
  for (const column of columns) {
    console.log(`  ${column.COLUMN_NAME}:${column.COLUMN_TYPE} default=${column.COLUMN_DEFAULT}`);
  }

  const [statuses] = await conn.query(
    `SELECT code, name, syncs_to_transport FROM customer_id_statuses ORDER BY sort_order`
  );
  console.log('\n--- statuses that sync ---');
  for (const status of statuses) {
    console.log(`  ${status.code} (${status.name}): ${status.syncs_to_transport}`);
  }

  console.log('\n🎉 Transport bridge schema is up to date.');
} catch (err) {
  console.error('❌ Migration failed:', err.message);
  process.exitCode = 1;
} finally {
  await conn.end();
}
