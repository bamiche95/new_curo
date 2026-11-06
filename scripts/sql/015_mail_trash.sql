-- 015_mail_trash.sql
--
-- Turns "delete" from something this CRM cannot do into something it can do reversibly.
--
-- WHAT DELETE MEANS HERE
--
-- Deleting a message is an IMAP MOVE to the mailbox's `\Trash` folder ("Deleted Items" on
-- Exchange). Nothing in this application ever sends `STORE \Deleted` + `EXPUNGE`: filing mail
-- is the CRM's job, destroying it is Outlook's, and the server's own retention policy stays
-- the last word on how long a deleted message survives.
--
-- What these three columns add is the reverse of that move. After the `MOVE` the server tells
-- us the message's new UID (UIDPLUS, which this server advertises), so the existing
-- `mail_messages` row is *moved* with it — folder_id and uid are rewritten, nothing is copied
-- and nothing is re-downloaded. The row keeps its id, which means `mail_attachments` rows and
-- any body that was already fetched stay attached to it: a restored message opens instantly,
-- with its pictures and files, from the mirror alone.
--
--   * `deleted_at` -- when the CRM moved it, and therefore when the 14-day hold in
--     lib/mail-retention.ts began. NULL for every message that is where it belongs, which is
--     all of them except the ones held in the trash folder.
--   * `deleted_from_folder_id` -- the folder the `MOVE` out of, so restoring is a `MOVE` back
--     to the same place and not to a guess.
--   * `deleted_by` -- the user who clicked. Not shown anywhere yet, but recorded because a
--     shared mailbox's Deleted Items is otherwise anonymous, and this is the only point in the
--     message's life where the CRM knows who did it.
--
-- `mail_messages_held` makes the two queries over these rows cheap: the held page of one
-- trash folder, and the sweep that expires pointers past their hold.
--
-- The trash folder itself is listed in `mail_folders` with `sync_enabled = 0`. It is a folder
-- people open, so the rail shows it, but its other five thousand messages are Outlook's and the
-- mirror only ever holds the rows this feature put there.

ALTER TABLE `mail_messages` ADD COLUMN `deleted_at` datetime NULL AFTER `body_fetched_at`;

ALTER TABLE `mail_messages` ADD COLUMN `deleted_from_folder_id` varchar(36) NULL AFTER `deleted_at`;

ALTER TABLE `mail_messages` ADD COLUMN `deleted_by` varchar(36) NULL AFTER `deleted_from_folder_id`;

ALTER TABLE `mail_messages` ADD KEY `mail_messages_held` (`folder_id`, `deleted_at`);

-- WHY THE FOLDER NOW CARRIES ITS OWN WATERMARK
--
-- Until now the sync resumed from `MAX(uid)` of the rows it holds, which is exact as long as the
-- only way a row arrives is "the sync read it in UID order". Restoring a message breaks that
-- assumption: the server appends it at the top of its folder with a brand-new UID, so a folder
-- that is only partly mirrored (one read with `--limit`, say) would jump its watermark to the
-- top and quietly stop filling the gap underneath. The column records what has actually been
-- read: the highest UID below which this folder is known to be complete. Rows with `0` predate
-- this column and fall back to `MAX(uid)`, which is what they were using anyway.

ALTER TABLE `mail_folders` ADD COLUMN `synced_uid` bigint unsigned NOT NULL DEFAULT 0 AFTER `uid_next`;
