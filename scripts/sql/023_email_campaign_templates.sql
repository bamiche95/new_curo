-- Reusable email content (lib/data/campaign-templates.ts).
--
-- A template is content only: a name, a subject, a preheader, the HTML body and the
-- author's plain-text wording. A campaign is that content *plus* an audience, a status
-- and a trail of delivery events, which is why a template is not an `email_campaigns`
-- row with an empty report: the campaign list, the send steps and the webhook all read
-- every row of that table as a mailing that is going somewhere.
--
-- The table is shared rather than personal. This is one small sales team writing the
-- same handful of mails, so `created_by` records who wrote a template, not who may read
-- it. Every signed-in user sees the list, and only an administrator composes one — which
-- is the same line campaigns already draw.
--
-- The name is UNIQUE (and the collation is case-insensitive, so "Spring offer" and
-- "spring offer" are the same name): templates are chosen by name in the composer's
-- picker, and two identical entries there would be indistinguishable.
CREATE TABLE IF NOT EXISTS `email_campaign_templates` (
  `id` varchar(36) NOT NULL,
  `name` varchar(150) NOT NULL,
  `subject` varchar(200) NOT NULL,
  `preheader` varchar(200) NULL,
  `html_body` mediumtext NOT NULL,
  `text_body` mediumtext NULL,
  `created_by` varchar(36) NOT NULL,
  `created_at` datetime NOT NULL,
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `email_campaign_templates_name` (`name`),
  KEY `email_campaign_templates_updated` (`updated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
