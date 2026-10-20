-- Per-user customer visibility, and a trail of the administrators who change it.
--
-- The app is open by default: every signed-in user sees every customer, contact and
-- quote, whoever owns or created it. `users.can_view_all_customers = 1` is exactly
-- that behaviour, and it is the default for every existing and future account, so
-- applying this migration changes nobody's experience.
--
-- An administrator can set one account to 0 from /settings/access. That account then
-- sees only the customers assigned to it personally, plus the customers assigned to a
-- group it belongs to (`assignment_group_members`). Contacts and quotes follow their
-- customer, so a hidden customer cannot be reached through a sidebar tab. Administrators
-- are always unrestricted, whatever the column says.
ALTER TABLE `users` ADD COLUMN `can_view_all_customers` tinyint(1) NOT NULL DEFAULT '1';

-- One row per change made on /settings/access, so "who narrowed this account, and
-- when" outlives the next change. `actor_name` is snapshotted because an account can
-- be deleted and its trail should still read.
CREATE TABLE IF NOT EXISTS `user_access_changes` (
  `id` varchar(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `user_id` varchar(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `previous_scope` varchar(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `next_scope` varchar(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `actor_id` varchar(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `actor_name` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `changed_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_user_access_changes_user` (`user_id`,`changed_at`),
  CONSTRAINT `fk_access_change_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_access_change_actor` FOREIGN KEY (`actor_id`) REFERENCES `users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
