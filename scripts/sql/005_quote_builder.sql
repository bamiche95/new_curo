-- 005_quote_builder.sql
--
-- The quote builder: everything the create screen (`/quotes/new`) and the print
-- view (`/quotes/<id>/print`) need that 004_quote_catalogue.sql did not add.
--
-- Three things are stored that the legacy CRM kept nowhere at all:
--
--   * `quote_types.layout`  -- the type's line-item columns and the default text
--                              blocks, as JSON. Read only when the app ships a
--                              registry the type code is missing from.
--   * `quote_items.columns` -- the per-line cells the layout defines, as JSON
--                              (`{"texts":{"bin_size":"40yd RORO"},"money":{"cost":
--                              {"amount":"£189.00","note":"per tonne disposal"}}}`).
--                              The legacy quote lines never stored a price, so
--                              these cells are free text rather than numbers.
--   * `quotes.site_address` -- the address printed as "Site address". Vtiger took
--                              it from the customer's own address at render time.
--
-- `document_heading` and `greeting` are the two other text areas the PDFs print
-- that had no column: the heading over the table (`General Waste Quotation`) and
-- the opening line (`Hello Joe,`). Everything else the document shows already
-- lives on `quotes` -- `main_body`, `terms_conditions`, `notes`, `price_heading`,
-- `quote_no`, `quote_date` -- thanks to 002_customer_extras.sql and 004.
--
-- This file is the single source of truth: scripts/migrate-quote-builder.mjs reads
-- it and applies each statement idempotently (per-element guards), so it is safe to
-- run repeatedly and safe to paste manually.
--
-- Run against: curo_next_db
--
-- Note: the migration runner splits this file on the semicolon character and drops
-- the '--' lines, so no statement or comment below may contain a semicolon.

-- ---------------------------------------------------------------------------
-- 1) The quote type's layout
--
--    JSON, NULL for every existing type: the app's registry (lib/quote-layout.ts)
--    is keyed by the seeded type code and is the source of truth for now. The
--    column exists so a layout can later be tailored per type without a deploy.
-- ---------------------------------------------------------------------------
ALTER TABLE `quote_types` ADD COLUMN `layout` json DEFAULT NULL AFTER `description`;

-- ---------------------------------------------------------------------------
-- 2) A quote line's layout cells
--
--    NULL for a line written before the builder existed (there are none -- the
--    legacy lines were never imported) or for a line saved against a layout with
--    no extra columns. `quantity` and `unit_price` stay at their defaults: the
--    legacy quotes carry a price *phrase*, not a number to multiply out.
-- ---------------------------------------------------------------------------
ALTER TABLE `quote_items` ADD COLUMN `columns` json DEFAULT NULL AFTER `line_total`;

-- ---------------------------------------------------------------------------
-- 3) The quote document's own text areas
--
--    `document_heading`, `greeting` and `site_address` snapshot onto the quote at
--    save time, exactly like `main_body` and `terms_conditions`: editing the
--    templates never rewrites a quote that has already been sent.
-- ---------------------------------------------------------------------------
ALTER TABLE `quotes` ADD COLUMN `document_heading` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL AFTER `quote_name`;
ALTER TABLE `quotes` ADD COLUMN `greeting` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL AFTER `document_heading`;
ALTER TABLE `quotes` ADD COLUMN `site_address` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL AFTER `greeting`;
