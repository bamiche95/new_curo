-- 020_user_names.sql
--
-- A person's name in the two parts the users screen edits and the email signature prints.
--
-- WHY TWO COLUMNS WHEN `name` IS ALREADY THERE
--
-- `users.name` is one string, and every screen that shows a person in a single cell reads it: a
-- customer's owner, a quote's author, the access log, the assignment picklists. Splitting that
-- column would mean rewriting all of them. So `name` stays and becomes *derived*: the users screen
-- writes it as first + last on every save (`lib/data/users.ts`), which is why it can never disagree
-- with the two halves -- and why nothing that reads it today had to change.
--
-- What the signature needed was not a display string but the parts: `{{name}}` prints "first last"
-- from these columns, and the screen can now be clear about which half an administrator is editing.
--
-- WHY THE SURNAME IS NULLABLE, AND WHY 80 EACH
--
-- A first name is required and a surname is not, because somebody with one name is still an
-- account that can sign in and send -- their signature simply prints the first name alone. 80
-- characters each is the ceiling the form refuses past, and the derived `name` (161 at the very
-- most) still fits the varchar(255) it has always been.
--
-- The rows that already exist are split by scripts/migrate-user-names.mjs, which runs this file and
-- then copies each stored name into the two halves. Run it **before deploying the code**: sign-in
-- selects both columns.
--
-- Applied by scripts/migrate-user-names.mjs (npm run db:migrate-user-names).

ALTER TABLE `users` ADD COLUMN `first_name` varchar(80) NULL AFTER `name`;
ALTER TABLE `users` ADD COLUMN `last_name` varchar(80) NULL AFTER `first_name`;
