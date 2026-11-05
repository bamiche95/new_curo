/**
 * The small writes that move a campaign through the send pipeline.
 *
 * Kept apart from `lib/data/campaigns.ts` (what a person reads and composes) because
 * these are the bookkeeping transitions of a running send: each one is a single
 * statement on one row, and each is written to be safe to repeat, so a resumed run
 * cannot corrupt the run that came before it.
 *
 * No authorisation happens here: the one entry point that calls these,
 * `lib/email/campaign-send.ts`, checks the session and the administrator gate once,
 * at the top, and these helpers deliberately do not re-read the request.
 */
import 'server-only';

import type { CampaignStatus } from '@/lib/campaign-status';
import { queryOne, queryRows, run } from '@/lib/db';

export type PipelineCampaign = {
  id: string;
  name: string;
  subject: string;
  preheader: string | null;
  htmlBody: string;
  textBody: string | null;
  status: CampaignStatus;
  providerListId: number | null;
  providerListName: string | null;
  providerCampaignId: number | null;
  sendableCount: number;
};

/** The fields a running send needs, without the joins a page's read performs. */
export async function loadPipelineCampaign(id: string): Promise<PipelineCampaign | null> {
  const row = await queryOne<{
    id: string;
    name: string;
    subject: string;
    preheader: string | null;
    html_body: string;
    text_body: string | null;
    status: string;
    provider_list_id: number | null;
    provider_list_name: string | null;
    provider_campaign_id: number | null;
    sendable_count: number;
  }>(
    `SELECT id, name, subject, preheader, html_body, text_body, status,
            provider_list_id, provider_list_name, provider_campaign_id, sendable_count
       FROM email_campaigns
      WHERE id = ?
      LIMIT 1`,
    [id]
  );

  if (!row) return null;

  return {
    id: row.id,
    name: row.name,
    subject: row.subject,
    preheader: row.preheader,
    htmlBody: row.html_body,
    textBody: row.text_body,
    status: row.status as CampaignStatus,
    providerListId: row.provider_list_id === null ? null : Number(row.provider_list_id),
    providerListName: row.provider_list_name,
    providerCampaignId: row.provider_campaign_id === null ? null : Number(row.provider_campaign_id),
    sendableCount: Number(row.sendable_count),
  };
}

/** Moves the campaign to a step. `stepStartedAt` marks when that step began. */
export async function setCampaignStep(
  id: string,
  status: CampaignStatus,
  extra: { failedReason?: string | null } = {}
): Promise<void> {
  const now = new Date();
  await run(
    `UPDATE email_campaigns
        SET status = ?, step_started_at = ?, failed_reason = ?, updated_at = ?
      WHERE id = ?`,
    [status, now, extra.failedReason ?? null, now, id]
  );
}

/** Records the provider list a campaign imported into, and when it may be pruned. */
export async function setCampaignList(input: {
  id: string;
  listId: number;
  listName: string;
  expiresAt: Date;
}): Promise<void> {
  await run(
    `UPDATE email_campaigns
        SET provider_list_id = ?, provider_list_name = ?, list_expires_at = ?,
            list_pruned_at = NULL, updated_at = ?
      WHERE id = ?`,
    [input.listId, input.listName, input.expiresAt, new Date(), input.id]
  );
}

/** Records the campaign the provider created, so a resume updates it rather than duplicating it. */
export async function setCampaignProviderId(id: string, providerCampaignId: number): Promise<void> {
  await run(
    'UPDATE email_campaigns SET provider_campaign_id = ?, updated_at = ? WHERE id = ?',
    [providerCampaignId, new Date(), id]
  );
}

/** Notes that the provider list has been deleted — the list id is kept as history. */
export async function markListPruned(id: string): Promise<void> {
  const now = new Date();
  await run('UPDATE email_campaigns SET list_pruned_at = ?, updated_at = ? WHERE id = ?', [
    now,
    now,
    id,
  ]);
}

/** Marks the send as done: the provider accepted it, so the mail is out. */
export async function markCampaignSent(id: string): Promise<void> {
  const now = new Date();
  await run(
    `UPDATE email_campaigns
        SET status = 'sent', sent_at = ?, failed_reason = NULL, updated_at = ?
      WHERE id = ?`,
    [now, now, id]
  );
  // Every address that was queued is now "sent"; delivery events refine this later
  // (`delivered_at`, `opened_at`, …) without this status ever moving backwards.
  await run(
    `UPDATE email_campaign_recipients
        SET status = 'sent', last_event = COALESCE(last_event, 'sent'), last_event_at = ?
      WHERE campaign_id = ? AND status = 'queued'`,
    [now, id]
  );
}

/** One queued address, as the import needs it. */
export type QueuedRecipient = {
  email: string;
  name: string | null;
  customerId: string | null;
  contactId: string | null;
};

/** Every address that would be mailed, in a stable order. */
export async function listQueuedRecipients(campaignId: string): Promise<QueuedRecipient[]> {
  const rows = await queryRows<{
    email: string;
    name: string | null;
    customer_id: string | null;
    contact_id: string | null;
  }>(
    `SELECT email, name, customer_id, contact_id
       FROM email_campaign_recipients
      WHERE campaign_id = ? AND status = 'queued'
      ORDER BY email ASC`,
    [campaignId]
  );

  return rows.map((row) => ({
    email: row.email,
    name: row.name,
    customerId: row.customer_id,
    contactId: row.contact_id,
  }));
}

/** Campaigns whose provider list is past its retention date and has not been pruned. */
export async function listExpiredCampaignLists(
  limit = 5
): Promise<{ id: string; listId: number }[]> {
  const rows = await queryRows<{ id: string; provider_list_id: number }>(
    `SELECT id, provider_list_id
       FROM email_campaigns
      WHERE provider_list_id IS NOT NULL
        AND list_pruned_at IS NULL
        AND list_expires_at IS NOT NULL
        AND list_expires_at <= ?
        AND status IN ('sent', 'cancelled', 'failed')
      ORDER BY list_expires_at ASC
      LIMIT ?`,
    [new Date(), Math.min(Math.max(1, limit), 50)]
  );

  return rows.map((row) => ({ id: row.id, listId: Number(row.provider_list_id) }));
}
