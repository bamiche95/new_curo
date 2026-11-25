/**
 * Brevo's own vocabulary — event names and webhook scope — with no I/O and no imports.
 *
 * Two facts about Brevo shape this module:
 *
 * - **The same event has several spellings.** Creating a webhook asks for `hardBounce`
 *   (camelCase, see `POST /v3/webhooks`), while the payload that arrives later may say
 *   `hard_bounce`, and the transactional log says `hardBounce` again. Matching on the
 *   literal string would file an open but silently drop a hard bounce, so names are
 *   compared after stripping everything that is not a letter.
 * - **A webhook that is registered is not the same as a webhook that is wired up.** It
 *   can exist with the wrong URL or without the events that matter, and either mistake
 *   leaves the campaign page empty while Brevo reports nothing wrong.
 *
 * Kept free of `server-only` and of the database so it can be read, reasoned about and
 * executed on its own.
 */

/**
 * The marketing events this CRM subscribes to, in the spelling `POST /v3/webhooks`
 * expects. `sent` is deliberately absent: Brevo does not post it for a campaign, and the
 * send is already recorded when the campaign is handed over.
 */
export const MARKETING_WEBHOOK_EVENTS = [
  'delivered',
  'opened',
  'click',
  'hardBounce',
  'softBounce',
  'unsubscribed',
  'spam',
] as const;

/**
 * Brevo's spelling, reduced to letters and lower case: `hard_bounce`, `hardBounce` and
 * `HARD-BOUNCE` all become `hardbounce`.
 */
function eventKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z]/g, '');
}

/**
 * The names this CRM stores. They are the values `recipientUpdate` switches on, so
 * changing one here changes what a campaign page shows.
 */
const CANONICAL_EVENTS: Record<string, string> = {
  delivered: 'delivered',
  opened: 'opened',
  // Brevo reports a proxy open when an inbox scanner fetches the images. It is an open
  // as far as the statistics go, and folding it in keeps one column meaningful.
  uniqueopened: 'opened',
  proxyopen: 'opened',
  firstopening: 'opened',
  click: 'clicked',
  clicked: 'clicked',
  hardbounce: 'hard_bounced',
  softbounce: 'soft_bounced',
  unsubscribed: 'unsubscribed',
  unsubscribe: 'unsubscribed',
  spam: 'spam',
  markedasspam: 'spam',
  listaddition: 'list_addition',
  contactupdated: 'contact_updated',
  contactdeleted: 'contact_deleted',
};

/**
 * Brevo's event name as this CRM spells it, or `null` when the event is not ours.
 *
 * Returns `null` rather than a best guess: an event nobody acts on must be counted as
 * ignored, not written to a column that means something else.
 */
export function normaliseBrevoEvent(name: string | null | undefined): string | null {
  if (typeof name !== 'string') return null;
  const key = eventKey(name);
  if (!key) return null;
  return CANONICAL_EVENTS[key] ?? null;
}

/** Only the fields the standing check needs, so a full payload can be passed in. */
export type WebhookForStanding = {
  id: number;
  url?: string;
  events?: string[];
  type?: string;
};

export type WebhookStanding = {
  /**
   * `registered` means: right URL, and subscribed to every event that matters.
   * `pulled` means: this CRM is not reachable from the internet, so no webhook can
   * work — statistics are fetched from Brevo on a schedule instead, and there is
   * nothing left for an administrator to do.
   */
  state: 'registered' | 'missing' | 'mismatch' | 'pulled';
  /** What to do about it, in a sentence. `null` when the state is `registered`. */
  reason: string | null;
};

/** Trailing slashes and letter case in a URL are not differences a human cares about. */
export function webhookUrlKey(url: string | undefined): string {
  return String(url ?? '').trim().replace(/\/+$/, '').toLowerCase();
}

/**
 * Whether the webhook this CRM registered still points here, with the events that matter.
 *
 * The answers are deliberately distinct, because they need different actions:
 *
 * - `missing` — nothing was ever registered, or Brevo no longer has it. A setup step.
 * - `mismatch` — a webhook exists but its address or event list is not what this CRM
 *   needs. This is the state that looks fine from inside Brevo while the campaign page
 *   stays empty, so it must never be reported as `registered`.
 * - `registered` — right address, every event that matters subscribed.
 *
 * One webhook, not a list: Brevo cannot be asked what webhooks exist. `GET /v3/webhooks`
 * answers `400 document_not_found` on this account — it is routed to "get one webhook"
 * — so the id returned when this CRM created its webhook is stored, and that one is
 * fetched on its own.
 */
export function describeWebhookStanding(input: {
  expectedUrl: string;
  /** The webhook as Brevo returned it, or `null` when Brevo no longer has it. */
  webhook: WebhookForStanding | null;
  /**
   * Set when this CRM's own address cannot be resolved from the internet. A webhook is
   * then not a missing setup step but the wrong mechanism, and saying "register it"
   * would send somebody to repeat a step that can never work.
   */
  pullable?: boolean;
}): WebhookStanding {
  const expected = webhookUrlKey(input.expectedUrl);
  const webhook = input.webhook;

  if (!webhook && input.pullable) {
    return {
      state: 'pulled',
      reason:
        'This CRM is not reachable from the internet, so Brevo cannot post statistics to it. They are pulled from Brevo instead — the campaign page shows Brevo\'s own report, and a scheduled run folds the per-recipient detail in. No webhook is needed.',
    };
  }

  if (!webhook) {
    return {
      state: 'missing',
      reason:
        'No marketing webhook is registered for this CRM, so opens, clicks and bounces will not come back. Register it from this page.',
    };
  }

  const actualUrl = String(webhook.url ?? '').trim();
  if (webhookUrlKey(actualUrl) !== expected) {
    return {
      state: 'mismatch',
      reason: `The registered webhook posts to ${
        actualUrl || 'no address'
      }, not to this CRM, so campaign statistics are going somewhere else. Register it again from this page to move it.`,
    };
  }

  const subscribed = new Set((webhook.events ?? []).map(eventKey));
  const missing = MARKETING_WEBHOOK_EVENTS.filter((event) => !subscribed.has(eventKey(event)));

  if (missing.length > 0) {
    return {
      state: 'mismatch',
      reason: `The webhook is registered but is not subscribed to ${missing.join(
        ', '
      )}, so those events would be lost. Register it again from this page to replace the event list.`,
    };
  }

  return { state: 'registered', reason: null };
}
