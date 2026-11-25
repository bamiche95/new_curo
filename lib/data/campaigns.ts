/**
 * Campaigns: what was sent, to whom, and what happened afterwards.
 *
 * The table is a record of an outbound mailing, so two things are treated as facts
 * rather than as views:
 *
 * - **The audience is frozen.** `email_campaign_recipients` is written once, from the
 *   report the campaign was composed against, when the send starts. Editing that
 *   report afterwards cannot change who was mailed, and the history a customer's page
 *   shows is the history of what actually happened.
 * - **Statistics are events, not counters.** Opens, clicks and bounces arrive by
 *   webhook and are written to `email_campaign_events` *and* folded onto the recipient
 *   row, so a repeated delivery can never double a count (see
 *   `lib/email/brevo-webhook.ts`).
 *
 * Reads are for every signed-in user; the writes that reach Brevo are administrator
 * only, re-checked here because a Server Action is a public endpoint.
 */
import 'server-only';

import { v4 as uuidv4 } from 'uuid';

import { verifySession } from '@/lib/auth/dal';
import { isCampaignStatus, type CampaignStatus } from '@/lib/campaign-status';
import { customerScopeOf } from '@/lib/customer-scope';
import { listAllCustomFields } from '@/lib/data/custom-fields';
import type { PagedResult } from '@/lib/data/types';
import { loadEmailProviderSettings } from '@/lib/data/email-settings';
import { queryOne, queryRows, run, runOn, withTransaction } from '@/lib/db';
import { customReportFields } from '@/lib/report-custom-fields';
import {
  parseReportQuery,
  restrictReportState,
  type ReportQueryState,
} from '@/lib/report-query';
import {
  buildReportRecipients,
  MAX_CAMPAIGN_RECIPIENTS,
  type BuiltRecipients,
  type ReportRecipientRow,
} from '@/lib/report-sql';

export { MAX_CAMPAIGN_RECIPIENTS };

/** The report a campaign was composed against, stored as its query string. */
export type CampaignReport = {
  /** The `/reports` query string, so the composer can be reopened exactly. */
  query: string;
  /** The report's own name at composition time (`Customers by Town report`). */
  name: string;
  /** The report's base module. */
  base: string;
  /** How many rows the report had when the campaign was composed. */
  rows: number;
};

export type CampaignRow = {
  id: string;
  name: string;
  subject: string;
  status: CampaignStatus;
  recipientCount: number;
  sendableCount: number;
  skippedCount: number;
  providerCampaignId: number | null;
  reportName: string | null;
  createdByName: string | null;
  createdAt: Date;
  sentAt: Date | null;
  updatedAt: Date;
};

export type CampaignDetail = CampaignRow & {
  preheader: string | null;
  htmlBody: string;
  textBody: string | null;
  report: CampaignReport | null;
  providerListId: number | null;
  providerListName: string | null;
  failedReason: string | null;
  stepStartedAt: Date | null;
  listExpiresAt: Date | null;
  listPrunedAt: Date | null;
  scheduledFor: Date | null;
  createdBy: string;
};

export type CampaignRecipientRow = {
  id: string;
  email: string;
  name: string | null;
  customerId: string | null;
  contactId: string | null;
  status: string;
  skipReason: string | null;
  lastEvent: string | null;
  lastEventAt: Date | null;
  openCount: number;
  clickCount: number;
  bouncedAt: Date | null;
};

export type CampaignEventRow = {
  id: string;
  event: string;
  email: string;
  at: Date;
};

type RawCampaign = {
  id: string;
  name: string;
  subject: string;
  status: string;
  recipient_count: number;
  sendable_count: number;
  skipped_count: number;
  provider_campaign_id: number | null;
  report_name: string | null;
  created_by_name: string | null;
  created_at: Date;
  sent_at: Date | null;
  updated_at: Date;
};

type RawCampaignDetail = RawCampaign & {
  preheader: string | null;
  html_body: string;
  text_body: string | null;
  report_config: unknown;
  provider_list_id: number | null;
  provider_list_name: string | null;
  failed_reason: string | null;
  step_started_at: Date | null;
  list_expires_at: Date | null;
  list_pruned_at: Date | null;
  scheduled_for: Date | null;
  created_by: string;
};

const CAMPAIGN_COLUMNS = `c.id, c.name, c.subject, c.status, c.recipient_count, c.sendable_count,
       c.skipped_count, c.provider_campaign_id, c.report_name,
       c.created_at, c.sent_at, c.updated_at, u.name AS created_by_name`;

const CAMPAIGN_FROM = `FROM email_campaigns c
    LEFT JOIN users u ON u.id = c.created_by`;

/** A stored JSON column arrives parsed from mysql2, or as text from an older client. */
function jsonValue(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** The report a campaign was composed against, tolerating a config we no longer read. */
function toCampaignReport(value: unknown): CampaignReport | null {
  const parsed = jsonValue(value) as Partial<CampaignReport> | null;
  if (!parsed || typeof parsed.query !== 'string') return null;
  return {
    query: parsed.query,
    name: typeof parsed.name === 'string' ? parsed.name : 'Report',
    base: typeof parsed.base === 'string' ? parsed.base : 'customers',
    rows: Number(parsed.rows ?? 0),
  };
}

function toCampaignRow(row: RawCampaign): CampaignRow {
  return {
    id: row.id,
    name: row.name,
    subject: row.subject,
    status: isCampaignStatus(row.status) ? row.status : 'draft',
    recipientCount: Number(row.recipient_count),
    sendableCount: Number(row.sendable_count),
    skippedCount: Number(row.skipped_count),
    providerCampaignId: row.provider_campaign_id === null ? null : Number(row.provider_campaign_id),
    reportName: row.report_name,
    createdByName: row.created_by_name,
    createdAt: row.created_at,
    sentAt: row.sent_at,
    updatedAt: row.updated_at,
  };
}

/** One page of campaigns, newest first — the whole history is worth keeping visible. */
export async function listCampaigns(input: {
  page?: number;
  size?: number;
  status?: CampaignStatus | null;
}): Promise<PagedResult<CampaignRow>> {
  await verifySession();

  const size = Math.min(Math.max(1, input.size ?? 25), 100);
  const status = input.status ?? null;
  const where = status ? 'WHERE c.status = ?' : '';
  const params = status ? [status] : [];

  const countRow = await queryOne<{ total: number }>(
    `SELECT COUNT(*) AS total ${CAMPAIGN_FROM} ${where}`,
    params
  );
  const total = Number(countRow?.total ?? 0);
  const pageCount = Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(1, input.page ?? 1), pageCount);

  const rows = await queryRows<RawCampaign>(
    `SELECT ${CAMPAIGN_COLUMNS}
       ${CAMPAIGN_FROM}
       ${where}
      ORDER BY c.created_at DESC, c.id ASC
      LIMIT ? OFFSET ?`,
    [...params, size, (page - 1) * size]
  );

  return { rows: rows.map(toCampaignRow), total, page, pageCount };
}

/** One campaign in full, or `null`. */
export async function getCampaign(id: string): Promise<CampaignDetail | null> {
  await verifySession();

  const row = await queryOne<RawCampaignDetail>(
    `SELECT ${CAMPAIGN_COLUMNS},
            c.preheader, c.html_body, c.text_body, c.report_config,
            c.provider_list_id, c.provider_list_name, c.failed_reason,
            c.step_started_at, c.list_expires_at, c.list_pruned_at, c.scheduled_for,
            c.created_by
       ${CAMPAIGN_FROM}
      WHERE c.id = ?
      LIMIT 1`,
    [id]
  );

  if (!row) return null;

  return {
    ...toCampaignRow(row),
    preheader: row.preheader,
    htmlBody: row.html_body,
    textBody: row.text_body,
    report: toCampaignReport(row.report_config),
    providerListId: row.provider_list_id === null ? null : Number(row.provider_list_id),
    providerListName: row.provider_list_name,
    failedReason: row.failed_reason,
    stepStartedAt: row.step_started_at,
    listExpiresAt: row.list_expires_at,
    listPrunedAt: row.list_pruned_at,
    scheduledFor: row.scheduled_for,
    createdBy: row.created_by,
  };
}

export type CampaignWriteResult = { ok: true; id: string } | { ok: false; error: string };

export type CampaignContentInput = {
  name: string;
  subject: string;
  preheader?: string;
  htmlBody: string;
  textBody?: string;
  report: CampaignReport;
};

/**
 * Who may compose and send.
 *
 * A campaign leaves the building and cannot be recalled, so it is an administrator's
 * decision — the same line this app already draws for its destructive screens. Every
 * other signed-in user can still read the campaign list and a customer's history,
 * which is what an account manager actually needs.
 */
async function requireCampaignAuthor(): Promise<
  { ok: true; userId: string } | { ok: false; error: string }
> {
  const user = await verifySession();
  if (!user.isAdmin) {
    return { ok: false, error: 'Only an administrator can compose or send campaigns.' };
  }
  return { ok: true, userId: user.id };
}

const MAX_HTML_LENGTH = 300_000;
const MAX_QUERY_LENGTH = 4_000;

/** The mail's own shape, checked once so create and update cannot disagree. */
function readContent(
  input: CampaignContentInput
): { ok: true; value: CampaignContentInput } | { ok: false; error: string } {
  const name = String(input.name ?? '').trim();
  const subject = String(input.subject ?? '').trim();
  const preheader = String(input.preheader ?? '').trim();
  const htmlBody = String(input.htmlBody ?? '');
  const textBody = String(input.textBody ?? '').trim();

  if (!name) return { ok: false, error: 'A campaign name is required.' };
  if (name.length > 150) return { ok: false, error: 'Campaign names are limited to 150 characters.' };
  if (!subject) return { ok: false, error: 'A subject line is required.' };
  if (subject.length > 200) {
    return { ok: false, error: 'Subject lines are limited to 200 characters.' };
  }
  if (!htmlBody.trim()) return { ok: false, error: 'The email body cannot be empty.' };
  if (htmlBody.length > MAX_HTML_LENGTH) {
    return { ok: false, error: 'That email body is too large to store.' };
  }
  if (!input.report || typeof input.report.query !== 'string' || !input.report.query) {
    return { ok: false, error: 'This campaign has no report behind it, so it has no audience.' };
  }
  if (input.report.query.length > MAX_QUERY_LENGTH) {
    return { ok: false, error: 'That report is too complex to store with a campaign.' };
  }

  return {
    ok: true,
    value: {
      name,
      subject,
      preheader: preheader || undefined,
      htmlBody,
      textBody: textBody || undefined,
      report: input.report,
    },
  };
}

/** Stores a new campaign as a draft: nothing is sent and nothing reaches Brevo. */
export async function createCampaign(input: CampaignContentInput): Promise<CampaignWriteResult> {
  const author = await requireCampaignAuthor();
  if (!author.ok) return author;

  const content = readContent(input);
  if (!content.ok) return content;

  const id = uuidv4();
  const now = new Date();

  await run(
    `INSERT INTO email_campaigns
       (id, name, subject, preheader, html_body, text_body, report_name, report_config,
        provider, status, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'brevo', 'draft', ?, ?, ?)`,
    [
      id,
      content.value.name,
      content.value.subject,
      content.value.preheader ?? null,
      content.value.htmlBody,
      content.value.textBody ?? null,
      content.value.report.name,
      JSON.stringify(content.value.report),
      author.userId,
      now,
      now,
    ]
  );

  return { ok: true, id };
}

/**
 * Saves an edited campaign.
 *
 * Refused once anything has reached Brevo (`ready` and beyond): the audience in the
 * provider's list, the campaign it created and the recipients already recorded would
 * all belong to a different mail than the one being saved.
 */
export async function updateCampaign(
  id: string,
  input: CampaignContentInput
): Promise<CampaignWriteResult> {
  const author = await requireCampaignAuthor();
  if (!author.ok) return author;

  const content = readContent(input);
  if (!content.ok) return content;

  const current = await queryOne<{ status: string }>(
    'SELECT status FROM email_campaigns WHERE id = ? LIMIT 1',
    [id]
  );
  if (!current) return { ok: false, error: 'That campaign no longer exists.' };
  if (current.status !== 'draft' && current.status !== 'failed') {
    return {
      ok: false,
      error: 'This campaign has already started reaching Brevo, so its content can no longer change.',
    };
  }

  await run(
    `UPDATE email_campaigns
        SET name = ?, subject = ?, preheader = ?, html_body = ?, text_body = ?,
            report_name = ?, report_config = ?, status = 'draft',
            failed_reason = NULL, step_started_at = NULL, updated_at = ?
      WHERE id = ?`,
    [
      content.value.name,
      content.value.subject,
      content.value.preheader ?? null,
      content.value.htmlBody,
      content.value.textBody ?? null,
      content.value.report.name,
      JSON.stringify(content.value.report),
      new Date(),
      id,
    ]
  );

  return { ok: true, id };
}

/**
 * Removes a campaign that never went out.
 *
 * A sent campaign is history and is never deleted: the row is what a customer's
 * campaign tab reads, so removing it would rewrite their record.
 */
export async function deleteCampaign(
  id: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const author = await requireCampaignAuthor();
  if (!author.ok) return author;

  const current = await queryOne<{ status: string }>(
    'SELECT status FROM email_campaigns WHERE id = ? LIMIT 1',
    [id]
  );
  if (!current) return { ok: false, error: 'That campaign no longer exists.' };
  if (current.status === 'sent') {
    return { ok: false, error: 'A sent campaign is part of the record and cannot be deleted.' };
  }
  if (current.status === 'sending' || current.status === 'created' || current.status === 'ready') {
    return { ok: false, error: 'This campaign is mid-send. Cancel it first, then delete it.' };
  }

  await withTransaction(async (connection) => {
    await runOn(connection, 'DELETE FROM email_campaign_recipients WHERE campaign_id = ?', [id]);
    await runOn(connection, 'DELETE FROM email_campaigns WHERE id = ?', [id]);
  });

  return { ok: true };
}

/**
 * Stops a campaign before it is sent.
 *
 * Cancelling a sent campaign is refused: the mail is out, and pretending otherwise
 * would make the customer's history a lie. What a cancelled campaign keeps is its
 * recorded audience and its provider list id, so the list can still be pruned.
 */
export async function cancelCampaign(
  id: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const author = await requireCampaignAuthor();
  if (!author.ok) return author;

  const current = await queryOne<{ status: string }>(
    'SELECT status FROM email_campaigns WHERE id = ? LIMIT 1',
    [id]
  );
  if (!current) return { ok: false, error: 'That campaign no longer exists.' };
  if (current.status === 'sent') return { ok: false, error: 'This campaign has already been sent.' };
  if (current.status === 'cancelled') return { ok: true };

  await run(
    `UPDATE email_campaigns
        SET status = 'cancelled', step_started_at = NULL, updated_at = ?
      WHERE id = ?`,
    [new Date(), id]
  );

  return { ok: true };
}

/* ----------------------------------------------------------------- audience */

export type AudienceSample = {
  email: string;
  name: string | null;
  customerId: string | null;
  contactId: string | null;
  /** Why this address would not be mailed, or `null` when it would. */
  skipReason: string | null;
};

export type CampaignAudiencePreview = {
  ok: boolean;
  error?: string;
  /** Distinct addresses the report reaches. */
  total: number;
  /** How many of those would actually be mailed. */
  sendable: number;
  /** Addresses deliberately not mailed: unsubscribed, hard-bounced or unconsented. */
  suppressed: number;
  /** True when the report is longer than one campaign may be. */
  truncated: boolean;
  sample: AudienceSample[];
  consentPolicy: 'opt_out' | 'opt_in';
};

/** An address we must not mail, and the reason recorded against it. */
function skipReasonFor(
  subscriptionStatus: string | null,
  consentPolicy: 'opt_out' | 'opt_in'
): string | null {
  if (subscriptionStatus === 'unsubscribed') return 'unsubscribed';
  if (subscriptionStatus === 'bounced') return 'bounced';
  // No decision recorded: the policy decides whether silence counts as consent.
  if (!subscriptionStatus && consentPolicy === 'opt_in') return 'no_consent';
  return null;
}

/**
 * Runs the report's recipient query and classifies what came back.
 *
 * Exported because the composer's preview, the send pipeline's snapshot and the
 * "who would this reach" panel must all answer with the *same* SQL — a preview that
 * disagreed with the send would be worse than no preview at all.
 */
export async function selectAudience(
  state: ReportQueryState,
  input: { consentPolicy: 'opt_out' | 'opt_in'; limit?: number }
): Promise<
  | {
      ok: true;
      rows: (ReportRecipientRow & { skipReason: string | null })[];
      truncated: boolean;
      source: 'contact' | 'customer';
    }
  | { ok: false; error: string }
> {
  const user = await verifySession();
  const safe = restrictReportState(state, user.isAdmin);
  const limit = input.limit ?? MAX_CAMPAIGN_RECIPIENTS;
  const built: BuiltRecipients = buildReportRecipients(safe, {
    isAdmin: user.isAdmin,
    scope: customerScopeOf(user),
    limit,
  });

  if (!built.ok) return { ok: false, error: built.reason };

  const rows = await queryRows<ReportRecipientRow>(built.sql, built.params);
  const truncated = rows.length > limit;

  return {
    ok: true,
    truncated,
    source: built.source,
    rows: rows.slice(0, limit).map((row) => ({
      ...row,
      email: String(row.email),
      skipReason: skipReasonFor(row.subscription_status, input.consentPolicy),
    })),
  };
}

/** What a campaign built from this report would reach, without writing anything. */
export async function previewCampaignAudience(
  state: ReportQueryState,
  input: { consentPolicy: 'opt_out' | 'opt_in'; sampleSize?: number }
): Promise<CampaignAudiencePreview> {
  const result = await selectAudience(state, { consentPolicy: input.consentPolicy });

  if (!result.ok) {
    return {
      ok: false,
      error: result.error,
      total: 0,
      sendable: 0,
      suppressed: 0,
      truncated: false,
      sample: [],
      consentPolicy: input.consentPolicy,
    };
  }

  const sendable = result.rows.filter((row) => !row.skipReason);
  const sampleSize = Math.min(Math.max(1, input.sampleSize ?? 10), 50);

  return {
    ok: true,
    total: result.rows.length,
    sendable: sendable.length,
    suppressed: result.rows.length - sendable.length,
    truncated: result.truncated,
    consentPolicy: input.consentPolicy,
    sample: result.rows.slice(0, sampleSize).map((row) => ({
      email: row.email,
      name: row.name,
      customerId: row.customer_id,
      contactId: row.contact_id,
      skipReason: row.skipReason,
    })),
  };
}



export type AudienceSnapshot =
  | { ok: true; total: number; sendable: number; skipped: number }
  | { ok: false; error: string };

const RECIPIENT_CHUNK = 200;

/**
 * Freezes the audience, exactly once.
 *
 * The snapshot is what makes the campaign a record: from here on, the recipients
 * table is the truth about who was mailed, whatever happens to the report afterwards.
 * It is written in one transaction and only when the campaign has no recipients yet,
 * so a resumed send continues with the audience it started with instead of quietly
 * re-selecting a different one — which would leave Brevo's list holding addresses the
 * CRM says were never in it.
 *
 * `truncated` is a refusal, not a cut: a report that reaches more addresses than a
 * campaign may hold is rejected with an instruction to narrow it, because silently
 * mailing the first five thousand of an intended ten thousand is the worst outcome.
 */
export async function prepareCampaignAudience(campaignId: string): Promise<AudienceSnapshot> {
  const author = await requireCampaignAuthor();
  if (!author.ok) return author;

  const campaign = await queryOne<{ status: string; report_config: unknown }>(
    'SELECT status, report_config FROM email_campaigns WHERE id = ? LIMIT 1',
    [campaignId]
  );
  if (!campaign) return { ok: false, error: 'That campaign no longer exists.' };
  if (campaign.status === 'sent' || campaign.status === 'cancelled') {
    return { ok: false, error: 'This campaign is finished and cannot be prepared again.' };
  }

  const existing = await queryOne<{ n: number }>(
    'SELECT COUNT(*) AS n FROM email_campaign_recipients WHERE campaign_id = ?',
    [campaignId]
  );
  const alreadySnapshotted = Number(existing?.n ?? 0) > 0;

  if (!alreadySnapshotted) {
    const report = toCampaignReport(campaign.report_config);
    if (!report) return { ok: false, error: 'This campaign lost the report it was built from.' };

    const settings = await loadEmailProviderSettings();
    const extras = customReportFields(await listAllCustomFields());
    const state = parseReportQuery(Object.fromEntries(new URLSearchParams(report.query)), {
      isAdmin: true,
      extras,
    });
    const audience = await selectAudience(state, { consentPolicy: settings.consentPolicy });

    if (!audience.ok) return { ok: false, error: audience.error };
    if (audience.truncated) {
      return {
        ok: false,
        error: `That report reaches more than ${MAX_CAMPAIGN_RECIPIENTS.toLocaleString('en-GB')} addresses. Narrow it before building a campaign from it.`,
      };
    }
    if (audience.rows.length === 0) {
      return { ok: false, error: 'That report reaches no usable email addresses.' };
    }

    const sendable = audience.rows.filter((row) => !row.skipReason);
    if (sendable.length === 0) {
      return {
        ok: false,
        error:
          'Every address in that report is unsubscribed, bounced or unconsented, so there is nobody to email.',
      };
    }

    const now = new Date();
    await withTransaction(async (connection) => {
      for (let start = 0; start < audience.rows.length; start += RECIPIENT_CHUNK) {
        const chunk = audience.rows.slice(start, start + RECIPIENT_CHUNK);
        const placeholders = chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
        const params = chunk.flatMap((row) => [
          uuidv4(),
          campaignId,
          row.email,
          row.name,
          row.customer_id,
          row.contact_id,
          row.skipReason ? 'skipped' : 'queued',
          row.skipReason,
          now,
        ]);

        await runOn(
          connection,
          `INSERT IGNORE INTO email_campaign_recipients
             (id, campaign_id, email, name, customer_id, contact_id, status, skip_reason, created_at)
           VALUES ${placeholders}`,
          params
        );
      }
    });
  }

  const counts = await queryOne<{ total: number; sendable: number; skipped: number }>(
    `SELECT COUNT(*) AS total,
            SUM(status <> 'skipped') AS sendable,
            SUM(status = 'skipped') AS skipped
       FROM email_campaign_recipients
      WHERE campaign_id = ?`,
    [campaignId]
  );

  const total = Number(counts?.total ?? 0);
  const sendable = Number(counts?.sendable ?? 0);
  const skipped = Number(counts?.skipped ?? 0);

  await run(
    `UPDATE email_campaigns
        SET status = 'preparing', recipient_count = ?, sendable_count = ?, skipped_count = ?,
            failed_reason = NULL, step_started_at = ?, updated_at = ?
      WHERE id = ?`,
    [total, sendable, skipped, new Date(), new Date(), campaignId]
  );

  return { ok: true, total, sendable, skipped };
}

/* --------------------------------------------------------------- the record */

/** One page of a campaign's audience, with what happened to each address. */
export async function getCampaignRecipients(
  campaignId: string,
  input: { page?: number; size?: number; onlySendable?: boolean } = {}
): Promise<PagedResult<CampaignRecipientRow>> {
  await verifySession();

  const size = Math.min(Math.max(1, input.size ?? 50), 200);
  const where = input.onlySendable
    ? "WHERE r.campaign_id = ? AND r.status <> 'skipped'"
    : 'WHERE r.campaign_id = ?';

  const countRow = await queryOne<{ total: number }>(
    `SELECT COUNT(*) AS total FROM email_campaign_recipients r ${where}`,
    [campaignId]
  );
  const total = Number(countRow?.total ?? 0);
  const pageCount = Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(1, input.page ?? 1), pageCount);

  const rows = await queryRows<{
    id: string;
    email: string;
    name: string | null;
    customer_id: string | null;
    contact_id: string | null;
    status: string;
    skip_reason: string | null;
    last_event: string | null;
    last_event_at: Date | null;
    open_count: number;
    click_count: number;
    bounced_at: Date | null;
  }>(
    `SELECT r.id, r.email, r.name, r.customer_id, r.contact_id, r.status, r.skip_reason,
            r.last_event, r.last_event_at, r.open_count, r.click_count, r.bounced_at
       FROM email_campaign_recipients r
       ${where}
      ORDER BY r.email ASC
      LIMIT ? OFFSET ?`,
    [campaignId, size, (page - 1) * size]
  );

  return {
    rows: rows.map((row) => ({
      id: row.id,
      email: row.email,
      name: row.name,
      customerId: row.customer_id,
      contactId: row.contact_id,
      status: row.status,
      skipReason: row.skip_reason,
      lastEvent: row.last_event,
      lastEventAt: row.last_event_at,
      openCount: Number(row.open_count),
      clickCount: Number(row.click_count),
      bouncedAt: row.bounced_at,
    })),
    total,
    page,
    pageCount,
  };
}

/** The frozen ids of one audience row, so a correction can be aimed at the right record. */
export type CampaignRecipientRef = {
  id: string;
  campaignId: string;
  /** The address the campaign was sent to. */
  email: string;
  contactId: string | null;
  customerId: string | null;
};

/**
 * The record ids behind one audience row.
 *
 * The campaign page's address fixer asks this before writing anything: the ids on the
 * frozen row are the link between "this address bounced" and "this is the person whose
 * record has to be corrected", and a Server Action receives only an id from the browser,
 * so the pair is read here rather than trusted from the form.
 */
export async function getCampaignRecipient(
  recipientId: string
): Promise<CampaignRecipientRef | null> {
  await verifySession();

  const row = await queryOne<{
    id: string;
    campaign_id: string;
    email: string;
    contact_id: string | null;
    customer_id: string | null;
  }>(
    `SELECT id, campaign_id, email, contact_id, customer_id
       FROM email_campaign_recipients
      WHERE id = ?
      LIMIT 1`,
    [recipientId]
  );
  if (!row) return null;

  return {
    id: row.id,
    campaignId: row.campaign_id,
    email: row.email,
    contactId: row.contact_id,
    customerId: row.customer_id,
  };
}

/**
 * One bounced address, with the record that can still be corrected.
 *
 * `sentTo` is the frozen address — the one that bounced — and `recordEmail` is what the
 * contact or customer says now. They differ for exactly two reasons, and the row reads the
 * same either way: somebody already fixed the record, or the campaign was composed against
 * an address that has since been replaced. Both mean "this bounce is history".
 */
export type CampaignBounceRow = {
  /** The audience row, so the fixer can name the same address the report is about. */
  recipientId: string;
  /** The address this campaign was sent to (the one that bounced). */
  sentTo: string;
  /** The name frozen onto the audience, used when no record is linked any more. */
  sentName: string | null;
  hard: boolean;
  soft: boolean;
  /** When the bounce was observed: Brevo's own time, else when the pull wrote it. */
  at: Date;
  /** Events of either kind this address produced in this campaign. */
  eventCount: number;
  /** The contact the frozen row named, when it still exists. */
  contactId: string | null;
  contactName: string | null;
  /** The customer the frozen row named (or the one the contact now belongs to). */
  customerId: string | null;
  customerName: string | null;
  /** The address the record holds today; null when it has none at all. */
  recordEmail: string | null;
  /** True when the record's address is no longer the one that bounced. */
  fixed: boolean;
  /** Campaigns this address has hard-bounced in, this one included. */
  hardCampaigns: number;
  /** Campaigns this address has soft-bounced in, this one included. */
  softCampaigns: number;
  /** `email_marketing_subscriptions.status` for this address, when a row exists. */
  subscriptionStatus: string | null;
};

/** A page of bounced addresses, plus the totals that head it. */
export type CampaignBouncePage = PagedResult<CampaignBounceRow> & {
  summary: {
    /** Distinct addresses that bounced at least once in this campaign. */
    addresses: number;
    hard: number;
    soft: number;
  };
};

/**
 * The bounce grouping, repeated wherever a count or a page needs it.
 *
 * Bounce *kind* is only on `email_campaign_events` — `email_campaign_recipients.bounced_at`
 * records that something bounced, not what kind — so the events are grouped per address
 * here and joined back onto the audience. Addresses are compared lower-cased and trimmed
 * because Brevo reports them as typed in its own export.
 */
const BOUNCE_GROUPS = `
        SELECT LOWER(TRIM(recipient_email)) AS address,
               MAX(event = 'hard_bounced')  AS hard,
               MAX(event = 'soft_bounced')  AS soft,
               MAX(COALESCE(provider_event_at, created_at)) AS bounced_at,
               COUNT(*)                     AS event_count
          FROM email_campaign_events
         WHERE campaign_id = ?
           AND event IN ('hard_bounced', 'soft_bounced')
         GROUP BY LOWER(TRIM(recipient_email))`;

/**
 * Who bounced in this campaign, and what the record says today.
 *
 * This is the report a person acts on, not a statistic: every row is an address that
 * failed to arrive, the kind of failure, and the contact or customer whose address can be
 * corrected before the next campaign picks it up again. Nothing here resends anything —
 * a bounce stays on its audience row as the history of that send.
 *
 * The contact wins over the customer when both ids are on the row: a contact's address is
 * the live one (`contacts.email`) and the account's is the fallback, which is the same
 * precedence `lib/data/mail-linking` uses to file mail.
 */
export async function getCampaignBounces(
  campaignId: string,
  input: { page?: number; size?: number } = {}
): Promise<CampaignBouncePage> {
  await verifySession();

  const size = Math.min(Math.max(1, input.size ?? 25), 200);

  const counts = await queryOne<{ total: number; hard: number | null; soft: number | null }>(
    `SELECT COUNT(*)  AS total,
            SUM(hard) AS hard,
            SUM(soft) AS soft
       FROM (${BOUNCE_GROUPS}) b`,
    [campaignId]
  );
  const total = Number(counts?.total ?? 0);
  const pageCount = Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(1, input.page ?? 1), pageCount);

  const summary = {
    addresses: total,
    hard: Number(counts?.hard ?? 0),
    soft: Number(counts?.soft ?? 0),
  };

  if (total === 0) return { rows: [], total, page, pageCount, summary };

  const rows = await queryRows<{
    recipient_id: string;
    sent_to: string;
    sent_name: string | null;
    hard: number;
    soft: number;
    bounced_at: Date;
    event_count: number;
    contact_id: string | null;
    first_name: string | null;
    last_name: string | null;
    contact_email: string | null;
    customer_id: string | null;
    customer_name: string | null;
    customer_email: string | null;
    subscription_status: string | null;
    hard_campaigns: number;
    soft_campaigns: number;
  }>(
    `SELECT r.id AS recipient_id, r.email AS sent_to, r.name AS sent_name,
            b.hard, b.soft, b.bounced_at, b.event_count,
            ct.id AS contact_id, ct.first_name, ct.last_name, ct.email AS contact_email,
            cu.id AS customer_id, cu.name AS customer_name, cu.email AS customer_email,
            s.status AS subscription_status,
            (SELECT COUNT(DISTINCT e2.campaign_id)
               FROM email_campaign_events e2
              WHERE e2.recipient_email = r.email
                AND e2.event = 'hard_bounced') AS hard_campaigns,
            (SELECT COUNT(DISTINCT e2.campaign_id)
               FROM email_campaign_events e2
              WHERE e2.recipient_email = r.email
                AND e2.event = 'soft_bounced') AS soft_campaigns
       FROM email_campaign_recipients r
       JOIN (${BOUNCE_GROUPS}) b ON b.address = LOWER(TRIM(r.email))
       LEFT JOIN contacts ct ON ct.id = r.contact_id
       LEFT JOIN customers cu ON cu.id = COALESCE(ct.customer_id, r.customer_id)
       LEFT JOIN email_marketing_subscriptions s ON s.email = r.email
      WHERE r.campaign_id = ?
      ORDER BY b.bounced_at DESC, r.email ASC
      LIMIT ? OFFSET ?`,
    [campaignId, campaignId, size, (page - 1) * size]
  );

  const normalise = (value: string | null) => (value ?? '').trim().toLowerCase();

  return {
    rows: rows.map((row) => {
      // A contact is a person whose own address is the live one; the account's address is
      // the answer only when no contact is linked, or the linked one has since been deleted.
      const recordEmail = row.contact_id ? row.contact_email : row.customer_email;
      const contactName = row.contact_id
        ? [row.first_name, row.last_name].filter(Boolean).join(' ').trim() || 'Unnamed contact'
        : null;

      return {
        recipientId: row.recipient_id,
        sentTo: row.sent_to,
        sentName: row.sent_name,
        hard: Number(row.hard) === 1,
        soft: Number(row.soft) === 1,
        at: row.bounced_at,
        eventCount: Number(row.event_count),
        contactId: row.contact_id,
        contactName,
        customerId: row.customer_id,
        customerName: row.customer_name,
        recordEmail,
        // The record may legitimately have no address any more; that is not "fixed", it is
        // "nothing left to write to", and the report says so separately.
        fixed: recordEmail !== null && normalise(recordEmail) !== normalise(row.sent_to),
        hardCampaigns: Number(row.hard_campaigns),
        softCampaigns: Number(row.soft_campaigns),
        subscriptionStatus: row.subscription_status,
      };
    }),
    total,
    page,
    pageCount,
    summary,
  };
}

/** The most recent delivery events, newest first — the campaign's own activity trail. */
export async function getCampaignEvents(
  campaignId: string,
  limit = 25
): Promise<CampaignEventRow[]> {
  await verifySession();

  const rows = await queryRows<{
    id: string;
    event: string;
    recipient_email: string;
    provider_event_at: Date | null;
    created_at: Date;
  }>(
    `SELECT id, event, recipient_email, provider_event_at, created_at
       FROM email_campaign_events
      WHERE campaign_id = ?
      ORDER BY created_at DESC, id ASC
      LIMIT ?`,
    [campaignId, Math.min(Math.max(1, limit), 200)]
  );

  return rows.map((row) => ({
    id: row.id,
    event: row.event,
    email: row.recipient_email,
    at: row.provider_event_at ?? row.created_at,
  }));
}

/* ------------------------------------------------------- a customer's history */

export type CustomerCampaignRow = {
  campaignId: string;
  campaignName: string;
  subject: string;
  status: CampaignStatus;
  sentAt: Date | null;
  recipientStatus: string;
  skipReason: string | null;
  openedAt: Date | null;
  clickedAt: Date | null;
  bouncedAt: Date | null;
  unsubscribedAt: Date | null;
  lastEvent: string | null;
  openCount: number;
  clickCount: number;
};

type RawCustomerCampaign = {
  campaign_id: string;
  campaign_name: string;
  subject: string;
  status: string;
  sent_at: Date | null;
  recipient_status: string;
  skip_reason: string | null;
  opened_at: Date | null;
  clicked_at: Date | null;
  bounced_at: Date | null;
  unsubscribed_at: Date | null;
  last_event: string | null;
  open_count: number;
  click_count: number;
};

function toCustomerCampaign(row: RawCustomerCampaign): CustomerCampaignRow {
  return {
    campaignId: row.campaign_id,
    campaignName: row.campaign_name,
    subject: row.subject,
    status: isCampaignStatus(row.status) ? row.status : 'draft',
    sentAt: row.sent_at,
    recipientStatus: row.recipient_status,
    skipReason: row.skip_reason,
    openedAt: row.opened_at,
    clickedAt: row.clicked_at,
    bouncedAt: row.bounced_at,
    unsubscribedAt: row.unsubscribed_at,
    lastEvent: row.last_event,
    openCount: Number(row.open_count),
    clickCount: Number(row.click_count),
  };
}

/**
 * The campaigns this customer was on the audience of.
 *
 * Only campaigns that actually went out are shown (`sent` / `sending`): a draft has no
 * history yet, and a cancelled one never reached anybody. A row says what happened to
 * *this* customer's address, which is the question their record is asking — and it is
 * deliberately independent of who was holding the phone that day, so the list is
 * readable by everyone who can see the customer.
 */
export async function getCustomerCampaigns(
  customerId: string,
  limit = 50
): Promise<CustomerCampaignRow[]> {
  await verifySession();

  const rows = await queryRows<RawCustomerCampaign>(
    `SELECT c.id AS campaign_id, c.name AS campaign_name, c.subject, c.status, c.sent_at,
            r.status AS recipient_status, r.skip_reason,
            r.opened_at, r.clicked_at, r.bounced_at, r.unsubscribed_at, r.last_event,
            r.open_count, r.click_count
       FROM email_campaign_recipients r
       JOIN email_campaigns c ON c.id = r.campaign_id
      WHERE r.customer_id = ?
        AND c.status IN ('sending', 'sent')
      ORDER BY COALESCE(c.sent_at, c.created_at) DESC, c.id ASC
      LIMIT ?`,
    [customerId, Math.min(Math.max(1, limit), 200)]
  );

  return rows.map(toCustomerCampaign);
}

/** The campaign count on the customer's Campaigns tab. */
export async function countCustomerCampaigns(customerId: string): Promise<number> {
  await verifySession();

  const row = await queryOne<{ n: number }>(
    `SELECT COUNT(*) AS n
       FROM email_campaign_recipients r
       JOIN email_campaigns c ON c.id = r.campaign_id
      WHERE r.customer_id = ?
        AND c.status IN ('sending', 'sent')`,
    [customerId]
  );

  return Number(row?.n ?? 0);
}

/** The same history for one contact, for the card on their page. */
export async function getContactCampaigns(
  contactId: string,
  limit = 10
): Promise<CustomerCampaignRow[]> {
  await verifySession();

  const rows = await queryRows<RawCustomerCampaign>(
    `SELECT c.id AS campaign_id, c.name AS campaign_name, c.subject, c.status, c.sent_at,
            r.status AS recipient_status, r.skip_reason,
            r.opened_at, r.clicked_at, r.bounced_at, r.unsubscribed_at, r.last_event,
            r.open_count, r.click_count
       FROM email_campaign_recipients r
       JOIN email_campaigns c ON c.id = r.campaign_id
      WHERE r.contact_id = ?
        AND c.status IN ('sending', 'sent')
      ORDER BY COALESCE(c.sent_at, c.created_at) DESC, c.id ASC
      LIMIT ?`,
    [contactId, Math.min(Math.max(1, limit), 50)]
  );

  return rows.map(toCustomerCampaign);
}

