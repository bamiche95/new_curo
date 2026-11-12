/**
 * Applies scripts/sql/019_user_job_title.sql to `curo_next_db`, idempotently.
 *
 *   npm run db:migrate-user-job-title
 *
 * One nullable column on a table that already exists: no account is changed, no mail is fetched,
 * and running it twice is a no-op.
 *
 * The summary is worth reading once on a deployment, for the same reason the signature one is: a
 * template token with no value behind it is invisible until somebody opens a compose window, so
 * the count of accounts that have a title is the difference between "the signature is broken" and
 * "nobody has filled it in yet". A title is set on Settings → Users.
 */
import { describeTable, migrateSqlFile } from './lib/run-sql-migration.mjs';

await migrateSqlFile({
  sqlFile: '019_user_job_title.sql',
  title: 'User job titles',
  verify: async (conn) => {
    // `tables` only lists tables this file created, and this file creates none, so the one that
    // matters is named here rather than passed in.
    await describeTable(conn, 'users');

    const [rows] = await conn.query(
      `SELECT COUNT(*) AS total, SUM(job_title IS NOT NULL) AS titled FROM users`
    );

    const row = rows[0];
    console.log('\n--- job titles ---');
    console.log(
      (row.titled | 0) === 0
        ? 'none set yet — every signature that uses {{job_title}} leaves that line out until one is written on Settings → Users'
        : `${row.titled | 0} of ${row.total} account(s) have one; the rest leave that line out of their signature`
    );
  },
});
