/**
 * The Brevo API, as far as this application needs it.
 *
 * Only the **marketing campaign** endpoints are used for a real send — a campaign
 * is created, its audience is a list, and Brevo reports opens, clicks and bounces
 * back through a webhook. The transactional endpoint (`/smtp/email`) appears once,
 * for the "send me a test" button, which is the only place a one-off message is
 * wanted rather than a campaign with its own statistics.
 *
 * Every call goes through `request`, which owns the three things that must not be
 * duplicated per endpoint:
 *
 * - the `api-key` header (Brevo's own spelling, not `Authorization: Bearer`);
 * - a hard timeout, so a wedged provider cannot hold a request open;
 * - the mapping from an HTTP failure to a `BrevoError` carrying Brevo's own
 *   `code` and `message`, because "Your account is not validated" is what an
 *   administrator needs to read, not "500".
 *
 * Nothing here reads the database or the request: the key is passed in, so the same
 * module serves the send pipeline, the health check and any future caller.
 */
import 'server-only';

import { MARKETING_WEBHOOK_EVENTS } from '@/lib/email/brevo-events';

const BASE_URL = 'https://api.brevo.com/v3';
const TIMEOUT_MS = 20_000;

/** A Brevo call that did not succeed. `code`/`message` are Brevo's own, when it sent them. */
export class BrevoError extends Error {
  readonly status: number;
  readonly code: string | null;
  /** Worth trying again: a rate limit or a server-side failure, not a bad request. */
  readonly retryable: boolean;

  constructor(message: string, options: { status: number; code?: string | null }) {
    super(message);
    this.name = 'BrevoError';
    this.status = options.status;
    this.code = options.code ?? null;
    this.retryable = options.status === 429 || options.status >= 500;
  }
}

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | undefined>;
};

/** Brevo answers errors as `{ code, message }`; a proxy in front of it may answer HTML. */
async function readError(response: Response): Promise<{ code: string | null; message: string }> {
  const text = await response.text().catch(() => '');
  try {
    const parsed = JSON.parse(text) as { code?: string; message?: string };
    return { code: parsed.code ?? null, message: parsed.message ?? text.slice(0, 300) };
  } catch {
    return { code: null, message: text.slice(0, 300) || response.statusText };
  }
}

async function request<T>(apiKey: string, path: string, options: RequestOptions = {}): Promise<T> {
  if (!apiKey) throw new BrevoError('No Brevo API key is configured.', { status: 0 });

  const url = new URL(`${BASE_URL}${path}`);
  for (const [name, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) url.searchParams.set(name, String(value));
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method ?? 'GET',
      headers: {
        'api-key': apiKey,
        accept: 'application/json',
        ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    throw new BrevoError(
      timedOut
        ? `Brevo did not answer within ${TIMEOUT_MS / 1000}s.`
        : 'Could not reach Brevo. Check the network and try again.',
      { status: 0 }
    );
  }

  // 204 is a success with no body (send, update, delete).
  if (response.status === 204) return undefined as T;

  if (!response.ok) {
    const { code, message } = await readError(response);
    throw new BrevoError(message || `Brevo refused the request (HTTP ${response.status}).`, {
      status: response.status,
      code,
    });
  }

  const text = await response.text();
  if (!text) return undefined as T;

  try {
    return JSON.parse(text) as T;
  } catch {
    throw new BrevoError('Brevo returned a response that is not JSON.', { status: response.status });
  }
}

/* ------------------------------------------------------------------- account */

export type BrevoAccount = {
  email?: string;
  companyName?: string;
  /** `[{ type: 'payAsYouGo' | 'free' | 'subscription', credits?: number }]` */
  plan?: { type?: string; credits?: number; creditsType?: string }[];
};

/** Verifies the key and reports the account behind it — what the health check shows. */
export async function getAccount(apiKey: string): Promise<BrevoAccount> {
  return request<BrevoAccount>(apiKey, '/account');
}

/* -------------------------------------------------------------------- senders */

export type BrevoSender = { id: number; name?: string; email: string; active?: boolean };

/**
 * The individual addresses validated as senders in Brevo.
 *
 * Worth asking for before claiming a message was delivered: Brevo answers `201` for a
 * sender it has not validated and only fails the message afterwards, so the API's
 * success says nothing about whether the address is allowed to send.
 */
export async function listSenders(apiKey: string): Promise<BrevoSender[]> {
  const result = await request<{ senders?: BrevoSender[] }>(apiKey, '/senders');
  return result?.senders ?? [];
}

/** Domains authenticated in Brevo (DKIM/SPF); any address at one of them may send. */
export async function listAuthenticatedDomains(apiKey: string): Promise<string[]> {
  const result = await request<{
    domains?: { domain_name?: string; authenticated?: boolean; verified?: boolean }[];
  }>(apiKey, '/senders/domains');

  return (result?.domains ?? [])
    .filter((domain) => Boolean(domain.domain_name) && domain.authenticated !== false)
    .map((domain) => String(domain.domain_name).toLowerCase());
}

export type SenderStanding = {
  validated: boolean;
  /** Why the address cannot send, in a sentence an administrator can act on. */
  reason: string | null;
};

/**
 * Whether Brevo will actually transmit mail from this address.
 *
 * Two ways to qualify: the address itself is a validated sender, or its domain is
 * authenticated — in which case every address at that domain is covered.
 */
export function describeSenderStanding(input: {
  senderEmail: string;
  senders: BrevoSender[];
  domains: string[];
}): SenderStanding {
  const email = input.senderEmail.trim().toLowerCase();
  if (!email) {
    return { validated: false, reason: 'No sender address is saved, so no email can be sent.' };
  }

  const listed = input.senders.some(
    (sender) => String(sender.email ?? '').toLowerCase() === email && sender.active !== false
  );
  if (listed) return { validated: true, reason: null };

  const domain = email.split('@')[1] ?? '';
  if (domain && input.domains.includes(domain)) return { validated: true, reason: null };

  return {
    validated: false,
    reason: `${email} is not a validated sender in Brevo and ${
      domain || 'its domain'
    } is not an authenticated domain there, so Brevo accepts messages from it and then fails them before delivery. Add ${email} under Senders in Brevo, or authenticate ${domain || 'the domain'}.`,
  };
}

/* ------------------------------------------------------------------- webhooks */

export type BrevoWebhook = {
  id: number;
  /** `marketing` for campaign statistics, `transactional` for one-off sends. */
  type?: string;
  url?: string;
  description?: string;
  events?: string[];
  auth?: { type?: string; token?: string };
};

/**
 * One webhook, by the id Brevo returned when it was created.
 *
 * There is no usable "list webhooks" call to fall back on: `GET /v3/webhooks` answers
 * `400 document_not_found` on this account, because it is routed to this handler without
 * an id. The id is therefore stored by the caller and asked for individually. `null`
 * means Brevo no longer has it — deleted from the dashboard, or replaced by someone else.
 */
export async function getWebhook(apiKey: string, webhookId: number): Promise<BrevoWebhook | null> {
  try {
    return await request<BrevoWebhook>(apiKey, `/webhooks/${webhookId}`);
  } catch (error) {
    if (
      error instanceof BrevoError &&
      (error.status === 404 || error.code === 'document_not_found')
    ) {
      return null;
    }
    throw error;
  }
}

type WebhookInput = {
  url: string;
  token: string;
  description?: string;
  events?: readonly string[];
};

/** The fields create and update share. `type` is not one of them — see `create`. */
function webhookFields(input: WebhookInput) {
  return {
    description: input.description ?? 'CRM campaign statistics',
    url: input.url,
    // The same string the CRM stores and checks on every delivery. `bearer` is the only
    // type that carries a value Brevo cannot guess, so a leaked URL is not enough to post
    // fake opens into a campaign.
    auth: { type: 'bearer', token: input.token },
    events: [...(input.events ?? MARKETING_WEBHOOK_EVENTS)],
  };
}

/** Creates a marketing webhook and returns the id Brevo assigned it. */
export async function createMarketingWebhook(apiKey: string, input: WebhookInput): Promise<number> {
  const result = await request<{ id: number }>(apiKey, '/webhooks', {
    method: 'POST',
    // `type` exists only on create; the update endpoint has no such field.
    body: { type: 'marketing', ...webhookFields(input) },
  });
  return result.id;
}

/** Replacing an existing webhook in place, so pressing register twice leaves one. */
export async function updateMarketingWebhook(
  apiKey: string,
  webhookId: number,
  input: WebhookInput
): Promise<void> {
  await request<void>(apiKey, `/webhooks/${webhookId}`, {
    method: 'PUT',
    body: webhookFields(input),
  });
}

/* -------------------------------------------------------------------- folders */

export type BrevoFolder = { id: number; name: string; uniqueSubscribers?: number };

/**
 * The folders a list may be filed under.
 *
 * A dedicated folder ("CRM campaigns") is how the lists this application creates stay
 * apart from whatever else is in the account, so pruning can find them by folder
 * rather than by a naming convention that a user could defeat by renaming a list.
 */
export async function listFolders(apiKey: string): Promise<BrevoFolder[]> {
  const result = await request<{ folders?: BrevoFolder[] }>(apiKey, '/contacts/folders', {
    query: { limit: 50, offset: 0, sort: 'desc' },
  });
  return result?.folders ?? [];
}

export async function createFolder(apiKey: string, name: string): Promise<number> {
  const result = await request<{ id: number }>(apiKey, '/contacts/folders', {
    method: 'POST',
    body: { name },
  });
  return result.id;
}

/* ---------------------------------------------------------------------- lists */

export type BrevoList = {
  id: number;
  name: string;
  uniqueSubscribers?: number;
  totalSubscribers?: number;
};

export async function getList(apiKey: string, listId: number): Promise<BrevoList | null> {
  try {
    return await request<BrevoList>(apiKey, `/contacts/lists/${listId}`);
  } catch (error) {
    if (error instanceof BrevoError && error.status === 404) return null;
    throw error;
  }
}

/**
 * Creates the list one campaign's audience lives in.
 *
 * The id is stored on the campaign before the import starts, so a resumed send
 * reuses the list it already created instead of making a second one — which is what
 * keeps a retry from adding every contact to the account a second time.
 */
export async function createList(
  apiKey: string,
  input: { name: string; folderId: number }
): Promise<BrevoList> {
  return request<BrevoList>(apiKey, '/contacts/lists', {
    method: 'POST',
    body: { name: input.name, folderId: input.folderId },
  });
}

/** Deleting a list removes its **memberships**, not the contacts themselves. */
export async function deleteList(apiKey: string, listId: number): Promise<void> {
  try {
    await request<void>(apiKey, `/contacts/lists/${listId}`, { method: 'DELETE' });
  } catch (error) {
    // Already gone: pruning is idempotent, so this is the desired end state.
    if (error instanceof BrevoError && error.status === 404) return;
    throw error;
  }
}

/* ------------------------------------------------------------------- contacts */

export type BrevoContactInput = {
  email: string;
  attributes?: { FIRSTNAME?: string; LASTNAME?: string; COMPANY?: string };
};

/**
 * Starts an asynchronous import into one list.
 *
 * Returns only `{ processId }` — Brevo does the work in the background, so the contacts
 * are *not* in the list the moment this returns.
 *
 * There is deliberately no `getImportStatus` companion. `GET /v3/contacts/import/{id}`
 * is not routed: every id tried against the live account answers
 * `404 {"code":"not_found","message":"Invalid route/ method passed"}`, the same gap as
 * `GET /v3/webhooks` (see `getWebhook`). Polling that path does not fail the import, it
 * fails the *send* — which is exactly how a run once died after its contacts had already
 * been imported. The pipeline therefore treats the list's own subscriber count as the
 * completion signal and ignores the process id.
 *
 * `updateExistingContacts` is on so a contact that already exists is added to the list
 * instead of being rejected as a duplicate.
 */
export async function importContacts(
  apiKey: string,
  input: { listId: number; contacts: BrevoContactInput[] }
): Promise<{ processId: number }> {
  return request<{ processId: number }>(apiKey, '/contacts/import', {
    method: 'POST',
    body: {
      listIds: [input.listId],
      emailBlacklist: false,
      smsBlacklist: false,
      updateExistingContacts: true,
      emptyContactsAttributes: false,
      jsonBody: input.contacts,
    },
  });
}

/* ------------------------------------------------------------------ campaigns */

export type BrevoCampaignInput = {
  name: string;
  subject: string;
  sender: { name: string; email: string };
  htmlContent: string;
  listId: number;
  replyTo?: string;
  previewText?: string;
};

/**
 * The campaign body, shared by create and update.
 *
 * Deliberately minimal. Three fields this application would like to send are refused by
 * this Brevo account, each with a different status, and each one cost a real send:
 *
 * - **`tag`** answers `405 method_not_allowed "You are not allowed to avail tag option
 *   for your campaign"` — campaign tagging is not enabled on the plan, and Brevo stores
 *   `"tag": ""` on a campaign created without it. Events are therefore correlated on
 *   Brevo's own campaign id, which `email_campaigns.provider_campaign_id` already holds
 *   and which the webhook reads back as `campaign_id`.
 * - **`replyTo`** is a plain address string. The `{ email, name }` object answers
 *   `400 invalid_parameter "ReplyTo email should be valid"`; that shape belongs to the
 *   transactional `/smtp/email` call, which is why it still appears in `sendTestEmail`
 *   below. The two endpoints disagree — do not "tidy" one into the other.
 *
 * `previewText` is sent only when set, because Brevo stores `""` rather than omitting an
 * empty one.
 */
function campaignBody(input: BrevoCampaignInput) {
  return {
    name: input.name,
    subject: input.subject,
    sender: input.sender,
    replyTo: input.replyTo || undefined,
    htmlContent: input.htmlContent,
    previewText: input.previewText || undefined,
    recipients: { listIds: [input.listId] },
  };
}

export async function createCampaign(apiKey: string, input: BrevoCampaignInput): Promise<number> {
  const result = await request<{ id: number }>(apiKey, '/emailCampaigns', {
    method: 'POST',
    body: campaignBody(input),
  });
  return result.id;
}

export async function updateCampaign(
  apiKey: string,
  campaignId: number,
  input: BrevoCampaignInput
): Promise<void> {
  await request<void>(apiKey, `/emailCampaigns/${campaignId}`, {
    method: 'PUT',
    body: campaignBody(input),
  });
}

/** Sends an existing campaign now. Brevo answers 204 — the send itself is asynchronous. */
export async function sendCampaignNow(apiKey: string, campaignId: number): Promise<void> {
  await request<void>(apiKey, `/emailCampaigns/${campaignId}/sendNow`, { method: 'POST' });
}

/**
 * Brevo's own counters for one campaign, from `statistics.globalStats`.
 *
 * Every field is optional because Brevo omits the ones it has nothing to say about,
 * and because this is JSON from somebody else's API: a missing key must read as
 * "unknown", never as zero that then gets displayed as a fact.
 *
 * `viewed` counts opens and `uniqueViews` counts people — Brevo's own naming, and the
 * difference the campaign page has to show rather than hide. `uniqueClicks` is people
 * and `clickers` is Brevo's own count of them (identical in practice; the first is
 * kept because the schema documents it).
 */
export type BrevoCampaignStatistics = {
  sent?: number;
  delivered?: number;
  /** Opens, counting an address that opened twice twice. */
  viewed?: number;
  /** Distinct addresses that opened. */
  uniqueViews?: number;
  /** Opens Brevo attributes to Apple Mail's privacy proxy fetching the images. */
  appleMppOpens?: number;
  /** Opens that could not be attributed to a known link/image fetch. */
  estimatedViews?: number;
  clickers?: number;
  uniqueClicks?: number;
  hardBounces?: number;
  softBounces?: number;
  /** Brevo spells "unsubscribes" with a plural it does not use anywhere else. */
  unsubscriptions?: number;
  unsubscribed?: number;
  complaints?: number;
  opensRate?: number;
  trackableViews?: number;
  trackableViewsRate?: number;
};

export type BrevoCampaign = {
  id: number;
  name?: string;
  status?: string;
  subject?: string;
  statistics?: { globalStats?: BrevoCampaignStatistics };
};

export async function getCampaign(apiKey: string, campaignId: number): Promise<BrevoCampaign | null> {
  try {
    return await request<BrevoCampaign>(apiKey, `/emailCampaigns/${campaignId}`);
  } catch (error) {
    if (error instanceof BrevoError && error.status === 404) return null;
    throw error;
  }
}

/**
 * The report Brevo keeps for a sent campaign.
 *
 * This is what makes statistics possible at all for a CRM that the internet cannot
 * reach: nothing is pushed here, so the numbers have to be fetched. Returning `null`
 * for a campaign Brevo no longer has keeps a deleted campaign from looking like a
 * failure on the page.
 */
export async function getCampaignStatistics(
  apiKey: string,
  campaignId: number
): Promise<BrevoCampaignStatistics | null> {
  const campaign = await getCampaign(apiKey, campaignId);
  return campaign?.statistics?.globalStats ?? null;
}

/** The subsets `POST /emailCampaigns/{id}/exportRecipients` accepts. */
export type BrevoRecipientExportType =
  | 'all'
  | 'openers'
  | 'nonOpeners'
  | 'clickers'
  | 'nonClickers'
  | 'hardBounces'
  | 'softBounces'
  | 'unsubscribed';

/**
 * Starts an asynchronous export of one campaign's recipients, filtered to one subset.
 *
 * `202` and a `processId`: the file is not ready when this returns. `campaign_processing`
 * (`400`) means Brevo is still finishing the send, and is a "try later", not a failure —
 * the caller records it and asks again on the next run.
 */
export async function exportCampaignRecipients(
  apiKey: string,
  campaignId: number,
  recipientsType: BrevoRecipientExportType
): Promise<{ processId: number }> {
  return request<{ processId: number }>(apiKey, `/emailCampaigns/${campaignId}/exportRecipients`, {
    method: 'POST',
    body: { recipientsType },
  });
}

export type BrevoProcess = {
  id: number;
  name?: string;
  status?: string;
  /** Present once a completed export has a file to download. */
  export_url?: string;
};

/**
 * One background process, by id.
 *
 * The path is `/processes`, plural — `/process/{id}` answers `not_found` on this
 * account, the same routing gap `GET /webhooks` has. This is the only way to learn that
 * an export has finished, because the `notifyURL` callback would have to reach a CRM
 * that the internet cannot see, which is the whole problem being solved.
 */
export async function getProcess(apiKey: string, processId: number): Promise<BrevoProcess | null> {
  try {
    return await request<BrevoProcess>(apiKey, `/processes/${processId}`);
  } catch (error) {
    if (error instanceof BrevoError && error.status === 404) return null;
    throw error;
  }
}

/** A finished export's CSV file. The URL is pre-signed S3, so it takes no `api-key`. */
export async function downloadExport(url: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS * 3) });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    throw new BrevoError(
      timedOut ? 'The export file did not download in time.' : 'Could not download the export file.',
      { status: 0 }
    );
  }
  if (!response.ok) {
    throw new BrevoError(`The export file is no longer available (HTTP ${response.status}).`, {
      status: response.status,
    });
  }
  return response.text();
}


/* ------------------------------------------------------------- transactional */

export type BrevoTransactionalEvent = { name: string; time?: string };

export type BrevoTransactionalTrace = {
  uuid: string;
  /** Event names in Brevo's own words: `sent`, `delivered`, `error`, `opened`, … */
  events: string[];
};

/**
 * What actually happened to one transactional message.
 *
 * `POST /smtp/email` answers `201` and hands back a message id *before* Brevo decides
 * whether to transmit. When the sender is not validated the message id still comes
 * back, and the failure lands in the message's own event log — which is the only place
 * the difference between "sent" and "thrown away" can be seen. Returning `null` means
 * the log has not caught up yet, not that anything is wrong.
 */
export async function getTransactionalTrace(
  apiKey: string,
  input: { email: string; messageId: string }
): Promise<BrevoTransactionalTrace | null> {
  const list = await request<{
    transactionalEmails?: { uuid: string; messageId?: string }[];
  }>(apiKey, '/smtp/emails', { query: { messageId: input.messageId, limit: 1 } });

  const uuid = list?.transactionalEmails?.[0]?.uuid;
  if (!uuid) return null;

  const detail = await request<{ events?: BrevoTransactionalEvent[] }>(apiKey, `/smtp/emails/${uuid}`);
  return { uuid, events: (detail?.events ?? []).map((event) => event.name) };
}

/**
 * One test message, to one address.
 *
 * Deliberately not a campaign: a test must not create statistics, spend a campaign
 * slot or add its recipient to a list. This is the only transactional call in the
 * application, and it is reachable only from the composer's "send a test" button.
 */
export async function sendTestEmail(
  apiKey: string,
  input: {
    to: string;
    subject: string;
    htmlContent: string;
    sender: { name: string; email: string };
    replyTo?: string;
  }
): Promise<{ messageId?: string }> {
  return request<{ messageId?: string }>(apiKey, '/smtp/email', {
    method: 'POST',
    body: {
      sender: input.sender,
      to: [{ email: input.to }],
      replyTo: input.replyTo ? { email: input.replyTo } : undefined,
      subject: input.subject,
      htmlContent: input.htmlContent,
    },
  });
}
