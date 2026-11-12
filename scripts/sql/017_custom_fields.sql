-- 017_custom_fields.sql
--
-- Administrator-defined fields on customers, contacts and quotes.
--
-- WHY THREE TABLES AND NOT THREE ALTERED ONES
--
-- The obvious shape — one column per field, added at runtime — was rejected: every new
-- field would be an `ALTER TABLE` on a live table (a metadata lock on `quotes`, which is
-- 29 columns and read by almost every screen), the columns would be invisible to the code
-- until a deploy anyway, and removing a field would destroy data silently. One JSON blob
-- per record was rejected for the mirror-image reason: nothing to index, so the list
-- filters and the report builder would each end up scanning every row.
--
-- What is here instead is the classic EAV split, with the one concession that makes it
-- fast enough to filter and sort on: the value is stored in four typed columns and only
-- one of them is filled per row. Text, picklists and multiselects land in `value_text`,
-- numbers in `value_number`, dates in `value_date` and checkboxes in `value_bool`, so a
-- range filter or an ORDER BY is a plain index scan on the right column rather than a
-- cast of everything.
--
--   * `custom_fields` — the definitions: one row per field, per entity.
--   * `custom_field_options` — the choices of a picklist/multiselect, so renaming a
--     choice never rewrites the records that hold it (records store the option id).
--   * `custom_field_values` — one row per (field, record) for values that are set. A
--     cleared field is DELETED rather than stored blank, so "not set" has one
--     representation and the value table stays as small as the data really is.
--
-- `entity` is copied onto every value row even though the field already carries it: the
-- queries that matter are "all custom values of these 25 customers", which needs
-- (entity, entity_id) as one prefix, and joining up to the definition table to find the
-- entity would defeat the index. The pair is written together and never changes.
--
-- `field_key` is the stable, URL- and form-safe name (`cf_<key>`), and `label` is what people
-- read and may be renamed at any time. Keys are unique per entity, not globally, so a
-- customer and a quote can each have a `region` field without colliding.

CREATE TABLE IF NOT EXISTS `custom_fields` (
  `id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `entity` varchar(20) COLLATE utf8mb4_unicode_ci NOT NULL,
  `field_key` varchar(50) COLLATE utf8mb4_unicode_ci NOT NULL,
  `label` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL,
  `section` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `field_type` varchar(20) COLLATE utf8mb4_unicode_ci NOT NULL,
  `help_text` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `placeholder` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `default_value` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `max_length` int DEFAULT NULL,
  `min_value` decimal(18,4) DEFAULT NULL,
  `max_value` decimal(18,4) DEFAULT NULL,
  `is_required` tinyint(1) NOT NULL DEFAULT '0',
  `show_in_list` tinyint(1) NOT NULL DEFAULT '0',
  `is_active` tinyint(1) NOT NULL DEFAULT '1',
  `sort_order` int NOT NULL DEFAULT '0',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `created_by` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `updated_at` datetime DEFAULT NULL,
  `updated_by` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_custom_fields_key` (`entity`,`field_key`),
  KEY `custom_fields_order` (`entity`,`sort_order`),
  CONSTRAINT `fk_custom_fields_created_by` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `fk_custom_fields_updated_by` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `custom_field_options` (
  `id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `field_id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `name` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL,
  `colour` varchar(7) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `is_active` tinyint(1) NOT NULL DEFAULT '1',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_custom_field_options_name` (`field_id`,`name`),
  KEY `custom_field_options_order` (`field_id`,`sort_order`),
  CONSTRAINT `fk_custom_field_options_field` FOREIGN KEY (`field_id`) REFERENCES `custom_fields` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `custom_field_values` (
  `id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `field_id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `entity` varchar(20) COLLATE utf8mb4_unicode_ci NOT NULL,
  `entity_id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `value_text` mediumtext COLLATE utf8mb4_unicode_ci,
  `value_number` decimal(18,4) DEFAULT NULL,
  `value_date` date DEFAULT NULL,
  `value_bool` tinyint(1) DEFAULT NULL,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `updated_by` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_custom_field_values_record` (`field_id`,`entity_id`),
  KEY `custom_field_values_entity` (`entity`,`entity_id`),
  KEY `custom_field_values_text` (`field_id`,`value_text`(191)),
  KEY `custom_field_values_number` (`field_id`,`value_number`),
  KEY `custom_field_values_date` (`field_id`,`value_date`),
  CONSTRAINT `fk_custom_field_values_field` FOREIGN KEY (`field_id`) REFERENCES `custom_fields` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_custom_field_values_updated_by` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
