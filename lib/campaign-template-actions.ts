'use server';

import { revalidatePath } from 'next/cache';

import {
  createCampaignTemplate,
  deleteCampaignTemplate,
  updateCampaignTemplate,
  type CampaignTemplateInput,
} from '@/lib/data/campaign-templates';

/** Shape of the template form's result, consumed by `useActionState`. */
export type CampaignTemplateFormState = {
  error?: string;
  /** Which field the error belongs to, so the form can highlight it. */
  field?: string;
  success?: string;
  /** Echoed back so a rejected submit never loses what was typed. */
  values?: Record<string, string>;
};

/** Announces a template was removed. */
export type CampaignTemplateDeleteResult = { ok: true; name: string } | { ok: false; error: string };

/**
 * Reads the form. Every value is untrusted — Server Actions are reachable by direct
 * POST — so the data layer re-checks the shape, the length caps and the permission.
 */
function readTemplateForm(formData: FormData): {
  values: Record<string, string>;
  input: CampaignTemplateInput;
} {
  const name = String(formData.get('name') ?? '');
  const subject = String(formData.get('subject') ?? '');
  const preheader = String(formData.get('preheader') ?? '');
  const htmlBody = String(formData.get('htmlBody') ?? '');
  const textBody = String(formData.get('textBody') ?? '');

  return {
    values: { name, subject, preheader, htmlBody, textBody },
    input: { name, subject, preheader, htmlBody, textBody },
  };
}

/**
 * What shows a template has to be refreshed after a change: the templates screen, the
 * composer's picker (it reads the whole list) and the campaign history it sits beside.
 */
function revalidateTemplateViews(): void {
  revalidatePath('/campaigns/templates');
  revalidatePath('/campaigns');
  revalidatePath('/campaigns/new');
}

/** Stores a new template. Administrators only, re-checked in the data layer. */
export async function createCampaignTemplateAction(
  _previous: CampaignTemplateFormState,
  formData: FormData
): Promise<CampaignTemplateFormState> {
  const { values, input } = readTemplateForm(formData);
  const result = await createCampaignTemplate(input);

  if (!result.ok) return { error: result.error, field: result.field, values };

  revalidateTemplateViews();

  return { success: `Saved ${result.name}.` };
}

/** Saves a template. Administrators only, re-checked in the data layer. */
export async function updateCampaignTemplateAction(
  _previous: CampaignTemplateFormState,
  formData: FormData
): Promise<CampaignTemplateFormState> {
  const templateId = String(formData.get('templateId') ?? '');
  if (!templateId) return { error: 'Missing template.' };

  const { values, input } = readTemplateForm(formData);
  const result = await updateCampaignTemplate(templateId, input);

  if (!result.ok) return { error: result.error, field: result.field, values };

  revalidateTemplateViews();

  return { values, success: `Saved ${result.name}.` };
}

/**
 * Removes one template.
 *
 * Called straight from a client transition once the reader has confirmed, like the
 * other row-level actions; the administrator check lives in the data layer where a
 * hand-made request cannot bypass it, and errors come back as a value.
 */
export async function deleteCampaignTemplateAction(
  templateId: string
): Promise<CampaignTemplateDeleteResult> {
  // Server Actions are reachable by direct POST, so treat the argument as untrusted.
  const id = typeof templateId === 'string' ? templateId : '';
  if (!id) return { ok: false, error: 'Missing template.' };

  const result = await deleteCampaignTemplate(id);
  if (!result.ok) return result;

  revalidateTemplateViews();

  return result;
}
