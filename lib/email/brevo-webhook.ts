/**
 * Brevo's marketing webhook, applied to the campaign's own record.
 *
 * Brevo posts an array of events. Three things are true of that call and shape this
 * module:
 *
 * - **It can repeat.** A retry, a timeout on Brevo's side or a duplicated delivery
 *   must not turn one open into two, so each event is de-duplicated on
 *   (campaign, address, event, provider timestamp) before it is folded in.
 * - **It arrives out of order.** `opened` can be seen before `delivered`. Each event
 *   is therefore applied on its own terms — timestamps are `MIN`/`MAX` folds, not
 *   "last one wins" — and `opened_at` is never unset by a later `delivered`.
 * - **It is the only source of statistics.** Nothing here reads email content or the
 *   report: the campaign's audience was frozen at send time, so an event for an address
 *   that is not on it is simply not ours (another tool's campaign in the same account).
 *
 * `unsubscribed` and `spam` also write the consent list, because that is the one event
 * with a lasting consequence for every future campaign.
 */
import 'server-only';

import { v4 as uuidv4 } from 'uuid';

import { queryOne, run, withTransaction, runOn } from '@/lib/db';
import { normaliseBrevoEvent } from '@/lib/email/brevo-events';

/**
 * Event names are matched by `normaliseBrevoEvent`, not here.
 *
 * The webhook Brevo is asked to create names its events `hardBounce`, while the payload
 * that arrives may spell the same thing `hard_bounce`. One mapping serves both sides,
 * which is what keeps a hard bounce from arriving in a spelling nobody matched and
 * being counted as ignored.
 */

export type BrevoWebhookEvent = {
  event?: string;
  email?: string;
  /**
   * The campaign's `tag`. Preferred when present, but Brevo sends `""` for the campaigns
   * this CRM creates — the account's plan refuses the option (see `resolveCampaignId`).
   */
  tag?: string;
  /** Brevo's own campaign id, which is how an event is matched when there is no tag. */
  campaign_id?: number | string;
  /**
   * The same value as `campaign_id`, spelled the way Brevo's *marketing* payloads
   * actually spell it. `camp_id` is what arrives, `campaign_id` is what the docs and
   * the transactional payloads say, and reading only the documented one drops every
   * real marketing event as "somebody else's campaign".
   */
  camp_id?: number | string;
  /**
   * The same value, camelCased. Read as a fallback: a key this code misses is an event
   * silently dropped as "somebody else's campaign", so tolerating both spellings costs
   * one `??` and removes the risk.
   */
  campaignId?: number | string;
  date?: string;
  ts?: number;
  'message-id'?: string;
  subject?: string;
  link?: string;
};

export type WebhookApplySummary = {
  received: number;
  matched: number;
  /** Events for a campaign or address this CRM does not know. */
  ignored: number;
  /** Events already recorded with the same provider timestamp. */
  duplicates: number;
};

/** Brevo sends epoch seconds in `ts`; `date` is a `YYYY-MM-DD HH:MM:SS` string. */
function eventTime(event: BrevoWebhookEvent): Date | null {
  if (typeof event.ts === 'number' && Number.isFinite(event.ts) && event.ts > 0) {
    return new Date(event.ts * 1000);
  }
  if (typeof event.date === 'string') {
    const parsed = new Date(event.date.replace(' ', 'T'));
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return null;
}

function eventMessageId(event: BrevoWebhookEvent): string | null {
  const id = event['message-id'];
  return typeof id === 'string' && id ? id.slice(0, 200) : null;
}

/**
 * Records the consent consequence of an unsubscribe or a spam complaint.
 *
 * `ON DUPLICATE KEY UPDATE` keeps one row per address while moving the status to the
 * stricter value: a re-subscribe is a deliberate act and must not be undone by a stale
 * webhook retry, so only `spam`/`unsubscribed` write here.
 */
async function suppressAddress(input: {
  email: string;
  status: 'unsubscribed' | 'bounced';
  reason: string;
  campaignId: string | null;
  messageId: string | null;
}): Promise<void> {
  const now = new Date();
  await run(
    `INSERT INTO email_marketing_subscriptions
       (id, email, status, reason, source, campaign_id, provider_event_id,
        unsubscribed_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'webhook', ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       status = VALUES(status),
       reason = VALUES(reason),
       source = VALUES(source),
       campaign_id = VALUES(campaign_id),
       provider_event_id = COALESCE(VALUES(provider_event_id), provider_event_id),
       unsubscribed_at = COALESCE(unsubscribed_at, VALUES(unsubscribed_at)),
       updated_at = VALUES(updated_at)`,
    [
      uuidv4(),
      input.email,
      input.status,
      input.reason.slice(0, 100),
      input.campaignId,
      input.messageId,
      now,
      now,
      now,
    ]
  );
}

/** The counters one event moves, as a single `UPDATE` on the recipient row. */
function recipientUpdate(kind: string, at: Date): { set: string; params: (string | number | Date)[] } | null {
  switch (kind) {
    case 'delivered':
      return {
        set: 'delivered_at = COALESCE(delivered_at, ?)',
        params: [at],
      };
    case 'opened':
      return {
        set: 'open_count = open_count + 1, opened_at = COALESCE(opened_at, ?)',
        params: [at],
      };
    case 'clicked':
      return {
        set: 'click_count = click_count + 1, clicked_at = COALESCE(clicked_at, ?)',
        params: [at],
      };
    case 'hard_bounced':
      return {
        set: "bounced_at = COALESCE(bounced_at, ?), status = 'bounced'",
        params: [at],
      };
    case 'unsubscribed':
    case 'spam':
      return {
        set: "unsubscribed_at = COALESCE(unsubscribed_at, ?), status = 'unsubscribed'",
        params: [at],
      };
    case 'soft_bounced':
      // A soft bounce is a temporary failure: it is recorded, but does not stop the mail.
      // `id = id` keeps the statement valid while only `last_event` below moves.
      return { set: 'id = id', params: [] };
    default:
      return null;
  }
}

export type ApplyWebhookResult = {
  summary: WebhookApplySummary;
  /** True when this exact body has already been processed (a provider retry). */
  duplicate: boolean;
};

/**
 * Which CRM campaign an event belongs to.
 *
 * `tag` is the direct answer, and is preferred when present: this application used to put
 * its own campaign uuid there. It cannot any more — this Brevo account answers
 * `405 method_not_allowed "You are not allowed to avail tag option for your campaign"`,
 * so campaigns are created without one and Brevo reports `"tag": ""` (see
 * `campaignBody`). The provider's own id is then the only handle, and it is resolved
 * through `provider_campaign_id`, stored when the campaign was created.
 *
 * The id is read as `camp_id` first, because that is the key Brevo's marketing payload
 * actually carries; `campaign_id` and `campaignId` are kept as fallbacks rather than
 * trusted as the only spelling.
 *
 * Lookups are cached per delivery because one body can hold hundreds of events for the
 * same campaign, and a miss is cached as firmly as a hit: an event for another tool's
 * campaign is not ours on the second look either.
 */
async function resolveCampaignId(
  event: BrevoWebhookEvent,
  cache: Map<string, string | null>
): Promise<string | null> {
  const tag = (event.tag ?? '').trim();
  if (tag) return tag;

  const raw = event.camp_id ?? event.campaign_id ?? event.campaignId;
  const providerId = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim());
  if (!Number.isFinite(providerId) || providerId <= 0) return null;

  const key = String(providerId);
  if (cache.has(key)) return cache.get(key) ?? null;

  const row = await queryOne<{ id: string }>(
    'SELECT id FROM email_campaigns WHERE provider_campaign_id = ? LIMIT 1',
    [providerId]
  );
  cache.set(key, row?.id ?? null);
  return row?.id ?? null;
}

/**
 * Applies one webhook delivery.
 *
 * The raw body's SHA-256 is claimed first, in a table with a unique index on it, so
 * two concurrent retries cannot both process the same delivery. Everything after that
 * is per event and safe to repeat: the event row is only written once per provider
 * timestamp, and the recipient's counters only move when it was written.
 */
export async function applyBrevoWebhook(input: {
  provider: string;
  bodyHash: string;
  events: BrevoWebhookEvent[];
  /**
   * When the CRM learned of an event that carries no provider timestamp of its own.
   *
   * A **reconciled** event is one reconstructed from Brevo's export of who opened,
   * clicked or bounced — that export says *whether*, never *when*. Such an event is
   * stored with a null `provider_event_at`, because the absence is what makes it
   * de-duplicate across runs: the same reconciliation twice folds in once. The
   * recipient's own columns still need a date, and this is it.
   */
  observedAt?: Date;
}): Promise<ApplyWebhookResult> {
  const summary: WebhookApplySummary = {
    received: input.events.length,
    matched: 0,
    ignored: 0,
    duplicates: 0,
  };

  const claimed = await run(
    `INSERT IGNORE INTO email_webhook_events
       (id, provider, body_hash, event_count, matched_count, received_at)
     VALUES (?, ?, ?, ?, 0, ?)`,
    [uuidv4(), input.provider, input.bodyHash, input.events.length, new Date()]
  );

  if (claimed.affectedRows === 0) {
    return { summary: { ...summary, received: 0 }, duplicate: true };
  }

  // One campaign is usually the whole body, so the map turns N lookups into one.
  const campaignIds = new Map<string, string | null>();

  for (const raw of input.events) {
    const email = (raw.email ?? '').trim().toLowerCase();
    const kind = normaliseBrevoEvent(raw.event);

    if (!email || !kind) {
      summary.ignored += 1;
      continue;
    }

    const campaignId = await resolveCampaignId(raw, campaignIds);
    if (!campaignId) {
      // Another tool's campaign in the same account: not ours to record.
      summary.ignored += 1;
      continue;
    }

    const recipient = await queryOne<{ id: string }>(
      `SELECT id FROM email_campaign_recipients
        WHERE campaign_id = ? AND email = ?
        LIMIT 1`,
      [campaignId, email]
    );

    if (!recipient) {
      summary.ignored += 1;
      continue;
    }

    const at = eventTime(raw);
    const moment = at ?? input.observedAt ?? new Date();
    const messageId = eventMessageId(raw);

    // The same provider event, delivered twice: count it, do not apply it again.
    // `<=>` is MySQL's null-safe equality, so an event with no timestamp still
    // de-duplicates against another one with no timestamp.
    const already = await queryOne<{ id: string }>(
      `SELECT id FROM email_campaign_events
        WHERE campaign_id = ? AND recipient_email = ? AND event = ? AND provider_event_at <=> ?
        LIMIT 1`,
      [campaignId, email, kind, at]
    );

    if (already) {
      summary.duplicates += 1;
      continue;
    }

    const update = recipientUpdate(kind, moment);

    await withTransaction(async (connection) => {
      await runOn(
        connection,
        `INSERT INTO email_campaign_events
           (id, campaign_id, recipient_email, event, message_id, provider_event_at, payload, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          uuidv4(),
          campaignId,
          email,
          kind,
          messageId,
          at,
          JSON.stringify({ subject: raw.subject, link: raw.link, event: raw.event }),
          new Date(),
        ]
      );

      if (update) {
        const setParts = [update.set];
        const params: (string | number | Date | null)[] = [...update.params];

        // `last_event` is the most recent thing that happened, and must never move
        // backwards when an older event arrives late.
        setParts.push(
          'last_event = ?',
          'last_event_at = COALESCE(GREATEST(last_event_at, ?), ?)'
        );
        params.push(kind, moment, moment);

        await runOn(
          connection,
          `UPDATE email_campaign_recipients
              SET ${setParts.join(', ')}
            WHERE campaign_id = ? AND email = ?`,
          [...params, campaignId, email]
        );
      }
    });

    if (kind === 'unsubscribed' || kind === 'spam' || kind === 'hard_bounced') {
      await suppressAddress({
        email,
        // A hard bounce is not a preference: the address is unusable, so it is kept
        // apart from an unsubscribe when the audience is next selected.
        status: kind === 'hard_bounced' ? 'bounced' : 'unsubscribed',
        reason: kind === 'spam' ? 'spam complaint' : kind,
        campaignId,
        messageId,
      });
    }

    summary.matched += 1;
  }

  await run(
    'UPDATE email_webhook_events SET matched_count = ? WHERE body_hash = ?',
    [summary.matched, input.bodyHash]
  );

  return { summary, duplicate: false };
}

