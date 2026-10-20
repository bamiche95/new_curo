/**
 * Applies scripts/sql/009_customer_visibility.sql, idempotently.
 *
 *   npm run db:migrate-visibility
 *
 * Every statement is checked against INFORMATION_SCHEMA before it runs, so this is
 * safe to run repeatedly (the same contract as scripts/migrate-saved-reports.mjs).
 * New statements can simply be appended to the .sql file.
 *
 * Note: the .sql file is split on `;`, so keep semicolons out of string literals.
 */
import mysql from 'mysql2/promise';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { loadEnv, newDbConfig } from './lib/load-env.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SQL_PATH = join(here, 'sql', '009_customer_visibility.sql');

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

const tableExists = (table) =>
  anyRow('SELECT 1 FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?', [table]);
const columnExists = (table, column) =>
  anyRow('SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?', [table, column]);
const indexExists = (table, index) =>
  anyRow('SELECT 1 FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?', [table, index]);
const constraintExists = (table, constraint) =>
  anyRow('SELECT 1 FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ?', [table, constraint]);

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
    const createTable = statement.match(/^CREATE TABLE IF NOT EXISTS `([^`]+)`/);
    if (createTable) {
      const table = createTable[1];
      if (await tableExists(table)) {
        console.log(`⏭  table ${table} already exists`);
        skipped += 1;
        continue;
      }
      await conn.query(statement);
      console.log(`✅ created table ${table}`);
      applied += 1;
      continue;
    }

    const alter = statement.match(/^ALTER TABLE `([^`]+)` ADD (COLUMN|KEY|INDEX|CONSTRAINT) `([^`]+)`/i);
    if (alter) {
      const [, table, kind, name] = alter;
      const upper = kind.toUpperCase();
      const present =
        upper === 'COLUMN'
          ? await columnExists(table, name)
          : upper === 'CONSTRAINT'
            ? await constraintExists(table, name)
            : await indexExists(table, name);

      if (present) {
        console.log(`⏭  ${table}.${name} (${upper.toLowerCase()}) already present`);
        skipped += 1;
        continue;
      }
      await conn.query(statement);
      console.log(`✅ added ${table}.${name} (${upper.toLowerCase()})`);
      applied += 1;
      continue;
    }

    console.log(`⚠️  unrecognised statement skipped: ${statement.slice(0, 70)}…`);
  }

  console.log(`\n📦 DDL summary: ${applied} applied, ${skipped} already present.`);

  const [columns] = await conn.query(
    "SHOW COLUMNS FROM `users` LIKE 'can_view_all_customers'"
  );
  console.log('\n--- users.can_view_all_customers ---');
  console.log(
    columns.length > 0
      ? columns.map((column) => `${column.Field}:${column.Type} default=${column.Default}`).join(', ')
      : 'MISSING'
  );

  const [access] = await conn.query(
    'SELECT can_view_all_customers AS scope, COUNT(*) AS n FROM `users` GROUP BY can_view_all_customers'
  );
  console.log('\n--- accounts per scope ---');
  console.log(access.map((row) => `${row.scope === 1 ? 'all customers' : 'own + groups'}: ${row.n}`).join(', ') || 'no users');

  console.log('\n🎉 Customer visibility schema is up to date.');
} catch (err) {
  console.error('❌ Migration failed:', err.message);
  process.exitCode = 1;
} finally {
  await conn.end();
}
