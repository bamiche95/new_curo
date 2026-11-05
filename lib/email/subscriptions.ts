/**
 * The consent list, and the public page that writes to it.
 *
 * An unsubscribe is the one thing an anonymous visitor may do, so this module is
 * deliberately session-free — but it is *not* unauthenticated in the sense that
 * matters: it does not read customer data, and it can only ever set one address to
 * `unsubscribed`. What it cannot do is reveal whether an address is a customer.
 *
 * The campaign footer links here with the address in the URL
 * (`/unsubscribe?e=…`, filled in by Brevo's merge tag). The address is shown back and
 * a button confirms it, rather than unsubscribing on the GET: mail scanners and link
 * previews fetch every URL in a message, and a single-click GET would quietly remove
 * people who never clicked anything.
 */
import 'server-only';

import { v4 as uuidv4 } from 'uuid';

import { queryOne, run } from '@/lib/db';

export type SubscriptionStatus = 'subscribed' | 'unsubscribed' | 'bounced';

export type SubscriptionInfo = {
  email: string;
  status: SubscriptionStatus;
  unsubscribedAt: Date | null;
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Normalised the same way the audience and the webhook normalise an address. */
export function normaliseEmail(value: string | null | undefined): string | null {
  const email = String(value ?? '').trim().toLowerCase();
  // A merge tag that did not resolve (`{{ contact.email }}`) is not an address.
  if (!EMAIL_PATTERN.test(email) || email.includes('{{')) return null;
  return email;
}

/** What is recorded about one address, or `null` when it has never decided. */
export async function getSubscription(email: string): Promise<SubscriptionInfo | null> {
  const normalised = normaliseEmail(email);
  if (!normalised) return null;

  const row = await queryOne<{ email: string; status: string; unsubscribed_at: Date | null }>(
    'SELECT email, status, unsubscribed_at FROM email_marketing_subscriptions WHERE email = ? LIMIT 1',
    [normalised]
  );

  if (!row) return null;

  const status: SubscriptionStatus =
    row.status === 'bounced' ? 'bounced' : row.status === 'unsubscribed' ? 'unsubscribed' : 'subscribed';

  return { email: row.email, status, unsubscribedAt: row.unsubscribed_at };
}

/**
 * Records an unsubscribe.
 *
 * `ON DUPLICATE KEY UPDATE` keeps the row unique per address; `source` says how it was
 * decided (`page` here, `webhook` from Brevo, `crm` when someone is suppressed by hand).
 * The status is only ever moved *to* `unsubscribed` — an address marked as a hard
 * bounce stays a bounce, because a bounce is a fact about the mailbox and an
 * unsubscribe is a fact about the person.
 */
export async function unsubscribeAddress(input: {
  email: string;
  source?: 'page' | 'crm' | 'webhook';
  reason?: string;
}): Promise<{ ok: true; email: string } | { ok: false; error: string }> {
  const email = normaliseEmail(input.email);
  if (!email) return { ok: false, error: 'That does not look like an email address.' };

  const now = new Date();
  await run(
    `INSERT INTO email_marketing_subscriptions
       (id, email, status, reason, source, unsubscribed_at, created_at, updated_at)
     VALUES (?, ?, 'unsubscribed', ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       status = 'unsubscribed',
       reason = VALUES(reason),
       source = VALUES(source),
       unsubscribed_at = COALESCE(unsubscribed_at, VALUES(unsubscribed_at)),
       updated_at = VALUES(updated_at)`,
    [uuidv4(), email, (input.reason ?? 'link').slice(0, 100), input.source ?? 'page', now, now, now]
  );

  return { ok: true, email };
}

/**
 * Puts an address back on the list.
 *
 * Only ever reached from inside the CRM (a person asking to be mailed again), never
 * from the public page: consent has to be given deliberately, and a link that could
 * re-subscribe someone would be worse than one that could remove them.
 */
export async function resubscribeAddress(
  email: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const normalised = normaliseEmail(email);
  if (!normalised) return { ok: false, error: 'That does not look like an email address.' };

  const now = new Date();
  await run(
    `INSERT INTO email_marketing_subscriptions
       (id, email, status, source, resubscribed_at, created_at, updated_at)
     VALUES (?, ?, 'subscribed', 'crm', ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       status = 'subscribed',
       reason = NULL,
       resubscribed_at = VALUES(resubscribed_at),
       updated_at = VALUES(updated_at)`,
    [uuidv4(), normalised, now, now, now]
  );

  return { ok: true };
}
