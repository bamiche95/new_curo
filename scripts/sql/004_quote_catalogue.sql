-- 004_quote_catalogue.sql
--
-- The quote catalogue: products, services and the quote line items that join them
-- to a quote, plus the shared number sequences the app allocates its business
-- numbers from. Mirrors the legacy Vtiger tables (vtiger_products, vtiger_service,
-- vtiger_productcf, vtiger_servicecf, vtiger_inventoryproductrel) and adds the
-- columns the quotes screens need that Vtiger kept outside its own quotes table.
--
-- Backfilled from Vtiger by scripts/backfill-catalogue-from-vtiger.mjs -- products
-- and services only, quote lines are NOT imported (their prices were never set).
--
-- This file is the single source of truth: scripts/migrate-quote-catalogue.mjs
-- reads it and applies each statement idempotently (per-element guards), so it is
-- safe to run repeatedly and safe to paste manually.
--
-- Run against: curo_next_db
--
-- Note: the migration runner splits this file on the semicolon character and drops
-- the '--' lines, so no statement or comment below may contain a semicolon.

-- ---------------------------------------------------------------------------
-- 1) Products  (source: vtiger_products + vtiger_productcf + vtiger_crmentity)
--
--    `is_active` comes from Vtiger's `discontinued` column read AS IS: in this
--    instance `discontinued = 1` is the flag on the 4,688 product lines that were
--    actually used, so 1 means active here (the inverse of the column's label).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `products` (
  `id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `product_no` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `name` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `part_number` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `category` varchar(200) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `manufacturer` varchar(200) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `product_type` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `container` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `container_type` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `transport` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `charge` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `rebate` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `ewc_codes` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `scheduled_frequency` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `usage_unit` varchar(200) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `unit_price` decimal(15,4) NOT NULL DEFAULT '0.0000',
  `purchase_cost` decimal(15,4) DEFAULT NULL,
  `commission_rate` decimal(7,3) NOT NULL DEFAULT '0.000',
  `qty_per_unit` decimal(11,2) NOT NULL DEFAULT '0.00',
  `qty_in_stock` decimal(15,3) NOT NULL DEFAULT '0.000',
  `reorder_level` int NOT NULL DEFAULT 0,
  `tax_class` varchar(200) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `website` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `description` text COLLATE utf8mb4_unicode_ci,
  `is_active` tinyint(1) NOT NULL DEFAULT 1,
  `sales_start_date` date DEFAULT NULL,
  `sales_end_date` date DEFAULT NULL,
  `source` varchar(20) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'MANUAL',
  `vtiger_product_id` int DEFAULT NULL,
  `created_by` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `modified_by` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `modified_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_products_vtiger` (`vtiger_product_id`),
  KEY `idx_products_name` (`name`),
  KEY `idx_products_no` (`product_no`),
  KEY `idx_products_active` (`is_active`),
  KEY `idx_products_created_by` (`created_by`),
  KEY `idx_products_modified_by` (`modified_by`),
  CONSTRAINT `fk_product_created_by` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `fk_product_modified_by` FOREIGN KEY (`modified_by`) REFERENCES `users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ---------------------------------------------------------------------------
-- 2) Services  (source: vtiger_service + vtiger_servicecf + vtiger_crmentity)
--
--    Products and services share ONE id space in Vtiger (23424-23440 holds both),
--    so the backfill resolves products first, then services. `unit` is Vtiger's
--    cf_861 Unit, `usage_unit` its service_usageunit -- two different fields.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `services` (
  `id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `service_no` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `name` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `category` varchar(200) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `service_type` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `unit` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `usage_unit` varchar(200) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `container` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `container_type` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `transport` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `charge` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `rebate` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `scheduled_collection` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `disposal_charge_per_tonne` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `agreed_weight` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `rental_per_day` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `extra_lifts` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `trans_and_service_charges` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `doc_charge` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `ea_note_charge` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `wasted_journey_charge` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `quantity` decimal(12,5) DEFAULT NULL,
  `quantities` decimal(12,5) DEFAULT NULL,
  `delivery_date` date DEFAULT NULL,
  `qty_per_unit` decimal(11,2) NOT NULL DEFAULT '0.00',
  `unit_price` decimal(15,4) NOT NULL DEFAULT '0.0000',
  `purchase_cost` decimal(15,4) DEFAULT NULL,
  `commission_rate` decimal(7,3) NOT NULL DEFAULT '0.000',
  `tax_class` varchar(200) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `website` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `description` text COLLATE utf8mb4_unicode_ci,
  `is_active` tinyint(1) NOT NULL DEFAULT 1,
  `sales_start_date` date DEFAULT NULL,
  `sales_end_date` date DEFAULT NULL,
  `source` varchar(20) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'MANUAL',
  `vtiger_service_id` int DEFAULT NULL,
  `created_by` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `modified_by` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `modified_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_services_vtiger` (`vtiger_service_id`),
  KEY `idx_services_name` (`name`),
  KEY `idx_services_no` (`service_no`),
  KEY `idx_services_active` (`is_active`),
  KEY `idx_services_created_by` (`created_by`),
  KEY `idx_services_modified_by` (`modified_by`),
  CONSTRAINT `fk_service_created_by` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `fk_service_modified_by` FOREIGN KEY (`modified_by`) REFERENCES `users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- 3) Quote line items  (source: vtiger_inventoryproductrel, 6,016 rows)
--
--    NOT backfilled: every Vtiger line carries listprice 0.00000000 and the
--    products/services were all priced at 0.00, so an import would invent an
--    itemised total that never existed. The table is here so a quote raised in
--    the app can be itemised, and a future import has somewhere to land.
--
--    `item_type` says which of product_id / service_id is set -- a manual line
--    has neither and carries its own item_name.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `quote_items` (
  `id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `quote_id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `line_no` int NOT NULL DEFAULT 1,
  `item_type` varchar(20) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'PRODUCT',
  `product_id` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `service_id` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `item_name` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `description` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `comment` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `quantity` decimal(15,4) NOT NULL DEFAULT '0.0000',
  `unit_price` decimal(15,4) NOT NULL DEFAULT '0.0000',
  `discount_percent` decimal(7,3) DEFAULT NULL,
  `discount_amount` decimal(15,4) DEFAULT NULL,
  `line_total` decimal(15,4) DEFAULT NULL,
  `vtiger_lineitem_id` int DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `modified_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_quote_items_vtiger` (`vtiger_lineitem_id`),
  KEY `idx_quote_items_quote` (`quote_id`,`line_no`),
  KEY `idx_quote_items_product` (`product_id`),
  KEY `idx_quote_items_service` (`service_id`),
  CONSTRAINT `fk_quote_item_quote` FOREIGN KEY (`quote_id`) REFERENCES `quotes` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_quote_item_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `fk_quote_item_service` FOREIGN KEY (`service_id`) REFERENCES `services` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- 4) Number sequences
--
--    One row per business number the app allocates -- currently just `quote_no`,
--    the quotes table's RM#### number. `next_value` is the number the NEXT quote
--    receives, so RM3000 is stored as 3000 with prefix 'RM' (allocated inside a
--    transaction, see lib/data/quotes.ts).
--
--    Seeded at 3000 because Vtiger's highest quote_no is RM2155 and the numbers
--    in between are the app's own series -- migration_plan.js and the backfill
--    leave the legacy values untouched.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `number_sequences` (
  `name` varchar(50) COLLATE utf8mb4_unicode_ci NOT NULL,
  `prefix` varchar(10) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `next_value` int NOT NULL DEFAULT 1,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- 5) The `quotes` table's missing pieces
--
--    `quotes` was created by 002_customer_extras.sql without a contact (Vtiger
--    keeps one on every quote) and without the header fields the legacy quotes
--    carry. Each column is added on its own line so the runner can guard it.
--
--    `vtiger_quote_id` is the legacy idempotency key: it stays NULL until (and
--    unless) the legacy quotes themselves are imported.
-- ---------------------------------------------------------------------------
ALTER TABLE `quotes` ADD COLUMN `contact_id` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL AFTER `customer_id`;
ALTER TABLE `quotes` ADD KEY `idx_quotes_contact` (`contact_id`);
ALTER TABLE `quotes` ADD CONSTRAINT `fk_quote_contact` FOREIGN KEY (`contact_id`) REFERENCES `contacts` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `quotes` ADD COLUMN `vtiger_quote_id` int DEFAULT NULL AFTER `contact_id`;
ALTER TABLE `quotes` ADD UNIQUE KEY `uq_quotes_vtiger` (`vtiger_quote_id`);
ALTER TABLE `quotes` ADD COLUMN `price_heading` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL AFTER `notes`;
ALTER TABLE `quotes` ADD COLUMN `waste_type` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL AFTER `price_heading`;
ALTER TABLE `quotes` ADD COLUMN `communication` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL AFTER `waste_type`;
ALTER TABLE `quotes` ADD COLUMN `main_body` text COLLATE utf8mb4_unicode_ci AFTER `communication`;
ALTER TABLE `quotes` ADD COLUMN `terms_conditions` text COLLATE utf8mb4_unicode_ci AFTER `main_body`;
ALTER TABLE `quotes` ADD COLUMN `tax` decimal(25,3) DEFAULT NULL AFTER `terms_conditions`;
ALTER TABLE `quotes` ADD COLUMN `source` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL AFTER `tax`;
