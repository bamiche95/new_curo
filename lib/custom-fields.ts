/**
 * Everything about a custom field that is true on both sides of the wire.
 *
 * No `server-only` here: the forms render these definitions in the browser, so this
 * module is the one description of a field — its type, its validation, how a stored
 * value reads, and how it is named inside a submitted form. The database half lives in
 * `lib/data/custom-fields.ts`, which imports the shape from here.
 *
 * THREE IDEAS WORTH KNOWING BEFORE READING ON
 *
 * 1. A field has a `key` (`waste_stream`) and a `label` (`Waste stream`). The key is
 *    what forms and URLs use (`cf_waste_stream`) and can never change; the label is what
 *    people read and may be renamed at any time. Nothing server-side ever parses a label.
 *
 * 2. A stored value is a small object, not a string. `value_text`, `value_number`,
 *    `value_date` and `value_bool` are separate columns so a filter or a sort is an index
 *    scan on one column rather than a cast of everything, and this is the shape that maps
 *    onto them.
 *
 * 3. Empty means "no row". A cleared text/date/picklist/multiselect field is deleted from
 *    `custom_field_values` instead of being stored blank, so "not set" has exactly one
 *    representation. A checkbox is the deliberate exception: it always stores 1 or 0,
 *    because "No" is a real answer that a filter should be able to find.
 */

export const CUSTOM_FIELD_ENTITIES = ['customer', 'contact', 'quote'] as const;

export type CustomFieldEntity = (typeof CUSTOM_FIELD_ENTITIES)[number];

export const CUSTOM_FIELD_ENTITY_LABELS: Record<CustomFieldEntity, string> = {
  customer: 'Customers',
  contact: 'Contacts',
  quote: 'Quotes',
};

export const CUSTOM_FIELD_ENTITY_SINGULAR: Record<CustomFieldEntity, string> = {
  customer: 'customer',
  contact: 'contact',
  quote: 'quote',
};

export function isCustomFieldEntity(value: string): value is CustomFieldEntity {
  return (CUSTOM_FIELD_ENTITIES as readonly string[]).includes(value);
}

export const CUSTOM_FIELD_TYPES = [
  'text',
  'textarea',
  'email',
  'tel',
  'url',
  'number',
  'decimal',
  'date',
  'checkbox',
  'picklist',
  'multiselect',
] as const;

export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

export function isCustomFieldType(value: string): value is CustomFieldType {
  return (CUSTOM_FIELD_TYPES as readonly string[]).includes(value);
}

/** What the settings screen calls each type, and what it stores. */
export const CUSTOM_FIELD_TYPE_LABELS: Record<CustomFieldType, string> = {
  text: 'Short text',
  textarea: 'Long text',
  email: 'Email address',
  tel: 'Phone number',
  url: 'Web address',
  number: 'Whole number',
  decimal: 'Decimal number',
  date: 'Date',
  checkbox: 'Yes / no',
  picklist: 'Picklist (one choice)',
  multiselect: 'Picklist (several choices)',
};

/** One line each, shown under the type picker so the choice is not a guess. */
export const CUSTOM_FIELD_TYPE_HINTS: Record<CustomFieldType, string> = {
  text: 'A single line of text, up to the length you set.',
  textarea: 'Several lines of text, shown in a resizable box.',
  email: 'Validated as an address. Filters match the text you type.',
  tel: 'Free text shaped for phone numbers; no validation beyond the length.',
  url: 'Must start with http:// or https://.',
  number: 'A whole number. Filters and reports can compare it.',
  decimal: 'A number with up to four decimal places.',
  date: 'A calendar date, stored as a date so it sorts and filters correctly.',
  checkbox: 'Stores yes or no. An untouched box is saved as "No".',
  picklist: 'One of the choices you define here. Renaming a choice keeps old records.',
  multiselect: 'Any number of the choices you define here.',
};

/** The two types whose values are option ids; everything else is free text or a scalar. */
export function customFieldHasOptions(type: CustomFieldType): boolean {
  return type === 'picklist' || type === 'multiselect';
}

/** Types whose value lives in `value_text`. */
export function customFieldIsTextual(type: CustomFieldType): boolean {
  return (
    type === 'text' ||
    type === 'textarea' ||
    type === 'email' ||
    type === 'tel' ||
    type === 'url' ||
    type === 'picklist' ||
    type === 'multiselect'
  );
}

/** How a list filter and the report builder treat the field's value. */
export type CustomFieldFilterKind = 'text' | 'number' | 'date' | 'boolean' | 'choice';

export function customFieldFilterKind(type: CustomFieldType): CustomFieldFilterKind {
  if (type === 'number' || type === 'decimal') return 'number';
  if (type === 'date') return 'date';
  if (type === 'checkbox') return 'boolean';
  if (customFieldHasOptions(type)) return 'choice';
  return 'text';
}

/** The most a value may hold when the administrator has not set a limit. */
export function customFieldMaxLength(type: CustomFieldType, configured: number | null): number {
  if (configured !== null && Number.isFinite(configured) && configured > 0) return configured;
  if (type === 'textarea') return 4000;
  if (type === 'url') return 500;
  if (type === 'tel') return 50;
  if (type === 'email') return 255;
  if (type === 'text') return 255;
  return 0;
}

export type CustomFieldOption = {
  id: string;
  name: string;
  colour: string | null;
  sortOrder: number;
  /** A switched-off choice stays attached to the records that hold it, but leaves pickers. */
  isActive: boolean;
};

/** A field definition as the database stores and every screen reads it. */
export type CustomFieldDefinition = {
  id: string;
  entity: CustomFieldEntity;
  /** The stable name used by forms (`cf_<key>`), URLs and report configs. */
  key: string;
  label: string;
  /** A heading to group fields under on the form and the record card. */
  section: string | null;
  type: CustomFieldType;
  helpText: string | null;
  placeholder: string | null;
  /** The value a new record starts with. Stored as text in every case. */
  defaultValue: string | null;
  maxLength: number | null;
  minValue: number | null;
  maxValue: number | null;
  isRequired: boolean;
  /** Whether the customers/contacts/quotes table offers it as a column. */
  showInList: boolean;
  /** Switched-off fields keep their data but leave the forms, lists and reports. */
  isActive: boolean;
  sortOrder: number;
  options: CustomFieldOption[];
};

/**
 * One value, in the column it belongs to. Exactly one member is set (a checkbox sets
 * `bool` to `true` or `false`; everything else leaves the others `null`/absent).
 */
export type CustomFieldStoredValue = {
  text?: string | null;
  number?: number | null;
  date?: string | null;
  bool?: boolean | null;
};

/** A record's custom values, keyed by the field's `key` rather than its id. */
export type CustomFieldValues = Record<string, CustomFieldStoredValue>;

/** What a submitted form carries: a string per field, or an array for a multiselect. */
export type CustomFieldSubmission = Record<string, string | string[] | undefined>;

/** The input name a form uses for a field, and the `field` an error is reported against. */
export function customFieldInputName(key: string): string {
  return `cf_${key}`;
}

/** `cf_waste_stream` → `waste_stream`; anything else is not a custom field. */
export function customFieldKeyFromInputName(name: string): string | null {
  return name.startsWith('cf_') && name.length > 3 ? name.slice(3) : null;
}

/** The column key the tables and report builder use for a field (`cf:waste_stream`). */
export const CUSTOM_FIELD_COLUMN_PREFIX = 'cf:';

export function customFieldColumnKey(key: string): string {
  return `${CUSTOM_FIELD_COLUMN_PREFIX}${key}`;
}

export function customFieldKeyFromColumnKey(column: string): string | null {
  return column.startsWith(CUSTOM_FIELD_COLUMN_PREFIX)
    ? column.slice(CUSTOM_FIELD_COLUMN_PREFIX.length)
    : null;
}

/** Every choice, active or not, in its configured order. */
export function customFieldChoices(field: CustomFieldDefinition): CustomFieldOption[] {
  return [...field.options].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}

/** The choices a picker offers: the ones that have not been switched off. */
export function customFieldActiveChoices(field: CustomFieldDefinition): CustomFieldOption[] {
  return customFieldChoices(field).filter((option) => option.isActive);
}

/**
 * The option ids a stored picklist value holds. A multiselect is a JSON array in
 * `value_text`; a malformed value reads as no selection rather than throwing, because a
 * deleted option must never break a record page.
 */
export function customFieldSelectedIds(
  field: CustomFieldDefinition,
  value: CustomFieldStoredValue | undefined
): string[] {
  if (!value?.text) return [];

  if (field.type === 'multiselect') {
    try {
      const parsed: unknown = JSON.parse(value.text);
      return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
    } catch {
      return [];
    }
  }

  return [value.text];
}

/** Formats a number the way the rest of the app does: en-GB grouping, no trailing zeroes. */
function formatNumeric(value: number, decimals: number): string {
  return value.toLocaleString('en-GB', {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  });
}

/** `yyyy-mm-dd` → `dd/mm/yyyy`, without going through a timezone. */
function formatIsoDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : value;
}

/** How a stored value reads: choice names, `Yes`/`No`, a formatted date, and so on. */
export function describeCustomFieldValue(
  field: CustomFieldDefinition,
  value: CustomFieldStoredValue | undefined
): string {
  if (!value) return '';

  if (customFieldHasOptions(field.type)) {
    const ids = customFieldSelectedIds(field, value);
    const names = ids
      .map((id) => field.options.find((option) => option.id === id)?.name ?? null)
      .filter((name): name is string => Boolean(name));
    return names.join(', ');
  }

  if (field.type === 'checkbox') return value.bool ? 'Yes' : 'No';
  if (field.type === 'date') return value.date ? formatIsoDate(value.date) : '';
  if (field.type === 'number') {
    return value.number === null || value.number === undefined ? '' : formatNumeric(value.number, 0);
  }
  if (field.type === 'decimal') {
    return value.number === null || value.number === undefined ? '' : formatNumeric(value.number, 4);
  }

  return value.text ?? '';
}

/** What the form control opens with for a stored value. */
export function customFieldFormValue(
  field: CustomFieldDefinition,
  value: CustomFieldStoredValue | undefined
): string | string[] {
  if (field.type === 'multiselect') return customFieldSelectedIds(field, value);
  if (field.type === 'checkbox') return value?.bool ? 'true' : 'false';
  if (field.type === 'date') return value?.date ?? '';
  if (field.type === 'number' || field.type === 'decimal') {
    return value?.number === null || value?.number === undefined ? '' : String(value.number);
  }
  return value?.text ?? '';
}

/**
 * The value a brand-new record starts with. The stored default is text for every type,
 * because the settings form has to be able to type it before the type is applied.
 */
export function customFieldDefaultValue(field: CustomFieldDefinition): string | string[] {
  const stored = field.defaultValue?.trim() ?? '';

  if (field.type === 'multiselect') {
    if (stored === '') return [];
    try {
      const parsed: unknown = JSON.parse(stored);
      return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
    } catch {
      return [];
    }
  }

  if (field.type === 'checkbox') return stored === '1' || stored.toLowerCase() === 'true' ? 'true' : 'false';
  return stored;
}

/** Every field's opening value on a new record. */
export function customFieldInitialFormValues(
  definitions: CustomFieldDefinition[]
): Record<string, string | string[]> {
  const values: Record<string, string | string[]> = {};
  for (const field of definitions) values[field.key] = customFieldDefaultValue(field);
  return values;
}

/** Every stored value, as the form controls want it. */
export function customFieldFormValues(
  definitions: CustomFieldDefinition[],
  stored: CustomFieldValues
): Record<string, string | string[]> {
  const values: Record<string, string | string[]> = {};
  for (const field of definitions) values[field.key] = customFieldFormValue(field, stored[field.key]);
  return values;
}

/** Which column a normalised value is written to. */
export function customFieldStorage(
  field: CustomFieldDefinition,
  value: CustomFieldStoredValue
): { text: string | null; number: number | null; date: string | null; bool: boolean | null } {
  const empty = { text: null, number: null, date: null, bool: null };

  if (field.type === 'checkbox') return { ...empty, bool: value.bool === true };
  if (field.type === 'number' || field.type === 'decimal') return { ...empty, number: value.number ?? null };
  if (field.type === 'date') return { ...empty, date: value.date ?? null };
  if (field.type === 'multiselect') {
    return { ...empty, text: JSON.stringify(customFieldSelectedIds(field, value)) };
  }
  return { ...empty, text: value.text ?? null };
}

/** A value is empty when nothing was chosen or typed (a checkbox is never empty). */
export function customFieldValueIsEmpty(
  field: CustomFieldDefinition,
  value: CustomFieldStoredValue
): boolean {
  if (field.type === 'checkbox') return false;
  if (customFieldHasOptions(field.type)) return customFieldSelectedIds(field, value).length === 0;
  if (field.type === 'date') return !value.date;
  if (field.type === 'number' || field.type === 'decimal') {
    return value.number === null || value.number === undefined;
  }
  return (value.text ?? '') === '';
}

/** Deliberately loose, the same shape the contact and customer forms accept. */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** A scheme and a dotted host: enough to catch a typo, not a URL validator. */
const URL_PATTERN = /^https?:\/\/[^\s.]+\.[^\s]+$/i;
const TEL_PATTERN = /^[+()\d][\d\s()+.-]*$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** True when `value` is a real calendar date, not merely the right shape. */
function isRealDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

export type CustomFieldValidationResult =
  | { ok: true; value: Record<string, CustomFieldStoredValue> }
  | { ok: false; error: string; field: string };

/**
 * Re-validates every submitted value against the definitions that are active now.
 *
 * This runs on the server before a write, not just in the browser, because a Server
 * Action is reachable by a hand-made POST. Unknown keys are ignored (a deleted field's
 * left-over input must not resurrect it), inactive definitions are never looked at, and
 * a required field is only required while it is active.
 *
 * A picklist accepts an option that is switched off as long as it belongs to the field:
 * a record holding a retired choice has to remain saveable.
 */
export function normaliseCustomFieldValues(
  definitions: CustomFieldDefinition[],
  submission: CustomFieldSubmission
): CustomFieldValidationResult {
  const values: Record<string, CustomFieldStoredValue> = {};

  for (const field of definitions) {
    const raw = submission[field.key];
    const errorField = customFieldInputName(field.key);
    const required = field.isRequired && field.type !== 'checkbox';

    if (field.type === 'checkbox') {
      const checked = Array.isArray(raw)
        ? raw.some((value) => value === 'on' || value === '1' || value === 'true')
        : raw === 'on' || raw === '1' || raw === 'true';
      values[field.key] = { bool: checked };
      continue;
    }

    if (customFieldHasOptions(field.type)) {
      const submitted = Array.isArray(raw) ? raw : raw ? [raw] : [];
      const ids = Array.from(new Set(submitted.map((id) => String(id).trim()).filter((id) => id !== '')));

      if (ids.length === 0) {
        if (required) return { ok: false, error: `${field.label} is required.`, field: errorField };
        // A marker, not a missing key: the writer needs to know this field was submitted
        // empty so it can delete the stored row. Omitting the key would mean "untouched".
        values[field.key] = {};
        continue;
      }

      if (field.type === 'picklist' && ids.length > 1) {
        return { ok: false, error: `${field.label} accepts one choice.`, field: errorField };
      }

      if (ids.some((id) => !field.options.some((option) => option.id === id))) {
        return {
          ok: false,
          error: `${field.label} has an unknown choice — reload the page and try again.`,
          field: errorField,
        };
      }

      values[field.key] = field.type === 'picklist' ? { text: ids[0] } : { text: JSON.stringify(ids) };
      continue;
    }

    const text = (Array.isArray(raw) ? raw[0] ?? '' : raw ?? '').trim();
    if (text === '') {
      if (required) return { ok: false, error: `${field.label} is required.`, field: errorField };
      // Submitted empty: the writer deletes whatever was stored (see above).
      values[field.key] = {};
      continue;
    }

    if (field.type === 'number' || field.type === 'decimal') {
      const numeric = Number(text.replace(/,/g, ''));
      if (!Number.isFinite(numeric)) {
        return { ok: false, error: `${field.label} must be a number.`, field: errorField };
      }
      if (field.type === 'number' && !Number.isInteger(numeric)) {
        return { ok: false, error: `${field.label} must be a whole number.`, field: errorField };
      }
      if (field.minValue !== null && numeric < field.minValue) {
        return { ok: false, error: `${field.label} must be at least ${field.minValue}.`, field: errorField };
      }
      if (field.maxValue !== null && numeric > field.maxValue) {
        return { ok: false, error: `${field.label} must be at most ${field.maxValue}.`, field: errorField };
      }
      values[field.key] = { number: numeric };
      continue;
    }

    if (field.type === 'date') {
      if (!isRealDate(text)) {
        return { ok: false, error: `${field.label} must be a date.`, field: errorField };
      }
      values[field.key] = { date: text };
      continue;
    }

    const limit = customFieldMaxLength(field.type, field.maxLength);
    if (limit > 0 && text.length > limit) {
      return { ok: false, error: `${field.label} is limited to ${limit} characters.`, field: errorField };
    }

    if (field.type === 'email' && !EMAIL_PATTERN.test(text)) {
      return { ok: false, error: `${field.label} must be an email address.`, field: errorField };
    }
    if (field.type === 'url' && !URL_PATTERN.test(text)) {
      return {
        ok: false,
        error: `${field.label} must start with http:// or https://.`,
        field: errorField,
      };
    }
    if (field.type === 'tel' && !TEL_PATTERN.test(text)) {
      return { ok: false, error: `${field.label} must be a phone number.`, field: errorField };
    }

    values[field.key] = { text };
  }

  return { ok: true, value: values };
}

/** Reads every custom field out of a submitted form, array-aware for multiselects. */
export function readCustomFieldFormValues(
  definitions: CustomFieldDefinition[],
  formData: { get(name: string): FormDataEntryValue | null; getAll(name: string): FormDataEntryValue[] }
): CustomFieldSubmission {
  const submission: CustomFieldSubmission = {};

  for (const field of definitions) {
    const name = customFieldInputName(field.key);
    if (field.type === 'multiselect') {
      submission[field.key] = formData
        .getAll(name)
        .filter((value): value is string => typeof value === 'string');
    } else {
      const value = formData.get(name);
      submission[field.key] = typeof value === 'string' ? value : '';
    }
  }

  return submission;
}

/** A field is only offered where it is active; this keeps every caller honest. */
export function activeCustomFields(definitions: CustomFieldDefinition[]): CustomFieldDefinition[] {
  return definitions.filter((field) => field.isActive);
}

/** Fields grouped by their section, in configured order, for the form and record card. */
export function groupCustomFields(
  definitions: CustomFieldDefinition[]
): { section: string | null; fields: CustomFieldDefinition[] }[] {
  const groups: { section: string | null; fields: CustomFieldDefinition[] }[] = [];

  for (const field of [...definitions].sort((a, b) => a.sortOrder - b.sortOrder)) {
    const section = field.section?.trim() ? field.section.trim() : null;
    const existing = groups.find((group) => group.section === section);
    if (existing) existing.fields.push(field);
    else groups.push({ section, fields: [field] });
  }

  return groups;
}

/** The key the settings form suggests for a label: lowercase words joined by underscores. */
export function suggestedCustomFieldKey(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 50);
}

/** An option as a list filter shows it (the picklist's own choices, or Yes/No). */
export type CustomFieldColumnOption = { id: string; name: string; colour?: string | null };

/**
 * What a list table needs to render one custom field as a column and a filter.
 *
 * The table machinery groups these under `cf:<key>` in the same `cols=`/`f.`/`n.`
 * parameters the registry columns use, so a custom column travels through saved views,
 * the column picker and the URL exactly like a built-in one.
 */
export type CustomFieldColumn = {
  /** `cf:<field key>` — the column id used by the URL, saved views and TanStack. */
  key: string;
  field: CustomFieldDefinition;
  label: string;
  filter: 'text' | 'select' | 'number';
  /** The choices a select filter offers, when the column has any. */
  options?: CustomFieldColumnOption[];
  /** Label of the filter's "nothing set" choice, where one is offered. */
  emptyLabel?: string;
};

/** Builds the table descriptor for one field. */
export function customFieldColumn(field: CustomFieldDefinition): CustomFieldColumn {
  const kind = customFieldFilterKind(field.type);
  const filter: CustomFieldColumn['filter'] =
    kind === 'number' ? 'number' : kind === 'boolean' || kind === 'choice' ? 'select' : 'text';

  return {
    key: customFieldColumnKey(field.key),
    field,
    label: field.label,
    filter,
    options:
      kind === 'boolean'
        ? [
            { id: 'true', name: 'Yes' },
            { id: 'false', name: 'No' },
          ]
        : customFieldHasOptions(field.type)
          ? customFieldChoices(field).map((option) => ({
              id: option.id,
              name: option.name,
              colour: option.colour,
            }))
          : undefined,
    // A checkbox always has a stored value, so it offers no "nothing set" choice.
    emptyLabel: kind === 'choice' ? 'Not set' : undefined,
  };
}

/** Every field the table offers as a column (`showInList`), in configured order. */
export function customFieldColumns(definitions: CustomFieldDefinition[]): CustomFieldColumn[] {
  return definitions.filter((field) => field.showInList).map(customFieldColumn);
}