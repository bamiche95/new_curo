-- Indexes behind the duplicate lookup (lib/data/customer-duplicates.ts).
--
-- The create form's live check asks for customers whose name contains every word of the
-- typed name, and the duplicates screen is ordered by name, so an index on name helps
-- both. It is deliberately NOT unique: the Vtiger import produced real same-name accounts
-- at different postcodes (61 groups at the last count), and a unique key would have
-- refused them.
ALTER TABLE `customers` ADD KEY `idx_customers_name` (`name`);

-- The same check also matches an exact email address. The column collation is
-- utf8mb4_unicode_ci, so that equality is already case-insensitive — the index only
-- stops it scanning the table.
ALTER TABLE `customers` ADD KEY `idx_customers_email` (`email`);
