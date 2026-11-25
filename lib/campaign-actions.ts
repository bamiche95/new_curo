'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

import {
  cancelCampaign,
  createCampaign,
  deleteCampaign,
  getCampaign,
  getCampaignRecipient,
  updateCampaign,
  type CampaignReport,
} from '@/lib/data/campaigns';
import { verifySession } from '@/lib/auth/dal';
import { updateContactEmail } from '@/lib/data/contacts';
import { updateCustomerField } from '@/lib/data/customers';
import { getBrevoCredentials } from '@/lib/data/email-settings';
import { runCampaignSend, type CampaignSendResult } from '@/lib/email/campaign-send';
import { reconcileCampaign } from '@/lib/email/campaign-reconcile';
import { syncCrmCustomerToTransport } from '@/lib/transport/sync';

/**
 * Shape of the composer's result, consumed by `useActionState`.
 *
 * `values` carries what was typed back to the form, so a rejected save never loses a
 * written email — which for a long body is the difference between fixing a typo and
 * writing it again.
 */
export type CampaignFormState = {
  error?: string;
  field?: string;
  values?: Record<string, string>;
};

/**
 * Saves the composer (insert or update) and opens the campaign.
 *
 * The report the audience comes from travels as hidden fields written by the composer
 * page, which itself was opened from a report URL — so the campaign is composed against
 * exactly the report the person was looking at. It is still re-parsed and re-validated
 * when the audience is selected, because a hidden field is user input.
 */
export async function saveCampaignAction(
  _previous: CampaignFormState,
  formData: FormData
): Promise<CampaignFormState> {
  const campaignId = String(formData.get('campaignId') ?? '').trim();

  const values: Record<string, string> = {
    name: String(formData.get('name') ?? ''),
    subject: String(formData.get('subject') ?? ''),
    preheader: String(formData.get('preheader') ?? ''),
    htmlBody: String(formData.get('htmlBody') ?? ''),
    textBody: String(formData.get('textBody') ?? ''),
  };

  const report: CampaignReport = {
    query: String(formData.get('reportQuery') ?? ''),
    name: String(formData.get('reportName') ?? '') || 'Report',
    base: String(formData.get('reportBase') ?? '') || 'customers',
    rows: Number(formData.get('reportRows') ?? 0) || 0,
  };

  const input = {
    name: values.name,
    subject: values.subject,
    preheader: values.preheader,
    htmlBody: values.htmlBody,
    textBody: values.textBody,
    report,
  };

  const result = campaignId
    ? await updateCampaign(campaignId, input)
    : await createCampaign(input);

  if (!result.ok) {
    return { error: result.error, values: { ...values, campaignId } };
  }

  revalidatePath('/campaigns');
  revalidatePath(`/campaigns/${result.id}`);

  // `redirect` throws a control-flow exception, so it stays outside any try/catch.
  redirect(`/campaigns/${result.id}`);
}

/** The public origin links in the email are built from. */
async function currentBaseUrl(): Promise<string> {
  const configured = (process.env.APP_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? '').trim();
  if (configured) return configured.replace(/\/+$/, '');

  const headerList = await headers();
  const host = headerList.get('x-forwarded-host') ?? headerList.get('host') ?? 'localhost:3001';
  const proto = headerList.get('x-forwarded-proto') ?? 'http';
  return `${proto}://${host}`;
}

/**
 * Presses Send.
 *
 * Calls the same pipeline the API route does, so there is one implementation of a send
 * and the button cannot drift away from what an automation would do. The result is
 * returned rather than redirected: a partial run ("Brevo is still importing") is a
 * message to read, not a page to land on.
 */
export async function sendCampaignAction(campaignId: string): Promise<CampaignSendResult> {
  const id = typeof campaignId === 'string' ? campaignId : '';
  if (!id) {
    return { ok: false, status: 'draft', step: 'load', message: 'Missing campaign.' };
  }

  const result = await runCampaignSend({ campaignId: id, baseUrl: await currentBaseUrl() });

  revalidatePath('/campaigns');
  revalidatePath(`/campaigns/${id}`);

  return result;
}

/**
 * The "refresh from Brevo" button's answer, shown beside it.
 *
 * The message carries what happened in words — nothing new, how many events were folded
 * in, and whether Brevo is still preparing an export. An export is a background job on
 * Brevo's side, so "the totals are here, the detail is still being prepared" is the
 * normal first answer rather than a failure.
 */
export type CampaignStatsRefreshResult = {
  ok: boolean;
  message: string;
};

/**
 * Pulls this campaign's report from Brevo, on demand.
 *
 * Administrators only: it spends the account's API quota. It calls exactly what the
 * scheduled `/api/email/reconcile` route calls, so pressing the button cannot produce a
 * different result from the schedule — the two differ only in how long this one is
 * willing to wait for Brevo's exports (a person is watching; the schedule is not).
 *
 * A campaign with no Brevo id has nothing to pull, and says so rather than calling the
 * API with `undefined`.
 */
export async function refreshCampaignStatisticsAction(
  campaignId: string
): Promise<CampaignStatsRefreshResult> {
  const id = typeof campaignId === 'string' ? campaignId : '';
  if (!id) return { ok: false, message: 'Missing campaign.' };

  const user = await verifySession();
  if (!user.isAdmin) {
    return { ok: false, message: 'Only an administrator can refresh statistics from Brevo.' };
  }

  const campaign = await getCampaign(id);
  if (!campaign) return { ok: false, message: 'That campaign no longer exists.' };
  if (!campaign.providerCampaignId) {
    return {
      ok: false,
      message:
        'This campaign has never reached Brevo, so there are no statistics to fetch. Send it first.',
    };
  }

  let apiKey: string;
  try {
    apiKey = (await getBrevoCredentials()).apiKey;
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }

  try {
    const outcome = await reconcileCampaign({
      apiKey,
      campaign: {
        id: campaign.id,
        name: campaign.name,
        providerCampaignId: campaign.providerCampaignId,
        sentAt: campaign.sentAt,
      },
      // A person pressed the button, so the cadence's "nothing is due" is not an answer.
      force: true,
      // Four tries at five seconds: long enough for a small export, short enough that the
      // button still answers. Anything not ready by then is collected by the schedule.
      pollAttempts: 4,
      pollIntervalMs: 5_000,
    });

    revalidatePath(`/campaigns/${campaign.id}`);

    if (outcome.problems.length > 0 && outcome.applied === 0 && outcome.pending.length === 0) {
      return { ok: false, message: outcome.problems.join(' ') };
    }

    const parts: string[] = [];
    if (outcome.unchanged) {
      parts.push('Brevo reports nothing new since the last pull.');
    } else if (outcome.applied > 0) {
      parts.push(`${outcome.applied} event(s) folded in.`);
    } else {
      parts.push('Brevo has no new per-recipient detail yet.');
    }
    if (outcome.duplicates > 0) parts.push(`${outcome.duplicates} already recorded.`);
    if (outcome.pending.length > 0) {
      parts.push(
        `Brevo is still preparing ${outcome.pending.join(', ')} — the scheduled pull collects it.`
      );
    }
    if (outcome.problems.length > 0) parts.push(outcome.problems.join(' '));

    return { ok: true, message: parts.join(' ') };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

/** Stops a campaign that has not gone out. */
export async function cancelCampaignAction(
  campaignId: string
): Promise<{ ok: boolean; error?: string }> {
  const id = typeof campaignId === 'string' ? campaignId : '';
  if (!id) return { ok: false, error: 'Missing campaign.' };

  const result = await cancelCampaign(id);
  revalidatePath('/campaigns');
  revalidatePath(`/campaigns/${id}`);

  return result.ok ? { ok: true } : { ok: false, error: result.error };
}

/** Removes a draft that never reached the provider. */
export async function deleteCampaignAction(
  campaignId: string
): Promise<{ ok: boolean; error?: string }> {
  const id = typeof campaignId === 'string' ? campaignId : '';
  if (!id) return { ok: false, error: 'Missing campaign.' };

  const result = await deleteCampaign(id);
  if (!result.ok) return { ok: false, error: result.error };

  revalidatePath('/campaigns');
  redirect('/campaigns');
}

/** What correcting one bounced address did, in words for the row that asked. */
export type FixRecipientEmailResult = { ok: true; message: string } | { ok: false; error: string };

/**
 * Corrects the address on the record behind one bounced audience row.
 *
 * A bounce is not an invitation to resend: the campaign is history and the audience it
 * sent to is frozen. What can still be put right is the *record* — the contact's address,
 * or the customer's own when the audience row names no contact — so the next campaign is
 * composed against an address that works.
 *
 * Nothing in the pair arrives trusted. The ids are read back from the audience row (a
 * Server Action is a public endpoint, and a browser could name any recipient id), and the
 * contact is tried first because that is the person the campaign was aimed at. Only a
 * contact that is *gone* falls through to the customer; an address the validation rejects
 * is returned as the answer rather than quietly written to a different record.
 */
export async function fixRecipientEmailAction(input: {
  recipientId: string;
  email: string;
}): Promise<FixRecipientEmailResult> {
  const recipientId = typeof input?.recipientId === 'string' ? input.recipientId : '';
  const email = typeof input?.email === 'string' ? input.email : '';
  if (!recipientId) return { ok: false, error: 'Missing recipient.' };

  const target = await getCampaignRecipient(recipientId);
  if (!target) return { ok: false, error: 'That audience row no longer exists.' };
  if (!target.contactId && !target.customerId) {
    return {
      ok: false,
      error:
        'This address is not linked to a contact or a customer, so there is no record to correct.',
    };
  }

  if (target.contactId) {
    const result = await updateContactEmail(target.contactId, email);

    if (result.ok) {
      // The campaign page shows the row as fixed, and the contact's own page and its
      // customer's Updates trail both changed with it.
      revalidatePath(`/campaigns/${target.campaignId}`);
      revalidatePath(`/contacts/${target.contactId}`);
      revalidatePath('/contacts');
      revalidatePath(`/customers/${result.customerId}`);
      revalidatePath('/customers');

      return {
        ok: true,
        message: result.email
          ? `The contact is now reached at ${result.email}.`
          : 'The contact has no address now.',
      };
    }

    if (!result.missing || !target.customerId) return { ok: false, error: result.error };
  }

  const customerId = target.customerId;
  if (!customerId) {
    return { ok: false, error: 'This address is not linked to a customer, so there is no record to correct.' };
  }

  const result = await updateCustomerField({ customerId, column: 'email', value: email });
  if (!result.ok) return { ok: false, error: result.error };

  // The transport copy is a background concern: the record is already saved, and an
  // outage must not turn a correction into an error. The sync writes `pending` and the
  // Jobs tab offers a retry, exactly as an inline cell edit does.
  await syncCrmCustomerToTransport(customerId).catch((error) => {
    console.error('[campaign-actions] transport sync after address fix failed', error);
  });

  revalidatePath(`/campaigns/${target.campaignId}`);
  revalidatePath('/customers');
  revalidatePath(`/customers/${customerId}`);

  return {
    ok: true,
    message: result.value
      ? `The customer is now reached at ${result.value}.`
      : 'The customer has no address now.',
  };
}
