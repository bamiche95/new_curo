/**
 * Campaign statistics, pulled rather than pushed.
 *
 * Brevo reports a campaign's opens, clicks and bounces by POSTing them to a webhook.
 * That only works when Brevo can reach this CRM, and this CRM is a machine on the office
 * network: `crm.recman.com` answers `NXDOMAIN` from the internet, so every delivery
 * Brevo attempts fails, forever. No amount of registering the webhook changes that — it
 * is a network fact, not a configuration mistake.
 *
 * What *does* work from inside the network is the other direction: an outbound HTTPS
 * call to `api.brevo.com`. This module is that call. It is a **reconciliation**, not a
 * second webhook, and it is built as one on purpose:
 *
 * 1. **Brevo's own totals first.** `GET /emailCampaigns/{id}` answers with
 *    `statistics.globalStats`, which is the same report the Brevo dashboard shows. It is
 *    stored and rendered on the campaign page, so the numbers are Brevo's, not ours. They
 *    are **not** what decides whether anything is pulled: on this account they read all
 *    zero for a campaign whose own recipient export shows delivery and an open, so they
 *    are displayed as Brevo's report and the per-recipient detail is paced by time.
 * 2. **The per-recipient detail second.** `POST /emailCampaigns/{id}/exportRecipients`
 *    starts a background export of `all` — one row per address, with Brevo's own status
 *    columns: `Delivered_Date`, `Open_Date`, `Total Opens`, `Clicked_Links_Count`,
 *    `Hard_Bounce_Date`, `Soft_Bounce_Date`, `Unsubscribe_Date`, `Complaint_date`. That
 *    single file carries what six subset exports would, so it is the only one asked for.
 *    It is asynchronous: the `processId` is stored, a later run polls `GET /processes/{id}`
 *    for `export_url`, and nothing waits inside a request.
 * 3. **The result is folded in by the webhook's own code.** A populated status column
 *    becomes a synthesised `BrevoWebhookEvent` tagged with the campaign's uuid, and the
 *    batch is handed to `applyBrevoWebhook`. That is what makes this safe: one open per
 *    address however often the run repeats, consent written for an unsubscribe, and the
 *    campaign's event timeline filled in — from code already exercised by real traffic.
 *
 * WHAT IT DELIBERATELY DOES NOT DO
 *
 * - It never invents a timestamp. The export's dates are Brevo's `DD-MM-YYYY`, a format
 *   whose day and month are not distinguishable on its face, so a row is read for
 *   *whether* something happened and the event is stamped with the moment this run
 *   observed it. An event with no provider time de-duplicates on that absence; a
 *   mis-parsed one would neither de-duplicate nor be true.
 * - It never trusts a missing number. Brevo omits a key it has nothing to say about, so
 *   `undefined` is treated as unknown and never rendered as zero.
 * - It never exports more than it needs: one file per campaign per cycle.
 *
 * `scripts/email-reconcile.mjs` calls the route; `POST /api/email/reconcile` is the
 * entry point, guarded by the same bearer-token pattern as `/api/mail/sync`.
 */
import 'server-only';

import { createHash } from 'node:crypto';

import { queryOne, queryRows, run } from '@/lib/db';
import {
  BrevoError,
  downloadExport,
  exportCampaignRecipients,
  getCampaignStatistics,
  getProcess,
  type BrevoCampaignStatistics,
  type BrevoRecipientExportType,
} from '@/lib/email/brevo';
import { applyBrevoWebhook, type BrevoWebhookEvent } from '@/lib/email/brevo-webhook';
import { parseRecipientExport, type ParsedRecipientExport } from '@/lib/email/brevo-recipients';

/** A campaign this module can reconcile: one Brevo has accepted and sent. */
export type CampaignToReconcile = {
  id: string;
  name: string;
  providerCampaignId: number;
  /** When it went out. Older campaigns are re-read less often than fresh ones. */
  sentAt?: Date | null;
};

/** One export Brevo is still preparing. Persisted, so a second run can collect it. */
type PendingProcess = { processId: number; type: BrevoRecipientExportType };

/**
 * The only export this module asks for.
 *
 * `all` is one file with a row per recipient and every status column Brevo keeps, so it
 * answers what six subset exports would in one request. Verified against this account on
 * 25 Nov 2026: `recipientsType: 'all'` returned
 * `Campaign ID;Campaign Name;Email_ID;Send_Date;Delivered_Date;Open_Date;Total Opens;…;`
 * `Hard_Bounce_Date;…;Unsubscribe_Date;Complaint_date;…`.
 */
const RECIPIENT_EXPORT: BrevoRecipientExportType = 'all';

/**
 * Which columns of that file prove which event.
 *
 * Matched loosely on purpose: Brevo's header says `Hard_Bounce_Date`, a future export may
 * say `hard_bounce`, and a matcher that misses one column silently loses that event for
 * every recipient. A date column counts as present when it holds any text; a count column
 * when it holds a number above zero.
 */
const STATUS_COLUMNS: { event: string; present: string[]; positive?: string[] }[] = [
  { event: 'delivered', present: ['delivered_date', 'delivery_date', 'delivered'] },
  {
    event: 'opened',
    present: ['open_date', 'first_open_date', 'opened'],
    positive: ['total opens', 'total_opens', 'opens'],
  },
  {
    event: 'clicked',
    present: ['click_date', 'click_ip', 'clicked'],
    positive: ['clicked_links_count', 'clicked_links', 'clicks'],
  },
  { event: 'hard_bounced', present: ['hard_bounce_date', 'hard_bounce_reason', 'hardbounce'] },
  { event: 'soft_bounced', present: ['soft_bounce_date', 'soft_bounce_reason', 'softbounce'] },
  { event: 'unsubscribed', present: ['unsubscribe_date', 'unsubscribed', 'unsubscribed_at'] },
  { event: 'spam', present: ['complaint_date', 'complaint', 'spam'] },
];

function holdsText(values: Record<string, string>, key: string): boolean {
  const value = values[key];
  return typeof value === 'string' && value.trim() !== '';
}

function holdsCount(values: Record<string, string>, key: string): boolean {
  const value = Number((values[key] ?? '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(value) && value > 0;
}

/** Whether this file has any of the columns that mean something — i.e. its shape is known. */
export function hasStatusColumns(headers: string[]): boolean {
  const keys = new Set(headers.map((header) => header.trim().toLowerCase()));
  return STATUS_COLUMNS.some((spec) =>
    [...spec.present, ...(spec.positive ?? [])].some((key) => keys.has(key))
  );
}

/**
 * The events one export row proves.
 *
 * `known` is whether the file had any status column at all. A row with none set is an
 * address Brevo has nothing to report for yet; a file with *no* status columns at all is a
 * reshaped export, and the one thing it still says is that Brevo mailed this address — so
 * it is read as a delivery, which is the mildest honest answer and is visible in the log.
 */
function eventsFromRow(
  values: Record<string, string>,
  known: boolean
): string[] {
  const found = STATUS_COLUMNS.filter(
    (spec) =>
      spec.present.some((key) => holdsText(values, key)) ||
      (spec.positive ?? []).some((key) => holdsCount(values, key))
  ).map((spec) => spec.event);

  if (found.length === 0 && !known) return ['delivered'];
  return found;
}

/** How long after a send the export is re-read, and how often once the campaign settles. */
const FRESH_FOR_MS = 24 * 60 * 60 * 1000;
const FRESH_INTERVAL_MS = 15 * 60 * 1000;
const SETTLED_INTERVAL_MS = 6 * 60 * 60 * 1000;


function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** A stored JSON column arrives parsed from mysql2, or as text from an older client. */
function jsonValue(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function describe(error: unknown): string {
  if (error instanceof BrevoError) {
    return error.code ? `${error.message} (${error.code})` : error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

/** Brevo is still finishing the send: worth asking again, not a failure to record. */
function isCampaignProcessing(error: unknown): boolean {
  return error instanceof BrevoError && error.code === 'campaign_processing';
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/* ------------------------------------------------------------------ the ledger */

type SyncRow = {
  campaign_id: string;
  provider_campaign_id: number;
  stats_json: unknown;
  stats_at: Date | null;
  state_hash: string | null;
  pending_processes: unknown;
  exported_at: Date | null;
  last_run_at: Date | null;
  last_error: string | null;
};

/** What the campaign page reads back, so a page view never calls Brevo. */
export type StoredCampaignStats = {
  stats: BrevoCampaignStatistics;
  at: Date;
  lastRunAt: Date | null;
  lastError: string | null;
  /** Exports still being prepared. Non-zero means "more detail is coming". */
  pending: number;
  /** When the recipient export was last read — the per-recipient detail's own age. */
  exportedAt: Date | null;
};

async function loadSyncRow(campaignId: string): Promise<SyncRow | null> {
  const row = await queryOne<SyncRow>(
    `SELECT campaign_id, provider_campaign_id, stats_json, stats_at, state_hash,
            pending_processes, exported_at, last_run_at, last_error
       FROM email_campaign_stat_sync
      WHERE campaign_id = ?
      LIMIT 1`,
    [campaignId]
  );
  return row ?? null;
}

/** Every export type Brevo accepts, kept so an older stored row is still understood. */
const ALLOWED_EXPORTS = new Set<string>([
  'all',
  'openers',
  'nonOpeners',
  'clickers',
  'nonClickers',
  'hardBounces',
  'softBounces',
  'unsubscribed',
]);

function parsePending(value: unknown): PendingProcess[] {
  const parsed = jsonValue(value);
  if (!Array.isArray(parsed)) return [];

  return parsed.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const { processId, type } = entry as { processId?: unknown; type?: unknown };
    const id = Number(processId);
    if (!Number.isFinite(id) || id <= 0) return [];
    if (typeof type !== 'string' || !ALLOWED_EXPORTS.has(type)) return [];
    return [{ processId: id, type: type as BrevoRecipientExportType }];
  });
}

/** The last stored report for one campaign, or `null` when it has never been pulled. */
export async function loadStoredCampaignStats(
  campaignId: string
): Promise<StoredCampaignStats | null> {
  const row = await loadSyncRow(campaignId);
  if (!row) return null;

  const stats = jsonValue(row.stats_json) as BrevoCampaignStatistics | null;
  if (!stats || typeof stats !== 'object' || !row.stats_at) return null;

  return {
    stats,
    at: row.stats_at,
    lastRunAt: row.last_run_at,
    lastError: row.last_error,
    pending: parsePending(row.pending_processes).length,
    exportedAt: row.exported_at,
  };
}

async function saveSyncRow(input: {
  campaignId: string;
  providerCampaignId: number;
  stats: BrevoCampaignStatistics | null;
  statsAt: Date | null;
  stateHash: string | null;
  pending: PendingProcess[];
  exportedAt: Date | null;
  runAt: Date;
  error: string | null;
}): Promise<void> {
  const now = new Date();
  await run(
    `INSERT INTO email_campaign_stat_sync
       (campaign_id, provider_campaign_id, stats_json, stats_at, state_hash,
        pending_processes, exported_at, last_run_at, last_error, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       provider_campaign_id = VALUES(provider_campaign_id),
       stats_json = COALESCE(VALUES(stats_json), stats_json),
       stats_at = COALESCE(VALUES(stats_at), stats_at),
       state_hash = COALESCE(VALUES(state_hash), state_hash),
       pending_processes = VALUES(pending_processes),
       exported_at = COALESCE(VALUES(exported_at), exported_at),
       last_run_at = VALUES(last_run_at),
       last_error = VALUES(last_error),
       updated_at = VALUES(updated_at)`,
    [
      input.campaignId,
      input.providerCampaignId,
      input.stats === null ? null : JSON.stringify(input.stats),
      input.statsAt,
      input.stateHash,
      JSON.stringify(input.pending),
      input.exportedAt,
      input.runAt,
      input.error === null ? null : input.error.slice(0, 500),
      now,
      now,
    ]
  );
}

/* -------------------------------------------------------------- the reconcile */

/** Which recipient column proves an address already has this event. */
const ALREADY_RECORDED: Record<string, string | null> = {
  delivered: 'delivered_at',
  opened: 'opened_at',
  clicked: 'clicked_at',
  hard_bounced: 'bounced_at',
  unsubscribed: 'unsubscribed_at',
  // A complaint sets the same column as an unsubscribe, so it is deduplicated by it too.
  spam: 'unsubscribed_at',
  // A soft bounce is a temporary failure with no column of its own: it moves
  // `last_event` and nothing else, so the event table is the only place it is known.
  soft_bounced: null,
};

type RecipientState = {
  email: string;
  delivered_at: Date | null;
  opened_at: Date | null;
  clicked_at: Date | null;
  bounced_at: Date | null;
  unsubscribed_at: Date | null;
};

async function recipientStates(campaignId: string): Promise<Map<string, RecipientState>> {
  const rows = await queryRows<RecipientState>(
    `SELECT email, delivered_at, opened_at, clicked_at, bounced_at, unsubscribed_at
       FROM email_campaign_recipients
      WHERE campaign_id = ?`,
    [campaignId]
  );
  return new Map(rows.map((row) => [row.email.trim().toLowerCase(), row]));
}

/**
 * Turns one export's addresses into events, skipping addresses the CRM already knows.
 *
 * This is the second half of the idempotency guarantee, and the half that matters for a
 * campaign that keeps being re-read: an address already recorded as opened is not
 * written again, so `open_count` cannot creep up with every scheduled run.
 */
function eventsFor(
  campaign: CampaignToReconcile,
  kind: string,
  emails: string[],
  states: Map<string, RecipientState>
): BrevoWebhookEvent[] {
  const column = ALREADY_RECORDED[kind];

  return emails
    .filter((email) => {
      if (!column) return true;
      const state = states.get(email);
      return !state || state[column as keyof RecipientState] === null;
    })
    .map((email) => ({
      event: kind,
      email,
      // The campaign's own uuid: `resolveCampaignId` takes `tag` as the answer, so no
      // lookup is needed and an event can never land on the wrong campaign.
      tag: campaign.id,
    }));
}

export type ReconcileOutcome = {
  campaignId: string;
  name: string;
  providerCampaignId: number;
  /** Brevo's report, as read this run. `null` when Brevo no longer has the campaign. */
  stats: BrevoCampaignStatistics | null;
  /** Events newly folded into the campaign. */
  applied: number;
  /** Events Brevo reported that the CRM already had. */
  duplicates: number;
  ignored: number;
  /** Export types asked for this run. */
  requested: string[];
  /** Exports Brevo is still preparing, to be collected by the next run. */
  pending: string[];
  problems: string[];
  /** True when nothing was in flight and nothing was due, so nothing was done. */
  unchanged: boolean;
};

/**
 * Reconciles one campaign: Brevo's totals, then whatever per-recipient detail is due.
 *
 * The totals call is one request and answers the question the campaign page asks. Whether
 * the recipient export is read again is decided by **time**, not by those totals: on this
 * account `globalStats` reads all zero for a campaign its own export proves was delivered
 * and opened, so a totals-driven gate would never pull anything at all. A campaign younger
 * than a day is re-read every fifteen minutes, an older one every six hours, and a run that
 * has nothing in flight and nothing due spends exactly one request.
 */
export async function reconcileCampaign(input: {
  apiKey: string;
  campaign: CampaignToReconcile;
  /** When the campaign was sent — it is what "younger than a day" is measured from. */
  sentAt?: Date | null;
  now?: Date;
  /**
   * Read the recipient export even when the cadence says it is not due yet.
   *
   * True for the button: somebody pressing "Refresh from Brevo" has asked for a read, and
   * answering "nothing is due" would be answering a question they did not ask. The
   * scheduled route never forces, so the cadence still bounds what a timer costs.
   */
  force?: boolean;
  /**
   * How many times to ask Brevo whether a fresh export is ready, and how long to wait
   * between asks. The scheduler leaves this at one (no waiting); the button on a
   * campaign page waits a few times, because a person is watching.
   */
  pollAttempts?: number;
  pollIntervalMs?: number;
}): Promise<ReconcileOutcome> {
  const now = input.now ?? new Date();
  const campaign = input.campaign;

  const outcome: ReconcileOutcome = {
    campaignId: campaign.id,
    name: campaign.name,
    providerCampaignId: campaign.providerCampaignId,
    stats: null,
    applied: 0,
    duplicates: 0,
    ignored: 0,
    requested: [],
    pending: [],
    problems: [],
    unchanged: false,
  };

  const failed = async (problem: string) => {
    outcome.problems.push(problem);
    await saveSyncRow({
      campaignId: campaign.id,
      providerCampaignId: campaign.providerCampaignId,
      stats: null,
      statsAt: null,
      stateHash: null,
      pending: [],
      exportedAt: null,
      runAt: now,
      error: outcome.problems.join(' '),
    }).catch(() => undefined);
    return outcome;
  };

  let stats: BrevoCampaignStatistics | null;
  try {
    stats = await getCampaignStatistics(input.apiKey, campaign.providerCampaignId);
  } catch (error) {
    return failed(describe(error));
  }

  if (!stats) return failed('Brevo no longer has this campaign, so it has no statistics.');

  outcome.stats = stats;
  const stateHash = sha256(JSON.stringify(stats));

  const previous = await loadSyncRow(campaign.id);
  let pending = parsePending(previous?.pending_processes);
  let exportedAt = previous?.exported_at ?? null;

  // How stale the recipient detail may be before it is read again.
  const sentAtMs = input.sentAt ? new Date(input.sentAt).getTime() : Number.NaN;
  const fresh = !Number.isFinite(sentAtMs) || now.getTime() - sentAtMs < FRESH_FOR_MS;
  const interval = fresh ? FRESH_INTERVAL_MS : SETTLED_INTERVAL_MS;
  const due = input.force === true || exportedAt === null || now.getTime() - exportedAt.getTime() >= interval;

  if (pending.length === 0 && !due) {
    // Nothing in flight and nothing due: the stored detail is still current.
    outcome.unchanged = true;
    await saveSyncRow({
      campaignId: campaign.id,
      providerCampaignId: campaign.providerCampaignId,
      stats,
      statsAt: now,
      stateHash,
      pending,
      exportedAt,
      runAt: now,
      error: null,
    }).catch(() => undefined);
    return outcome;
  }

  const states = await recipientStates(campaign.id);

  // One export, and only when nothing is already in flight for this campaign.
  if (pending.length === 0 && due) {
    try {
      const { processId } = await exportCampaignRecipients(
        input.apiKey,
        campaign.providerCampaignId,
        RECIPIENT_EXPORT
      );
      pending.push({ processId, type: RECIPIENT_EXPORT });
      outcome.requested.push(RECIPIENT_EXPORT);
    } catch (error) {
      if (isCampaignProcessing(error)) {
        // Brevo is still delivering. The next run asks again; nothing is lost.
        outcome.problems.push('Brevo is still processing this campaign, so its detail comes later.');
      } else {
        outcome.problems.push(`Could not start the recipient export: ${describe(error)}`);
      }
    }
  }

  // Collect what is ready. The scheduler asks once; the button asks a few times.
  const attempts = Math.max(1, input.pollAttempts ?? 1);
  const wait = Math.max(0, input.pollIntervalMs ?? 0);
  const collected: ParsedRecipientExport[] = [];

  for (let attempt = 0; attempt < attempts && pending.length > 0; attempt += 1) {
    if (attempt > 0 && wait > 0) await sleep(wait);

    const stillPending: PendingProcess[] = [];

    for (const entry of pending) {
      try {
        const process = await getProcess(input.apiKey, entry.processId);

        if (!process) {
          // Brevo has forgotten it (expired, or deleted). It is dropped rather than kept
          // as a dead id, and the next run asks again.
          outcome.problems.push('Brevo no longer has this campaign export.');
          continue;
        }

        if (process.status === 'failed' || process.status === 'cancelled') {
          outcome.problems.push(`Brevo's recipient export ${process.status}.`);
          continue;
        }

        if (process.status !== 'completed' || !process.export_url) {
          stillPending.push(entry);
          continue;
        }

        const parsed = parseRecipientExport(await downloadExport(process.export_url));
        if (parsed.headers.length > 0 && collected.length === 0) {
          // Logged once per run: the header row is the one thing that would change
          // silently if Brevo reshaped the file.
          console.info(`[email-reconcile] export columns: ${parsed.headers.join(', ')}`);
        }
        collected.push(parsed);
      } catch (error) {
        outcome.problems.push(`Could not read the recipient export: ${describe(error)}`);
      }
    }

    pending = stillPending;
  }

  outcome.pending = pending.map((entry) => entry.type);

  // Anything that arrived in this run makes the detail current, even when it arrives one
  // run after it was asked for.
  if (collected.length > 0) exportedAt = now;

  const events: BrevoWebhookEvent[] = [];

  for (const parsed of collected) {
    const known = hasStatusColumns(parsed.headers);

    // Grouped by event so `eventsFor` can skip whole kinds at once; the per-address
    // "already recorded" filter is what keeps a repeated run from counting twice.
    const byEvent = new Map<string, string[]>();
    for (const row of parsed.rows) {
      for (const event of eventsFromRow(row.values, known)) {
        const emails = byEvent.get(event);
        if (emails) emails.push(row.email);
        else byEvent.set(event, [row.email]);
      }
    }

    for (const [event, emails] of byEvent) {
      events.push(...eventsFor(campaign, event, emails, states));
    }
  }

  if (events.length > 0) {
    // One call for the whole run: one `email_webhook_events` row, one report of what was
    // new. The hash is over the events themselves, so an identical batch is a no-op even
    // if the totals moved for an unrelated reason.
    const bodyHash = sha256(
      `${stateHash}:${events
        .map((event) => `${event.event}:${event.email}`)
        .sort()
        .join('|')}`
    );

    const result = await applyBrevoWebhook({
      provider: 'brevo-reconcile',
      bodyHash,
      events,
      observedAt: now,
    });

    outcome.applied = result.summary.matched;
    outcome.duplicates = result.summary.duplicates;
    outcome.ignored = result.summary.ignored;
  }

  await saveSyncRow({
    campaignId: campaign.id,
    providerCampaignId: campaign.providerCampaignId,
    stats,
    statsAt: now,
    stateHash,
    pending,
    exportedAt,
    runAt: now,
    error: outcome.problems.join(' ') || null,
  });

  return outcome;
}

/* ------------------------------------------------------------------ the walk */

/**
 * Campaigns worth a pull: sent, with a Brevo id, in the last `days` days.
 *
 * The window exists because Brevo's report for an old campaign no longer changes, and a
 * run that re-read last year's mailings spends the account's rate limit on answers it
 * already has. The ordering rotates: the campaign reconciled longest ago goes first, so a
 * run limited to five never starves the sixth.
 *
 * It bounds **consent** as well as statistics: the recipient export is where an
 * unsubscribe is read from, so a click on a campaign older than `days` is never copied
 * into `email_marketing_subscriptions` by this walk. That is a record disagreeing with
 * Brevo, not a second mailing — the click blacklists the contact on Brevo's side, which
 * is what actually stops the address. Widen `days` when the CRM's own list has to be
 * the authority for an older window.
 */
export async function campaignsToReconcile(
  input: { days?: number; limit?: number } = {}
): Promise<CampaignToReconcile[]> {
  const days = Math.min(Math.max(1, input.days ?? 30), 365);
  const limit = Math.min(Math.max(1, input.limit ?? 5), 50);
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const rows = await queryRows<{
    id: string;
    name: string;
    provider_campaign_id: number;
    sent_at: Date | null;
  }>(
    `SELECT c.id, c.name, c.provider_campaign_id, c.sent_at
       FROM email_campaigns c
       LEFT JOIN email_campaign_stat_sync s ON s.campaign_id = c.id
      WHERE c.status = 'sent'
        AND c.provider_campaign_id IS NOT NULL
        AND COALESCE(c.sent_at, c.updated_at) >= ?
      ORDER BY COALESCE(s.last_run_at, '1970-01-01 00:00:00') ASC,
               COALESCE(c.sent_at, c.updated_at) DESC
      LIMIT ?`,
    [since, limit]
  );

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    providerCampaignId: Number(row.provider_campaign_id),
    sentAt: row.sent_at,
  }));
}

export type ReconcileReport = {
  campaigns: ReconcileOutcome[];
  /** Campaigns asked about, and how many came back with nothing new. */
  examined: number;
  unchanged: number;
  applied: number;
  pending: number;
  problems: string[];
};

/**
 * One scheduled pass over the recent campaigns.
 *
 * A campaign that throws is reported and skipped rather than ending the walk: five
 * campaigns in a run and one deleted in Brevo must not stop the other four from being
 * reconciled. `problems` is the run's own answer, not a per-campaign log.
 */
export async function reconcileRecentCampaigns(input: {
  apiKey: string;
  days?: number;
  limit?: number;
  pollAttempts?: number;
  pollIntervalMs?: number;
}): Promise<ReconcileReport> {
  const campaigns = await campaignsToReconcile({ days: input.days, limit: input.limit });

  const report: ReconcileReport = {
    campaigns: [],
    examined: 0,
    unchanged: 0,
    applied: 0,
    pending: 0,
    problems: [],
  };

  for (const campaign of campaigns) {
    try {
      const outcome = await reconcileCampaign({
        apiKey: input.apiKey,
        campaign,
        pollAttempts: input.pollAttempts,
        pollIntervalMs: input.pollIntervalMs,
      });

      report.campaigns.push(outcome);
      report.examined += 1;
      report.applied += outcome.applied;
      report.pending += outcome.pending.length;
      if (outcome.unchanged) report.unchanged += 1;
      for (const problem of outcome.problems) report.problems.push(`${campaign.name}: ${problem}`);
    } catch (error) {
      report.examined += 1;
      report.problems.push(`${campaign.name}: ${describe(error)}`);
    }
  }

  return report;
}


