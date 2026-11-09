-- 016_mail_push.sql
--
-- What turns "the bell works while a tab is open" into "the phone buzzes while the CRM is shut".
--
-- WHY THIS NEEDS A PUSH SERVICE
--
-- Everything before this feature is a *pull*: a screen asks the database what it holds. A browser
-- that is not on a page cannot ask anything, and there is no socket to the server to wake it up.
-- Web Push is the only mechanism that reaches a closed browser, and it is not peer-to-peer -- the
-- browser hands the push service (FCM, Mozilla, Apple) a subscription that names *it*, and the
-- server POSTs an encrypted blob to that service. Which is why the two tables below exist and why
-- neither of them is a message queue this application owns.
--
-- `mail_push_subscriptions` -- ONE ROW PER BROWSER PROFILE, NOT PER PERSON
--
-- A subscription is minted by the browser and is bound to the origin (https://crm.recman.com) and
-- to the profile that was running. It is not "Peter's phone": it is "this profile on this device",
-- and a push subscription dies with the profile -- Incognito, a roaming profile that is wiped at
-- logoff, a browser profile somebody deleted.
--
--   * `endpoint` -- the URL the push service gave the browser. It is the identity of the
--     subscription, and the only value that can be used to *remove* it.
--   * `endpoint_hash` -- SHA-256 of that URL, hex. The unique key. A hashed 64-character column
--     rather than an index on a 300-character URL: the constraint is then exact rather than
--     "unique up to the index prefix limit", and the lookup that runs on every page load is on a
--     small, fixed-width key.
--   * `user_id` -- the person who is signed in on that profile *now*. This is what makes a shared
--     PC survivable: the browser answers "which subscriptions?" and the database answers "give
--     each one to whoever is sitting at it". A sign-in claims the profile's subscription (the row
--     is re-pointed), and turning alerts off deletes it, so the previous user's mail cannot arrive
--     on somebody else's screen.
--   * `p256dh` and `auth` -- the browser's public key and auth secret for payload encryption. The
--     server encrypts with them and can never read what it sent.
--   * `is_active` -- 0 once the push service has said the subscription is gone (404 or 410). The
--     subscription is kept rather than deleted: a browser that reports a temporary failure and
--     then works again is common, and a row that was deleted cannot come back.
--   * `failure_count`, `last_success_at`, `last_seen_at` -- the health of one subscription. A row
--     that has not been seen for a month belongs to a profile nobody uses any more, and
--     `last_seen_at` is refreshed for free by the bell's poll, so no separate heartbeat is needed.
--
-- `mail_notifications` -- ONE ROW PER (MESSAGE, PERSON)
--
-- The outbox. Both the listener and the fifteen-minute task can discover the same message, and
-- both must be able to record it without sending it twice, which is what the unique key does: the
-- writer uses `INSERT IGNORE` and the loser of that race simply inserts nothing.
--
--   * The envelope is *copied* into the row (`from_name`, `from_email`, `subject`, `internal_at`,
--     `href`) and not read back through a join. A notification is a record of what was announced;
--     if the message is later deleted in Outlook, or the mirror prunes it, what was sent is still
--     what was sent.
--   * `queued_at` is when the CRM decided to tell somebody, `sent_at` when the push service
--     accepted it, and `failed_at`/`error` when it did not. A row with `sent_at IS NULL AND
--     failed_at IS NULL` is a notification nobody has tried to deliver yet -- which is also the
--     retry set.
--   * `href` carries a path (`/mail?mailbox=…&message=…`) because the browser that clicks it may
--     not be the browser that queued it, and the service worker has no session of its own to
--     derive one from.

CREATE TABLE IF NOT EXISTS `mail_push_subscriptions` (
  `id` varchar(36) NOT NULL,
  `user_id` varchar(36) NOT NULL,
  `endpoint_hash` char(64) NOT NULL,
  `endpoint` varchar(500) NOT NULL,
  `p256dh` varchar(255) NOT NULL,
  `auth` varchar(64) NOT NULL,
  `user_agent` varchar(255) NULL,
  `is_active` tinyint(1) NOT NULL DEFAULT 1,
  `failure_count` int unsigned NOT NULL DEFAULT 0,
  `last_seen_at` datetime NOT NULL,
  `last_success_at` datetime NULL,
  `created_at` datetime NOT NULL,
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `mail_push_subscriptions_endpoint` (`endpoint_hash`),
  KEY `mail_push_subscriptions_user` (`user_id`, `is_active`),
  KEY `mail_push_subscriptions_seen` (`is_active`, `last_seen_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `mail_notifications` (
  `id` varchar(36) NOT NULL,
  `mail_message_id` varchar(36) NOT NULL,
  `user_id` varchar(36) NOT NULL,
  `mailbox_id` varchar(36) NOT NULL,
  `from_name` varchar(255) NULL,
  `from_email` varchar(320) NULL,
  `subject` varchar(998) NULL,
  `internal_at` datetime NULL,
  `href` varchar(500) NOT NULL,
  `queued_at` datetime NOT NULL,
  `attempts` int unsigned NOT NULL DEFAULT 0,
  `sent_at` datetime NULL,
  `failed_at` datetime NULL,
  `error` varchar(500) NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `mail_notifications_message_user` (`mail_message_id`, `user_id`),
  KEY `mail_notifications_queue` (`sent_at`, `queued_at`),
  KEY `mail_notifications_user` (`user_id`, `queued_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
