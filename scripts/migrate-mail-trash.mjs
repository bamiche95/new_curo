/**
 * Applies scripts/sql/015_mail_trash.sql to `curo_next_db`, idempotently.
 *
 *   npm run db:migrate-mail-trash
 *
 * Three columns and one index: the deletion time, the folder the message was moved out of,
 * and who clicked. Together they are what makes Delete reversible — the message row follows
 * the message into Deleted Items, and Restore moves it back.
 *
 * No mail is fetched and no password is required. The feature reads and writes
 * `mail_messages` only, so this runs happily before the mailbox has ever been synced.
 */
import { describeTable, migrateSqlFile } from './lib/run-sql-migration.mjs';

await migrateSqlFile({
  sqlFile: '015_mail_trash.sql',
  title: 'Mail trash hold',
  verify: async (conn, tables) => {
    for (const table of tables) await describeTable(conn, table);

    // `synced_uid` starts at 0 for every folder that existed before this column, and 0 means
    // "use MAX(uid) instead", which is exactly what those folders were already doing. Filling it
    // in turns the fallback off for them, one time. Before this migration nothing but the sync
    // could add a row — restoring a message is a new power, and a new power is what makes the
    // fallback worth retiring.
    const [backfill] = await conn.query(
      `UPDATE mail_folders f
          SET f.synced_uid = COALESCE(
            (SELECT MAX(m.uid) FROM mail_messages m WHERE m.folder_id = f.id), 0)
        WHERE f.synced_uid = 0`
    );
    if (backfill.affectedRows > 0) {
      console.log(`\n✅ recorded the read watermark for ${backfill.affectedRows} existing folder(s)`);
    }

    // The interesting number after a while is not "how many rows" but "how many are being
    // held". Reported separately so a run that quietly stopped recording deletions is visible.
    const [held] = await conn.query(
      `SELECT COUNT(*) AS held, COUNT(DISTINCT folder_id) AS folders
         FROM mail_messages
        WHERE deleted_at IS NOT NULL`
    );
    console.log('\n--- messages held in a trash folder ---');
    console.log(
      held[0].held === 0
        ? 'none yet — nothing has been deleted from the CRM'
        : `${held[0].held} message(s) across ${held[0].folders} folder(s)`
    );
  },
});
