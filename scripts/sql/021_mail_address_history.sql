-- 021_mail_address_history.sql
--
-- Every address a customer or one of their contacts has been reachable at, and when.
--
-- WHY AN ADDRESS NEEDS A HISTORY
--
-- `mail_messages.customer_id` is the link the Emails tab reads, and it is written from the one
-- thing an envelope and a CRM record have in common: the address. A record's address is not a
-- constant, though -- a customer moves to a new domain, a contact changes jobs -- and the moment
-- the row is edited, every later reply from the old address stops matching anything. Mail is
-- filed against ids, not addresses, so nothing already linked is lost, but new arrivals from the
-- address the customer actually uses would never reach the tab again.
--
-- This table is the answer: when an address changes, the old one keeps its owner here. The sync
-- and `npm run mail:backfill-links` match against it as a third step, after live contacts and
-- live account addresses, so today's owner always wins and history only rescues the past.
--
-- WHY NO UNIQUE KEY ON `email`
--
-- A shared `info@` legitimately belongs to two customers, and one person's old address is
-- another's new one. Two rows are the right answer, and the resolver takes the newest live row
-- for an address (`ORDER BY valid_from DESC`), which is a decision this schema cannot make.
--
-- `valid_to IS NULL` means "still the address on the record". A change closes the old row and
-- opens a new one in the same transaction as the edit itself (`lib/data/mail-linking`), so the
-- table cannot drift from `customers.email` or `contacts.email`.
--
-- `contact_id` NULL is the account's own address. `source` says where the row came from --
-- CUSTOMER, CONTACT or BACKFILL -- which is what makes a seeded historical row distinguishable
-- from one the application wrote.
--
-- No foreign keys, following this schema's convention (013_documents.sql): a deleted contact
-- must not take a mail link with it, and the application cleans up explicitly.
--
-- Rows for the addresses already on record, and for the ones `customer_activity` still
-- remembers, are written by scripts/migrate-mail-address-history.mjs -- DDL alone would leave
-- every existing record with no history at all, which is exactly the case this table exists for.
--
-- Applied by scripts/migrate-mail-address-history.mjs (npm run db:migrate-mail-addresses).

CREATE TABLE IF NOT EXISTS `customer_email_addresses` (
  `id` varchar(36) NOT NULL,
  `customer_id` varchar(36) NOT NULL,
  `contact_id` varchar(36) DEFAULT NULL,
  `email` varchar(190) NOT NULL,
  `source` varchar(20) NOT NULL DEFAULT 'CUSTOMER',
  `valid_from` datetime NOT NULL,
  `valid_to` datetime DEFAULT NULL,
  `created_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  KEY `customer_email_addresses_email` (`email`),
  KEY `customer_email_addresses_owner` (`customer_id`, `contact_id`, `valid_to`),
  KEY `customer_email_addresses_open` (`valid_to`, `email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
