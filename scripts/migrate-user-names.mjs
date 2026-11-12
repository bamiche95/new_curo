/**
 * Applies scripts/sql/020_user_names.sql to `curo_next_db`, idempotently, and splits the names that
 * are already stored.
 *
 *   npm run db:migrate-user-names
 *
 * Two nullable columns on a table that already exists, then one pass over the rows that have not
 * been split yet (`first_name` and `last_name` both NULL): the first word of `name` becomes the
 * first name and everything after it the surname, so "Peter Iteka" arrives as Peter / Iteka and
 * "Mary Anne Smith" as Mary / Anne Smith — the printed signature is the same string either way, and
 * an administrator can correct a half on Settings → Users.
 *
 * Nothing is written twice: a row is only touched while both columns are NULL, so a second run
 * reports zero splits. `name` itself is left exactly as it was — it is now the derived value the
 * users screen keeps up to date, and rewriting it here would be a rename nobody asked for.
 *
 * The summary is the point of the script on a deployment: a row with no first name cannot be saved
 * on the users screen without one, so the count that matters is "still unsplit".
 */
import { describeTable, migrateSqlFile } from './lib/run-sql-migration.mjs';

await migrateSqlFile({
  sqlFile: '020_user_names.sql',
  title: 'User names',
  verify: async (conn) => {
    await describeTable(conn, 'users');

    const [unsplit] = await conn.query(
      `SELECT id, name
         FROM users
        WHERE name <> '' AND first_name IS NULL AND last_name IS NULL`
    );

    for (const row of unsplit) {
      const [first, ...rest] = String(row.name).trim().split(/\s+/);
      await conn.query('UPDATE users SET first_name = ?, last_name = ? WHERE id = ?', [
        first,
        rest.length > 0 ? rest.join(' ') : null,
        row.id,
      ]);
    }

    console.log('\n--- names ---');
    console.log(
      unsplit.length === 0
        ? 'nothing left to split — every account already has a first name recorded'
        : `${unsplit.length} name(s) split into first name + surname`
    );

    const [summary] = await conn.query(
      `SELECT COUNT(*) AS total,
              SUM(first_name IS NULL OR first_name = '') AS without_first,
              SUM(last_name IS NULL OR last_name = '') AS without_surname
         FROM users`
    );
    // mysql2 hands SUM() back as a string, so the counts are coerced before they are compared.
    const totals = summary[0];
    const total = Number(totals.total ?? 0);
    const withoutFirst = Number(totals.without_first ?? 0);
    const withoutSurname = Number(totals.without_surname ?? 0);

    console.log(
      withoutFirst === 0
        ? 'every account has a first name — the signature prints "first last"'
        : `${withoutFirst} account(s) have no first name yet; they need one on Settings → Users before their signature reads right`
    );
    console.log(
      withoutSurname === 0
        ? 'every account has a surname'
        : `${withoutSurname} of ${total} account(s) have no surname — their signature prints the first name alone`
    );
  },
});
