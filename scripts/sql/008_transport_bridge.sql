-- CRM side of the CRM <-> transport bridge (additive only).
--
-- `transport_customer_id` already existed in the imported schema but had no writer.
-- These columns make the pairing state visible to the CRM without reaching into the
-- transport database, and `syncs_to_transport` decides which statuses mean "this is
-- a live customer and should exist in RECMAN transport".
--
-- Run with `npm run db:migrate-transport-bridge`.

ALTER TABLE `customers`
  ADD COLUMN `transport_sync_status` ENUM('none', 'pending', 'linked', 'error', 'needs_review')
    NOT NULL DEFAULT 'none' AFTER `transport_customer_id`;

ALTER TABLE `customers`
  ADD COLUMN `transport_sync_error` TEXT DEFAULT NULL AFTER `transport_sync_status`;

ALTER TABLE `customers`
  ADD COLUMN `transport_synced_at` DATETIME DEFAULT NULL AFTER `transport_sync_error`;

ALTER TABLE `customer_id_statuses`
  ADD COLUMN `syncs_to_transport` TINYINT(1) NOT NULL DEFAULT 0 AFTER `is_active`;

-- One transport customer can back at most one CRM account (NULLs are unaffected),
-- which is what makes the transport->CRM idempotency key enforceable in the CRM too.
ALTER TABLE `customers`
  ADD UNIQUE KEY `uq_customers_transport_customer` (`transport_customer_id`);

-- Preserve the legacy link where a transport id was already imported. The link table
-- is populated separately by the dry-run backfill, so this is only a UI hint until
-- the backfill confirms the transport row still exists.
UPDATE `customers`
   SET `transport_sync_status` = 'linked'
 WHERE `transport_customer_id` IS NOT NULL
   AND `transport_sync_status` = 'none';

-- The only status that represents a real, billable customer at go-live. Administrators
-- can switch other statuses on from the status settings screen later.
UPDATE `customer_id_statuses`
   SET `syncs_to_transport` = 1
 WHERE `code` = 'CUSTOMER';
