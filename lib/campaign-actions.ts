'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

import {
  cancelCampaign,
  createCampaign,
  deleteCampaign,
  updateCampaign,
  type CampaignReport,
} from '@/lib/data/campaigns';
import { runCampaignSend, type CampaignSendResult } from '@/lib/email/campaign-send';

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
