/**
 * The shared runner behind the `db:migrate-*` scripts.
 *
 * Same contract as every migration in this folder: every statement is checked
 * against INFORMATION_SCHEMA before it runs, so a file can be applied repeatedly
 * without failing and new statements can be appended to it at any time.
 *
 * Three statement shapes are recognised, which is all these files use:
 *
 *   CREATE TABLE IF NOT EXISTS `x` ( … );
 *   ALTER TABLE `x` ADD COLUMN | KEY | INDEX | CONSTRAINT `y` …;
 *   ALTER TABLE `x` MODIFY COLUMN `y` <type> …;
 *
 * The `MODIFY` shape is compared by column type first, so a file that widens a column
 * (a `DATE` becoming a `DATETIME`, say) is a no-op the second time rather than a rewrite
 * on every run.
 *
 * Anything else is reported and skipped rather than silently run, because a
 * migration that quietly does nothing is worse than one that says so.
 *
 * Note: the .sql file is split on `;`, so keep semicolons out of string literals.
 */
import mysql from 'mysql2/promise';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { loadEnv, newDbConfig } from './load-env.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SQL_DIR = join(here, '..', 'sql');

/**
 * Applies one `.sql` file, then runs the caller's own verification and prints it.
 *
 * `verify` receives the open connection so a script can describe what it just
 * created (`SHOW COLUMNS`, row counts) without opening a second connection.
 */
export async function migrateSqlFile({ sqlFile, title, verify }) {
  const sqlPath = join(SQL_DIR, sqlFile);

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
    anyRow(
      'SELECT 1 FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
      [table]
    );
  const columnExists = (table, column) =>
    anyRow(
      'SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
      [table, column]
    );
  /** The stored type of one column (`date`, `datetime`, `varchar(255)`), or `null`. */
  const columnType = async (table, column) => {
    const [rows] = await conn.query(
      'SELECT COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
      [table, column]
    );
    return rows.length > 0 ? String(rows[0].COLUMN_TYPE).toLowerCase() : null;
  };
  const indexExists = (table, index) =>
    anyRow(
      'SELECT 1 FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?',
      [table, index]
    );
  const constraintExists = (table, constraint) =>
    anyRow(
      'SELECT 1 FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ?',
      [table, constraint]
    );

  // A leading byte-order mark would survive the comment filter below and glue the first
  // statement to it, so it is dropped before anything else reads the file.
  const statements = readFileSync(sqlPath, 'utf8')
    .replace(/^\uFEFF/, '')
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
    const tables = [];

    for (const statement of statements) {
      const createTable = statement.match(/^CREATE TABLE IF NOT EXISTS `([^`]+)`/);
      if (createTable) {
        const table = createTable[1];
        if (await tableExists(table)) {
          console.log(`⏭  table ${table} already exists`);
          skipped += 1;
          tables.push(table);
          continue;
        }
        await conn.query(statement);
        console.log(`✅ created table ${table}`);
        applied += 1;
        tables.push(table);
        continue;
      }

      // A type change is idempotent by nature: applying the same type twice is a no-op.
      // Comparing first keeps the summary honest and makes a second run a true no-op.
      const modify = statement.match(/^ALTER TABLE `([^`]+)` MODIFY COLUMN `([^`]+)`\s+([a-z]+)/i);
      if (modify) {
        const [, table, name, wanted] = modify;
        const current = await columnType(table, name);
        if (current === null) {
          console.log(`⚠️  ${table}.${name} does not exist — cannot change its type`);
          continue;
        }
        if (current.startsWith(wanted.toLowerCase())) {
          console.log(`⏭  ${table}.${name} is already ${current}`);
          skipped += 1;
          continue;
        }
        await conn.query(statement);
        console.log(`✅ ${table}.${name}: ${current} → ${wanted.toLowerCase()}`);
        applied += 1;
        continue;
      }

      // The optional `UNIQUE` is how the `uq_...` indexes are written. A unique index
      // shows up in INFORMATION_SCHEMA.STATISTICS like any other, so the one guard
      // covers both.
      const alter = statement.match(
        /^ALTER TABLE `([^`]+)` ADD (?:UNIQUE )?(COLUMN|KEY|INDEX|CONSTRAINT) `([^`]+)`/i
      );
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

    if (verify) await verify(conn, tables);

    console.log(`\n🎉 ${title} schema is up to date.`);
  } catch (err) {
    console.error('❌ Migration failed:', err.message);
    process.exitCode = 1;
  } finally {
    await conn.end();
  }
}

/** Prints one table's columns and row count — the shape every script ends with. */
export async function describeTable(conn, table) {
  const [columns] = await conn.query(`SHOW COLUMNS FROM \`${table}\``);
  console.log(`\n--- ${table} ---`);
  console.log(columns.map((column) => `${column.Field}:${column.Type}`).join(', '));

  const [count] = await conn.query(`SELECT COUNT(*) AS n FROM \`${table}\``);
  console.log(`${table}: ${count[0].n} row(s)`);
}
