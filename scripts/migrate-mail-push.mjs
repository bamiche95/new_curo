/**
 * Applies scripts/sql/016_mail_push.sql to `curo_next_db`, idempotently.
 *
 *   npm run db:migrate-mail-push
 *
 * Two tables and nothing else: the subscriptions a browser hands this server, and the outbox that
 * records what was announced. No mail is fetched and no password is needed — the feature reads
 * `mail_messages` and writes its own two tables, so this runs happily before the first sync.
 *
 * The summary at the end is the one thing worth reading twice on a deployment: whether a VAPID key
 * pair is configured, and whether anything is stuck in the outbox. A push that cannot be signed is
 * not an error a page would show — it is silence — so the migration says it out loud.
 */
import { describeTable, migrateSqlFile } from './lib/run-sql-migration.mjs';

await migrateSqlFile({
  sqlFile: '016_mail_push.sql',
  title: 'Mail push notifications',
  verify: async (conn, tables) => {
    for (const table of tables) await describeTable(conn, table);

    const [subscriptions] = await conn.query(
      `SELECT COUNT(*) AS total,
              SUM(is_active = 1) AS active,
              MAX(last_seen_at) AS newest
         FROM mail_push_subscriptions`
    );
    console.log('\n--- push subscriptions ---');
    console.log(
      Number(subscriptions[0].total) === 0
        ? 'none yet — no browser has turned desktop alerts on'
        : `${subscriptions[0].active | 0} active of ${subscriptions[0].total}, newest seen ${subscriptions[0].newest}`
    );

    // A queued row that is neither sent nor failed is the retry set: it means a run meant to
    // deliver it and did not get that far, or delivery failed without touching the row.
    const [outbox] = await conn.query(
      `SELECT SUM(sent_at IS NOT NULL) AS sent,
              SUM(failed_at IS NOT NULL) AS failed,
              SUM(sent_at IS NULL AND failed_at IS NULL) AS pending,
              COUNT(*) AS total
         FROM mail_notifications`
    );
    console.log('\n--- notification outbox ---');
    console.log(
      `sent ${outbox[0].sent | 0}, failed ${outbox[0].failed | 0}, waiting ${outbox[0].pending | 0} of ${outbox[0].total}`
    );

    const publicKey = (process.env.MAIL_VAPID_PUBLIC_KEY ?? '').trim();
    const privateKey = (process.env.MAIL_VAPID_PRIVATE_KEY ?? '').trim();
    const subject = (process.env.MAIL_PUSH_SUBJECT ?? '').trim();
    console.log('\n--- keys ---');
    if (publicKey && privateKey && subject) {
      console.log(`configured: vAPID subject ${subject}, public key ${publicKey.slice(0, 12)}…`);
    } else {
      console.log(
        'not configured: run `npm run mail:gen-vapid`, paste the three lines into .env, and ' +
          'restart the app. Until then the bell works and desktop alerts stay off.'
      );
    }
  },
});
