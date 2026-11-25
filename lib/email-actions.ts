'use server';

import { randomBytes } from 'node:crypto';

import { revalidatePath } from 'next/cache';

import { verifySession } from '@/lib/auth/dal';
import {
  getBrevoCredentials,
  getWebhookId,
  loadEmailProviderSettings,
  recordProviderCheck,
  saveEmailProviderSettings,
  setListFolderId,
  setWebhookId,
  setWebhookToken,
  type SaveEmailSettingsInput,
} from '@/lib/data/email-settings';
import {
  BrevoError,
  createMarketingWebhook,
  describeSenderStanding,
  getAccount,
  getTransactionalTrace,
  getWebhook,
  listAuthenticatedDomains,
  listSenders,
  sendTestEmail,
  updateMarketingWebhook,
  type BrevoTransactionalTrace,
} from '@/lib/email/brevo';
import { describeWebhookStanding, type WebhookStanding } from '@/lib/email/brevo-events';
import { ensureListFolder, pruneExpiredLists } from '@/lib/email/campaign-send';
import { brevoWebhookUrl, publicOriginProblem, requestOrigin } from '@/lib/email/origin';
import { renderCampaignHtml, unsubscribeUrl } from '@/lib/email/render';

/** Shape of the settings form's result, consumed by `useActionState`. */
export type EmailSettingsFormState = {
  error?: string;
  success?: string;
  /** What was typed, echoed back so a rejected submit loses nothing. */
  values?: Record<string, string>;
};

/** The connection check's answer, shown beside the button that ran it. */
export type ConnectionCheckResult = {
  ok: boolean;
  message: string;
  account?: string;
  credits?: number | null;
  folderId?: number;
  folderName?: string;
  /** Something that will stop real mail being delivered even though the key works. */
  warning?: string;
  /** Whether Brevo reports campaign statistics back to this CRM, and what to do if not. */
  webhook?: WebhookStanding;
};

/**
 * Saves the connection.
 *
 * The secrets are posted only when someone types a new one; an empty field means
 * "leave the saved value alone", which is why clearing the box cannot wipe the key.
 */
export async function saveEmailSettingsAction(
  _previous: EmailSettingsFormState,
  formData: FormData
): Promise<EmailSettingsFormState> {
  const input: SaveEmailSettingsInput = {
    apiKey: String(formData.get('apiKey') ?? ''),
    webhookToken: String(formData.get('webhookToken') ?? ''),
    senderName: String(formData.get('senderName') ?? ''),
    senderEmail: String(formData.get('senderEmail') ?? ''),
    replyTo: String(formData.get('replyTo') ?? ''),
    listFolderId: String(formData.get('listFolderId') ?? ''),
    listRetentionDays: String(formData.get('listRetentionDays') ?? ''),
    consentPolicy: String(formData.get('consentPolicy') ?? 'opt_out'),
    dailyLimit: String(formData.get('dailyLimit') ?? ''),
    testRecipient: String(formData.get('testRecipient') ?? ''),
  };

  const result = await saveEmailProviderSettings(input);

  revalidatePath('/settings/email');
  revalidatePath('/settings');
  revalidatePath('/campaigns');

  if (!result.ok) {
    return {
      error: result.error,
      values: {
        senderName: input.senderName ?? '',
        senderEmail: input.senderEmail ?? '',
        replyTo: input.replyTo ?? '',
        listFolderId: input.listFolderId ?? '',
        listRetentionDays: input.listRetentionDays ?? '',
        consentPolicy: input.consentPolicy ?? 'opt_out',
        dailyLimit: input.dailyLimit ?? '',
        testRecipient: input.testRecipient ?? '',
      },
    };
  }

  return { success: 'Connection details saved.' };
}

/** Turns a provider failure into the sentence the screen shows. */
function describeBrevoError(error: unknown): string {
  if (error instanceof BrevoError) {
    if (error.status === 401) return 'Brevo rejected the API key. Check it, then try again.';
    return error.code ? `${error.message} (${error.code})` : error.message;
  }
  return error instanceof Error ? error.message : 'The check could not be completed.';
}

/**
 * Whether Brevo will transmit from the saved sender address.
 *
 * A working API key and an unusable sender are not a contradiction: Brevo answers
 * `201` for a message it then fails, so the key check goes green while nothing is
 * delivered. Asking Brevo which senders and domains it has validated is the only way
 * to tell the two apart, and it belongs beside the key check rather than in a README.
 *
 * Returns `null` when the address is fine, or the sentence to show when it is not.
 */
async function senderWarning(apiKey: string, senderEmail: string): Promise<string | null> {
  if (!senderEmail) return 'No sender address is saved, so no email can be sent.';

  try {
    const [senders, domains] = await Promise.all([listSenders(apiKey), listAuthenticatedDomains(apiKey)]);
    return describeSenderStanding({ senderEmail, senders, domains }).reason;
  } catch {
    // A warning that cannot be computed must not turn a working connection red.
    return null;
  }
}

/**
 * The transactional log is written well after the 201 — tens of seconds, in practice.
 *
 * Two attempts a moment apart catch the common case without holding the button down for
 * a minute; when it returns `null` the caller falls back to the sender verdict, which is
 * available immediately and is what actually explains a non-delivery.
 */
async function waitForTransactionalTrace(
  apiKey: string,
  input: { email: string; messageId: string }
): Promise<BrevoTransactionalTrace | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const trace = await getTransactionalTrace(apiKey, input).catch(() => null);
    if (trace) return trace;
    await new Promise((resolve) => setTimeout(resolve, 1_500));
  }
  return null;
}

/**
 * Whether Brevo is wired up to report campaign statistics back to this CRM.
 *
 * A working key and a webhook nobody ever registered look identical on a campaign page:
 * both give a campaign that went out and has no opens. Asking Brevo about the webhook
 * this CRM created, and comparing its address with the one this deployment serves, is the
 * only way to tell the two apart.
 *
 * `unreachable` is the answer `publicOriginProblem` already gave for this deployment's
 * own address. When it is set, no webhook can ever work, so the standing is `pulled` —
 * statistics come from `lib/email/campaign-reconcile.ts` instead — and reporting
 * "missing" would send somebody to repeat a step that cannot succeed.
 *
 * Returns `null` when the question could not be answered, so an unreadable answer never
 * turns a working connection red.
 */
async function webhookStanding(
  apiKey: string,
  unreachable: string | null
): Promise<WebhookStanding | null> {
  try {
    const expectedUrl = brevoWebhookUrl(await requestOrigin());
    if (unreachable) {
      return describeWebhookStanding({ expectedUrl, webhook: null, pullable: true });
    }

    const webhookId = await getWebhookId();
    const webhook = webhookId === null ? null : await getWebhook(apiKey, webhookId);
    return describeWebhookStanding({ expectedUrl, webhook });
  } catch {
    return null;
  }
}

/**
 * Verifies the key against Brevo, makes sure the folder campaign lists live in exists,
 * and reports whether the saved sender is one Brevo will actually transmit from.
 *
 * Doing all three here is deliberate: "the key works", "the folder campaign lists are
 * filed under exists" and "the sender is allowed to send" are the three things a first
 * send needs, and the last two are one-time setup steps nobody should have to discover
 * from a failure mid-send. The key check goes green without the sender check, because a
 * 201 from Brevo says nothing about whether it will deliver — so the sender's verdict
 * comes back as a warning beside it, not as a failed check.
 */
export async function checkEmailConnectionAction(): Promise<ConnectionCheckResult> {
  const user = await verifySession();
  if (!user.isAdmin) return { ok: false, message: 'Only an administrator can run this check.' };

  try {
    const credentials = await getBrevoCredentials();
    const account = await getAccount(credentials.apiKey);

    await pruneExpiredLists(credentials.apiKey);

    const folderId = await ensureListFolder(credentials);
    if (credentials.listFolderId === null) await setListFolderId(folderId);

    const who = account.companyName || account.email || 'your Brevo account';
    const credits = account.plan?.[0]?.credits ?? null;
    const message =
      credits === null
        ? `Connected to ${who}.`
        : `Connected to ${who} — ${credits.toLocaleString('en-GB')} sending credits left.`;

    // A green key check and a sender Brevo will refuse are different facts; the
    // screen needs both, because only the second one stops mail arriving.
    const warning = await senderWarning(credentials.apiKey, credentials.senderEmail);

    // A third fact, and the one that explains a campaign page with no opens on it: the
    // key can work perfectly while nothing Brevo does is ever reported back.
    // `publicOriginProblem` answers first, because a CRM the internet cannot reach is not
    // a missing webhook but a deployment that pulls its statistics instead.
    const unreachable = await publicOriginProblem(await requestOrigin());
    const webhook = await webhookStanding(credentials.apiKey, unreachable);

    // `pulled` is not a fault, so it is not written into the recorded check: the line
    // should read as a successful connection, not as one carrying a warning.
    const notes = [warning, webhook && webhook.state !== 'pulled' ? webhook.reason : null].filter(
      (note): note is string => Boolean(note)
    );
    await recordProviderCheck({
      status: 'ok',
      message: notes.length > 0 ? `${message} ${notes.join(' ')}` : message,
    });

    revalidatePath('/settings/email');
    revalidatePath('/campaigns');

    return {
      ok: true,
      message,
      warning: warning ?? undefined,
      webhook: webhook ?? undefined,
      account: who,
      credits,
      folderId,
      folderName: 'CRM campaigns',
    };
  } catch (error) {
    const message = describeBrevoError(error);
    await recordProviderCheck({ status: 'error', message }).catch(() => undefined);
    revalidatePath('/settings/email');
    return { ok: false, message };
  }
}

/** What the "register the webhook" button reports back. */
export type RegisterWebhookResult = {
  ok: boolean;
  message: string;
  /** The address Brevo posts to, once one is registered. */
  url?: string;
};

/**
 * Registers the marketing webhook in Brevo, with a token this CRM generates.
 *
 * Brevo has no screen for marketing webhooks — they exist only behind
 * `POST /v3/webhooks` — so without this button the one setup step that makes opens,
 * clicks and bounces come back is a PowerShell incantation in a document, which is the
 * same as not being done.
 *
 * **This is the push half of statistics, and it only works for a deployment the internet
 * can reach.** The action asks the public DNS about this CRM's own address first and
 * refuses when the name does not resolve — which is the case here (`crm.recman.com` is a
 * LAN-only name), so pressing the button on this deployment answers with the explanation
 * rather than registering a webhook Brevo would fail to deliver forever. Statistics are
 * pulled instead, by `lib/email/campaign-reconcile.ts`.
 *
 * Two details make it safe to press twice:
 *
 * - the webhook this CRM created is *replaced*, not duplicated: Brevo cannot be asked
 *   which webhooks exist, so the id it returned is stored, and a second webhook on the
 *   same address would make Brevo deliver every event twice;
 * - the token is generated here, rotated on every press, and stored before Brevo is told
 *   about it, so the endpoint can accept a delivery the instant it is registered.
 *
 * The result is shown beside the button and is deliberately not written over the
 * connection check's verdict: "the key works" and "statistics come back" are different
 * questions, and overwriting one with the other would hide the answer to both.
 *
 * The registration is read back and reported as Brevo sees it. A `201` from the create
 * call is not evidence that the events that matter are subscribed, and saying "done" on
 * that alone is how the same empty campaign page comes back.
 */
export async function registerBrevoWebhookAction(): Promise<RegisterWebhookResult> {
  const user = await verifySession();
  if (!user.isAdmin) {
    return { ok: false, message: 'Only an administrator can register the webhook.' };
  }

  const origin = await requestOrigin();
  const url = brevoWebhookUrl(origin);

  // Refused before Brevo is touched. A webhook pointed at a loopback or private address
  // is accepted by Brevo and then fails every delivery, which from inside the CRM looks
  // exactly like "no one has opened the campaign yet". The check resolves the name as
  // well as reading it, because a LAN-only host looks public and answers nothing.
  const unreachable = await publicOriginProblem(origin);
  if (unreachable) return { ok: false, message: unreachable };

  try {
    const credentials = await getBrevoCredentials();
    const token = randomBytes(32).toString('base64url');

    // Stored first: if Brevo fails here the old webhook still holds the old token, so
    // deliveries are refused until the button is pressed again — visible, and fixable by
    // pressing it, which is the right way round. The reverse order would leave Brevo
    // posting a token this application has never seen, and every event silently refused.
    await setWebhookToken(token);

    // The id Brevo returned last time is the only handle there is: `GET /v3/webhooks`
    // cannot list them, so the webhook is fetched by id and replaced in place. `null`
    // means Brevo no longer has it, so a new one is created and its id recorded.
    const knownId = await getWebhookId();
    const existing = knownId === null ? null : await getWebhook(credentials.apiKey, knownId);

    let webhookId: number;
    if (existing) {
      await updateMarketingWebhook(credentials.apiKey, existing.id, { url, token });
      webhookId = existing.id;
    } else {
      webhookId = await createMarketingWebhook(credentials.apiKey, { url, token });
    }

    // Recorded before the read-back, so the check below uses the same id the next page
    // load will use.
    await setWebhookId(webhookId);

    const standing = describeWebhookStanding({
      expectedUrl: url,
      webhook: await getWebhook(credentials.apiKey, webhookId),
    });

    revalidatePath('/settings/email');

    if (standing.state !== 'registered') {
      return {
        ok: false,
        message: `Brevo accepted the webhook, but ${standing.reason ?? 'it does not match this CRM.'}`,
        url,
      };
    }

    return {
      ok: true,
      message: existing
        ? `The existing webhook was updated. Brevo now posts campaign events to ${url}.`
        : `Webhook registered. Brevo now posts campaign events to ${url}.`,
      url,
    };
  } catch (error) {
    if ((error as { code?: string }).code === 'ER_BAD_FIELD_ERROR') {
      // The token and the webhook are fine; the deployment is one migration behind.
      return {
        ok: false,
        message:
          'The database is missing the webhook_id column, so the registration could not be recorded. Run "npm run db:migrate-webhook-id" on the server, then press the button again.',
        url,
      };
    }
    return { ok: false, message: describeBrevoError(error), url };
  }
}

/**
 * Sends one test message through the transactional endpoint.
 *
 * Not a campaign: nothing is added to a list, no statistics are created, and the only
 * recipient is the address already saved as the test recipient.
 *
 * The result is the delivery outcome, not the HTTP status: Brevo accepts a message from
 * an unvalidated sender with a `201` and fails it afterwards, so this reads the message
 * back and refuses to report "sent" when the sender is one Brevo will not transmit from.
 */
export async function sendTestEmailAction(): Promise<{ ok: boolean; message: string }> {
  const user = await verifySession();
  if (!user.isAdmin) return { ok: false, message: 'Only an administrator can send a test.' };

  const settings = await loadEmailProviderSettings();
  if (!settings.testRecipient) {
    return { ok: false, message: 'Save a test recipient first, then send the test.' };
  }

  try {
    const credentials = await getBrevoCredentials();
    const origin = await requestOrigin();
    // The one message whose footer would point at this app is the test, and the test is
    // usually read from home: asking first means the mail carries no link rather than one
    // that fails to open. Same question the webhook registration asks, same DNS lookup.
    const unreachable = await publicOriginProblem(origin);
    const html = renderCampaignHtml({
      bodyHtml:
        '<p>This is a test from the CRM campaign composer.</p><p>If it arrived, the sender and the API key work.</p>',
      subject: 'CRM test email',
      preheader: 'A test from the CRM',
      baseUrl: origin,
      testEmail: settings.testRecipient,
      testUnsubscribeUrl: unreachable ? null : unsubscribeUrl(origin, settings.testRecipient),
    });
    const linkNote = unreachable
      ? ' The footer carried no unsubscribe link, because this CRM is not reachable from the internet.'
      : '';

    // Asked before the send so the verdict is available even when Brevo's log is behind.
    const senderIssue = await senderWarning(credentials.apiKey, credentials.senderEmail);

    const sent = await sendTestEmail(credentials.apiKey, {
      to: settings.testRecipient,
      subject: 'CRM test email',
      htmlContent: html,
      sender: { name: credentials.senderName, email: credentials.senderEmail },
      replyTo: credentials.replyTo ?? undefined,
    });

    // Brevo answers 201 and then decides. Reading the message's own event log is the
    // only way to know whether it was transmitted or thrown away for an unvalidated
    // sender — reporting "sent" on the 201 alone is how a silent failure hides.
    const trace = sent?.messageId
      ? await waitForTransactionalTrace(credentials.apiKey, {
          email: settings.testRecipient,
          messageId: sent.messageId,
        })
      : null;

    if (trace?.events.includes('error')) {
      return {
        ok: false,
        message: `Brevo accepted the test and then failed it, so nothing was delivered.${
          senderIssue ? ` ${senderIssue}` : ''
        }`,
      };
    }

    // The log has not caught up, but the sender is one Brevo will not transmit from:
    // saying "sent" here would be the same false positive that hid this in the first place.
    if (trace === null && senderIssue) {
      return {
        ok: false,
        message: `Brevo accepted the test for ${settings.testRecipient} but will fail it before delivery, so nothing will arrive. ${senderIssue}`,
      };
    }

    return {
      ok: true,
      message:
        trace === null
          ? `Test handed to Brevo for ${settings.testRecipient}. Give it a minute, then check the inbox and the Brevo transactional log.${linkNote}`
          : `Test sent to ${settings.testRecipient} and accepted by Brevo, with no delivery error recorded.${linkNote}`,
    };
  } catch (error) {
    return { ok: false, message: describeBrevoError(error) };
  }
}

