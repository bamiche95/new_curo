'use server';

import { revalidatePath } from 'next/cache';

import {
  createCustomField,
  deleteCustomField,
  setCustomFieldActive,
  updateCustomField,
  type CustomFieldDeleteResult,
  type CustomFieldInput,
} from '@/lib/data/custom-fields';

/** Shape of the settings form's result, consumed by `useActionState`. */
export type CustomFieldFormState = {
  error?: string;
  /** Which field the error belongs to, so the form can highlight it. */
  field?: string;
  success?: string;
  /** Echoed back so a rejected submit never loses what was typed. */
  values?: Record<string, string>;
};

export type CustomFieldToggleResult = { ok: true } | { ok: false; error: string };

const CUSTOM_FIELD_TEXT_INPUTS = [
  'entity',
  'key',
  'label',
  'section',
  'type',
  'helpText',
  'placeholder',
  'defaultValue',
  'maxLength',
  'minValue',
  'maxValue',
  'sortOrder',
] as const;

/**
 * Reads the settings form. Every value is untrusted — Server Actions are reachable by
 * direct POST — so the data layer re-checks the shape, the permissions, the key's
 * uniqueness and the choices.
 *
 * The choices travel in one hidden JSON field, like the quote line editor's rows, so a
 * form that adds and reorders them submits what the administrator is looking at rather
 * than three arrays that can drift apart.
 */
function readCustomFieldForm(formData: FormData): {
  values: Record<string, string>;
  input: CustomFieldInput;
} {
  const values: Record<string, string> = {};
  for (const field of CUSTOM_FIELD_TEXT_INPUTS) values[field] = String(formData.get(field) ?? '');
  values.options = String(formData.get('options') ?? '[]');

  const isRequired = formData.get('isRequired') !== null;
  const showInList = formData.get('showInList') !== null;
  const isActive = formData.get('isActive') !== null;

  values.isRequired = isRequired ? 'on' : '';
  values.showInList = showInList ? 'on' : '';
  values.isActive = isActive ? 'on' : '';

  return {
    values,
    input: {
      entity: values.entity,
      key: values.key,
      label: values.label,
      section: values.section,
      type: values.type,
      helpText: values.helpText,
      placeholder: values.placeholder,
      defaultValue: values.defaultValue,
      maxLength: values.maxLength,
      minValue: values.minValue,
      maxValue: values.maxValue,
      isRequired,
      showInList,
      isActive,
      sortOrder: values.sortOrder,
      options: values.options,
    },
  };
}

/**
 * Everything that shows a definition has to be refreshed after a change: the settings
 * list and hub, the three tables (their columns, filters and saved views), the three
 * forms and record pages, and the report builder's field list.
 */
function revalidateCustomFieldViews(): void {
  revalidatePath('/settings/custom-fields');
  revalidatePath('/settings');
  revalidatePath('/customers');
  revalidatePath('/contacts');
  revalidatePath('/quotes');
  revalidatePath('/reports');
}

/** Adds a field. Administrators only; the data layer re-checks the session. */
export async function createCustomFieldAction(
  _previous: CustomFieldFormState,
  formData: FormData
): Promise<CustomFieldFormState> {
  const { values, input } = readCustomFieldForm(formData);
  const result = await createCustomField(input);

  if (!result.ok) return { error: result.error, field: result.field, values };

  revalidateCustomFieldViews();

  return { values, success: `Added ${result.label}.` };
}

/** Saves a field's label, section, type, rules and choices. Administrators only. */
export async function updateCustomFieldAction(
  _previous: CustomFieldFormState,
  formData: FormData
): Promise<CustomFieldFormState> {
  const fieldId = String(formData.get('fieldId') ?? '');
  if (!fieldId) return { error: 'Missing field.' };

  const { values, input } = readCustomFieldForm(formData);
  const result = await updateCustomField(fieldId, input);

  if (!result.ok) return { error: result.error, field: result.field, values };

  revalidateCustomFieldViews();

  return { values, success: `Saved ${result.label}.` };
}

/**
 * Switches one field on or off.
 *
 * Called straight from a client transition (no form), like the other row-level actions;
 * the administrator check lives in the data layer where a hand-made request cannot
 * bypass it, and errors come back as a value.
 */
export async function setCustomFieldActiveAction(input: {
  id: string;
  isActive: boolean;
}): Promise<CustomFieldToggleResult> {
  // Server Actions are reachable by direct POST, so treat the argument as untrusted.
  const id = typeof input?.id === 'string' ? input.id : '';
  if (!id) return { ok: false, error: 'Missing field.' };

  const result = await setCustomFieldActive(id, input.isActive === true);
  if (!result.ok) return result;

  revalidateCustomFieldViews();

  return { ok: true };
}

/**
 * Removes one field and reports how many stored values went with it.
 * Administrators only; the data layer re-checks the session before deleting.
 */
export async function deleteCustomFieldAction(input: { id: string }): Promise<CustomFieldDeleteResult> {
  // Server Actions are reachable by direct POST, so treat the argument as untrusted.
  const id = typeof input?.id === 'string' ? input.id : '';
  if (!id) return { ok: false, error: 'Missing field.' };

  const result = await deleteCustomField(id);
  if (!result.ok) return result;

  revalidateCustomFieldViews();

  return result;
}
