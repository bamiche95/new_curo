/**
 * The send: from a composed campaign to a mailing Brevo has accepted.
 *
 * Six steps, each of which records what it finished, so the whole thing can be run
 * again from wherever it stopped:
 *
 * 1. **authorise** — administrators only, re-checked here;
 * 2. **folder** — find or create the folder campaign lists are filed under;
 * 3. **audience** — freeze the report's recipients (`prepareCampaignAudience`);
 * 4. **list + import** — create one Brevo list for this campaign, import the
 *    addresses into it, and wait until Brevo reports the import done;
 * 5. **campaign** — create the marketing campaign in Brevo, tagged with this
 *    campaign's id;
 * 6. **send** — `sendNow`, then record it: status, recipients, and one
 *    `CAMPAIGN_SENT` row per customer on their Updates tab.
 *
 * Every provider failure is caught and turned into a sentence an administrator can
 * act on, with the campaign left in `failed` (retryable) rather than in a state that
 * claims it was sent. Nothing here sends the same campaign twice: the list id and the
 * provider campaign id are stored as they are created, and `sendNow` is only reached
 * when the campaign is not already `sent`.
 */
import 'server-only';

import { verifySession } from '@/lib/auth/dal';
import type { CampaignStatus } from '@/lib/campaign-status';
import {
  listExpiredCampaignLists,
  listQueuedRecipients,
  loadPipelineCampaign,
  markCampaignSent,
  markListPruned,
  setCampaignList,
  setCampaignProviderId,
  setCampaignStep,
} from '@/lib/data/campaign-run';
import { prepareCampaignAudience } from '@/lib/data/campaigns';
import {
  getBrevoCredentials,
  setListFolderId,
  type BrevoCredentials,
} from '@/lib/data/email-settings';
import { run } from '@/lib/db';
import {
  BrevoError,
  createCampaign,
  createFolder,
  createList,
  deleteList,
  getImportStatus,
  getList,
  importContacts,
  listFolders,
  sendCampaignNow,
  type BrevoContactInput,
} from '@/lib/email/brevo';
import { renderCampaignHtml } from '@/lib/email/render';

/** The name of the Brevo folder every campaign list is filed under. */
const LIST_FOLDER_NAME = 'CRM campaigns';

/** Addresses per import call: large enough to be quick, small enough to be a valid body. */
const IMPORT_BATCH = 500;

/** How long to wait for Brevo to finish an import, and how often to ask. */
const IMPORT_POLLS = 5;
const IMPORT_POLL_MS = 1_500;

export type CampaignSendResult = {
  ok: boolean;
  status: CampaignStatus;
  /** Which step the run reached, in the words the campaign page uses. */
  step: string;
  message: string;
  total?: number;
  sendable?: number;
  skipped?: number;
  listId?: number | null;
  providerCampaignId?: number | null;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A message for the person who pressed Send, from whatever Brevo said. */
function describeFailure(error: unknown): string {
  if (error instanceof BrevoError) {
    const suffix = error.code ? ` (${error.code})` : '';
    if (error.status === 401) {
      return 'Brevo rejected the API key. Check it in Settings, Email and campaigns.';
    }
    if (error.status === 404) return `Brevo could not find what this campaign refers to${suffix}.`;
    return `${error.message}${suffix}`;
  }
  if (error instanceof Error) return error.message;
  return 'Something went wrong while talking to Brevo.';
}

/** Records the step that failed, so the campaign page can say exactly where it stopped. */
async function fail(
  campaignId: string,
  step: CampaignStatus,
  message: string
): Promise<CampaignSendResult> {
  await setCampaignStep(campaignId, 'failed', { failedReason: message });
  return { ok: false, status: 'failed', step: step, message };
}

/**
 * The folder campaign lists live in, created on first use.
 *
 * Stored on the connection so every later send finds it without another lookup. The
 * folder is what keeps these lists identifiable in an account that may already hold
 * hand-made ones.
 */
export async function ensureListFolder(credentials: BrevoCredentials): Promise<number> {
  if (credentials.listFolderId !== null) return credentials.listFolderId;

  const folders = await listFolders(credentials.apiKey);
  const existing = folders.find((folder) => folder.name === LIST_FOLDER_NAME);
  const folderId = existing ? existing.id : await createFolder(credentials.apiKey, LIST_FOLDER_NAME);
  await setListFolderId(folderId);
  return folderId;
}

/**
 * Deletes provider lists whose retention date has passed.
 *
 * Opportunistic: it runs at the start of a send, ignores its own failures, and never
 * touches the campaign being sent. Deleting a Brevo list removes the *membership*, not
 * the contact, which is why this is safe to do automatically.
 */
export async function pruneExpiredLists(apiKey: string): Promise<number> {
  let pruned = 0;
  try {
    for (const expired of await listExpiredCampaignLists(3)) {
      await deleteList(apiKey, expired.listId);
      await markListPruned(expired.id);
      pruned += 1;
    }
  } catch (error) {
    console.warn('[campaigns] pruning provider lists failed:', describeFailure(error));
  }
  return pruned;
}

/**
 * One `CAMPAIGN_SENT` row per customer, on their Updates tab.
 *
 * A single `INSERT … SELECT` over the frozen audience, guarded by `NOT EXISTS` so a
 * resumed send cannot write the row twice. `field_name` stays NULL because
 * `TRAIL_VISIBLE` hides quote field-level rows by exactly that column, and a campaign
 * is not a quote's field. The description names the address the customer was reached
 * at, which is the only fact worth keeping once the campaign row itself is gone from
 * sight.
 */
export async function recordCampaignSentActivity(input: {
  campaignId: string;
  campaignName: string;
  actorId: string;
}): Promise<number> {
  const result = await run(
    `INSERT INTO customer_activity
       (id, customer_id, action, entity_type, entity_id, field_name,
        old_value, new_value, description, actor_id, created_at)
     SELECT UUID(), r.customer_id, 'CAMPAIGN_SENT', 'CAMPAIGN', ?, NULL,
            NULL, ?, CONCAT('Campaign "', ?, '" was emailed to ', r.email), ?, ?
       FROM (SELECT customer_id, MIN(email) AS email
               FROM email_campaign_recipients
              WHERE campaign_id = ?
                AND status <> 'skipped'
                AND customer_id IS NOT NULL
              GROUP BY customer_id) r
      WHERE NOT EXISTS (
        SELECT 1 FROM customer_activity ca
         WHERE ca.customer_id = r.customer_id
           AND ca.entity_type = 'CAMPAIGN'
           AND ca.entity_id = ?
           AND ca.action = 'CAMPAIGN_SENT')`,
    [
      input.campaignId,
      input.campaignName,
      input.campaignName,
      input.actorId,
      new Date(),
      input.campaignId,
      input.campaignId,
    ]
  );

  return result.affectedRows;
}

/** Brevo's body for one address: the name is split so the mail can greet a person. */
function contactFor(recipient: { email: string; name: string | null }): BrevoContactInput {
  const name = (recipient.name ?? '').trim();
  if (!name) return { email: recipient.email };

  const [first, ...rest] = name.split(/\s+/);
  return {
    email: recipient.email,
    attributes: rest.length > 0 ? { FIRSTNAME: first, LASTNAME: rest.join(' ') } : { FIRSTNAME: first },
  };
}

/**
 * Creates the campaign's provider list, or reuses the one it already has.
 *
 * Reuse matters: a resumed run that made a second list would leave the first one full
 * of contacts and would make the retention promise ("the list is deleted after N
 * days") apply to a list nothing points at.
 */
async function ensureCampaignList(input: {
  credentials: BrevoCredentials;
  campaign: { id: string; name: string; providerListId: number | null };
  folderId: number;
  sendable: number;
}): Promise<{ listId: number; listName: string }> {
  const { credentials, campaign } = input;

  if (campaign.providerListId !== null) {
    const existing = await getList(credentials.apiKey, campaign.providerListId);
    if (existing) {
      return { listId: existing.id, listName: existing.name };
    }
    // The list was deleted in Brevo: make another rather than fail the send.
  }

  const listName = `Campaign ${campaign.name}`.slice(0, 190);
  const created = await createList(credentials.apiKey, { name: listName, folderId: input.folderId });
  const expiresAt = new Date(Date.now() + credentials.listRetentionDays * 86_400_000);
  await setCampaignList({
    id: campaign.id,
    listId: created.id,
    listName: created.name || listName,
    expiresAt,
  });

  return { listId: created.id, listName: created.name || listName };
}

/**
 * Pushes the audience into the list, then waits for Brevo to finish.
 *
 * The import is asynchronous: `POST /contacts/import` answers with a process id and a
 * `queued` status, so an import that is still running is *not* a failure. The step
 * ends `importing` and the whole run can be repeated — the next attempt polls and
 * continues, which is why the list's subscriber count (not an in-memory flag) is what
 * decides whether the step is done.
 */
async function importAudience(input: {
  credentials: BrevoCredentials;
  campaignId: string;
  listId: number;
  sendable: number;
}): Promise<{ ok: true } | { ok: false; message: string }> {
  const { credentials, listId } = input;

  // Already in the list (a resume, or a send that stopped after importing): importing
  // the same addresses again would be wasted calls.
  const before = await getList(credentials.apiKey, listId);
  if (Number(before?.totalSubscribers ?? 0) >= input.sendable && input.sendable > 0) {
    return { ok: true };
  }

  const recipients = await listQueuedRecipients(input.campaignId);
  let lastProcessId: number | null = null;

  for (let start = 0; start < recipients.length; start += IMPORT_BATCH) {
    const batch = recipients.slice(start, start + IMPORT_BATCH);
    const { processId } = await importContacts(credentials.apiKey, {
      listId,
      contacts: batch.map(contactFor),
    });
    lastProcessId = processId;
  }

  // Brevo imports in the background. A few seconds of polling is enough for the small
  // audiences this CRM sends; anything longer leaves the step resumable instead of
  // holding the request open.
  if (lastProcessId !== null) {
    for (let attempt = 0; attempt < IMPORT_POLLS; attempt += 1) {
      const status = await getImportStatus(credentials.apiKey, lastProcessId);
      if (status.status === 'completed') break;
      await sleep(IMPORT_POLL_MS);
    }
  }

  const after = await getList(credentials.apiKey, listId);
  const inList = Number(after?.totalSubscribers ?? 0);
  if (inList >= input.sendable) return { ok: true };

  return {
    ok: false,
    message: `Brevo is still importing the audience (${inList} of ${input.sendable} in the list). Run the send again in a moment.`,
  };
}

/**
 * Runs (or resumes) the send.
 *
 * The entry point behind `POST /api/campaigns/[id]/send`. It is safe to call again
 * after any failure: every step records what it finished, every provider object it
 * creates is stored, and `sendNow` is never reached for a campaign already marked
 * `sent`. That is what makes the button say "Try again" rather than "Start over".
 */
export async function runCampaignSend(input: {
  campaignId: string;
  /** Origin of this application, for the unsubscribe link in the footer. */
  baseUrl: string;
}): Promise<CampaignSendResult> {
  const user = await verifySession();
  if (!user.isAdmin) {
    return {
      ok: false,
      status: 'draft',
      step: 'authorise',
      message: 'Only an administrator can send campaigns.',
    };
  }

  // The campaign is loaded before the credentials are: "already sent" is a fact that
  // does not depend on Brevo still being reachable, and a finished campaign must not
  // report a connection problem.
  const campaign = await loadPipelineCampaign(input.campaignId);
  if (!campaign) {
    return {
      ok: false,
      status: 'draft',
      step: 'load',
      message: 'That campaign no longer exists.',
    };
  }
  if (campaign.status === 'sent') {
    return {
      ok: true,
      status: 'sent',
      step: 'send',
      message: 'This campaign has already been sent.',
      providerCampaignId: campaign.providerCampaignId,
      listId: campaign.providerListId,
    };
  }
  if (campaign.status === 'cancelled') {
    return {
      ok: false,
      status: 'cancelled',
      step: 'authorise',
      message: 'This campaign was cancelled. Compose a new one to send it again.',
    };
  }

  let credentials: BrevoCredentials;
  try {
    credentials = await getBrevoCredentials();
  } catch (error) {
    return { ok: false, status: campaign.status, step: 'connection', message: describeFailure(error) };
  }

  // Opportunistic housekeeping, never fatal: a stale list is a tidiness problem.
  await pruneExpiredLists(credentials.apiKey);

  let folderId: number;
  try {
    folderId = await ensureListFolder(credentials);
  } catch (error) {
    return fail(campaign.id, 'preparing', describeFailure(error));
  }

  const snapshot = await prepareCampaignAudience(campaign.id);
  if (!snapshot.ok) return fail(campaign.id, 'preparing', snapshot.error);

  let list: { listId: number; listName: string };
  try {
    list = await ensureCampaignList({
      credentials,
      campaign,
      folderId,
      sendable: snapshot.sendable,
    });
  } catch (error) {
    return fail(campaign.id, 'importing', describeFailure(error));
  }

  const needsImport = !['ready', 'created', 'sending'].includes(campaign.status);
  if (needsImport) {
    await setCampaignStep(campaign.id, 'importing');
    try {
      const imported = await importAudience({
        credentials,
        campaignId: campaign.id,
        listId: list.listId,
        sendable: snapshot.sendable,
      });
      if (!imported.ok) {
        // Not a failure: Brevo is still working. The campaign stays resumable here.
        return {
          ok: false,
          status: 'importing',
          step: 'import',
          message: imported.message,
          total: snapshot.total,
          sendable: snapshot.sendable,
          skipped: snapshot.skipped,
          listId: list.listId,
          providerCampaignId: campaign.providerCampaignId,
        };
      }
    } catch (error) {
      return fail(campaign.id, 'importing', describeFailure(error));
    }
    await setCampaignStep(campaign.id, 'ready');
  }

  const html = renderCampaignHtml({
    bodyHtml: campaign.htmlBody,
    subject: campaign.subject,
    preheader: campaign.preheader,
    baseUrl: input.baseUrl,
  });

  const providerInput = {
    name: campaign.name.slice(0, 150),
    subject: campaign.subject,
    sender: { name: credentials.senderName, email: credentials.senderEmail },
    htmlContent: html,
    tag: campaign.id,
    listId: list.listId,
    replyTo: credentials.replyTo ?? undefined,
    previewText: campaign.preheader ?? undefined,
  };

  let providerCampaignId = campaign.providerCampaignId;
  if (providerCampaignId === null) {
    try {
      providerCampaignId = await createCampaign(credentials.apiKey, providerInput);
      await setCampaignProviderId(campaign.id, providerCampaignId);
    } catch (error) {
      return fail(campaign.id, 'created', describeFailure(error));
    }
  }

  await setCampaignStep(campaign.id, 'created');

  try {
    await setCampaignStep(campaign.id, 'sending');
    await sendCampaignNow(credentials.apiKey, providerCampaignId);
  } catch (error) {
    return fail(campaign.id, 'sending', describeFailure(error));
  }

  await markCampaignSent(campaign.id);
  await recordCampaignSentActivity({
    campaignId: campaign.id,
    campaignName: campaign.name,
    actorId: user.id,
  });

  return {
    ok: true,
    status: 'sent',
    step: 'send',
    message: `Brevo accepted the campaign for ${snapshot.sendable} address(es). Opens and clicks will arrive in the campaign's own history.`,
    total: snapshot.total,
    sendable: snapshot.sendable,
    skipped: snapshot.skipped,
    listId: list.listId,
    providerCampaignId,
  };
}



