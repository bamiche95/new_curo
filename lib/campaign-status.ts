/**
 * The campaign lifecycle, as labels and colours.
 *
 * Free of database and `server-only` imports: the pill on a list row, the composer's
 * status line and the server's transition checks all read the same list, so a new
 * state cannot appear in one place and be unknown in another.
 *
 * The pipeline is resumable, and each state says which step has finished:
 *
 * ```
 * draft → preparing → importing → ready → created → sending → sent
 *                                    ↘ failed / cancelled
 * ```
 *
 * - `preparing` — the audience has been selected and frozen into the recipients table;
 * - `importing` — a Brevo list exists and the addresses are being pushed into it;
 * - `ready` — every sendable address is in the list, and nothing has been sent;
 * - `created` — Brevo holds the campaign (so it can be seen in Brevo before the send);
 * - `sending` — `sendNow` has been accepted;
 * - `sent` — Brevo accepted the campaign. Opens, clicks and bounces arrive later, by
 *   webhook, and never change this status.
 *
 * A run that fails at any step records `failed` with the reason and can be resumed
 * from the step it reached; `cancelled` is what an administrator chooses, and a
 * cancelled campaign never reaches Brevo again.
 */

export const CAMPAIGN_STATUSES = [
  'draft',
  'preparing',
  'importing',
  'ready',
  'created',
  'sending',
  'sent',
  'failed',
  'cancelled',
] as const;

export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export function isCampaignStatus(value: unknown): value is CampaignStatus {
  return typeof value === 'string' && (CAMPAIGN_STATUSES as readonly string[]).includes(value);
}

export const CAMPAIGN_STATUS_LABELS: Record<CampaignStatus, string> = {
  draft: 'Draft',
  preparing: 'Preparing audience',
  importing: 'Importing contacts',
  ready: 'Ready to send',
  created: 'Created in Brevo',
  sending: 'Sending',
  sent: 'Sent',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

export const CAMPAIGN_STATUS_TONES: Record<
  CampaignStatus,
  'neutral' | 'positive' | 'warning' | 'danger'
> = {
  draft: 'neutral',
  preparing: 'warning',
  importing: 'warning',
  ready: 'warning',
  created: 'warning',
  sending: 'warning',
  sent: 'positive',
  failed: 'danger',
  cancelled: 'neutral',
};

/** A status nobody can resume past: the campaign is finished with, one way or another. */
export function isFinalCampaignStatus(status: CampaignStatus): boolean {
  return status === 'sent' || status === 'cancelled';
}

/** Whether the composer may still change the mail (only before anything reaches Brevo). */
export function isEditableCampaignStatus(status: CampaignStatus): boolean {
  return status === 'draft' || status === 'failed';
}

/** Whether the campaign has work left that a resume could finish. */
export function isResumableCampaignStatus(status: CampaignStatus): boolean {
  return status === 'preparing' || status === 'importing' || status === 'ready' || status === 'created';
}
