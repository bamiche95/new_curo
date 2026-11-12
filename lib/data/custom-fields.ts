/**
 * The database half of the custom-field feature: definitions, choices and values.
 *
 * Reads are per-request memoised with `React.cache`, because one page asks for the same
 * definitions several times (the form, the record card, the table's columns) and a
 * definition changes only when an administrator says so. Nothing here is cached across
 * requests: a save revalidates the paths that show the field, so the next render reads
 * the fresh definitions from MySQL.
 *
 * Writes that belong to a record save take the caller's connection, so the record and
 * its custom values commit or roll back together. `writeCustomFieldValues` is the only
 * place that knows which column a type lands in; `customFieldStorage` (in
 * `lib/custom-fields.ts`) decides it.
 */
import 'server-only';

import { cache } from 'react';
import type { PoolConnection } from 'mysql2/promise';
import { v4 as uuidv4 } from 'uuid';

import { verifySession } from '@/lib/auth/dal';
import {
  activeCustomFields,
  customFieldFilterKind,
  customFieldHasOptions,
  customFieldStorage,
  customFieldValueIsEmpty,
  groupCustomFields,
  isCustomFieldEntity,
  isCustomFieldType,
  customFieldMaxLength,
  normaliseCustomFieldValues,
  CUSTOM_FIELD_ENTITY_LABELS,
  type CustomFieldDefinition,
  type CustomFieldEntity,
  type CustomFieldOption,
  type CustomFieldStoredValue,
  type CustomFieldType,
  type CustomFieldValues,
} from '@/lib/custom-fields';
import {
  queryOne,
  queryOneOn,
  queryRows,
  queryRowsOn,
  run,
  runOn,
  withTransaction,
  type SqlParam,
} from '@/lib/db';

/** Editing definitions is administrator-only, and re-checked on every write. */
const ADMIN_ONLY_ERROR = 'Only administrators can manage custom fields.';

type DefinitionRow = {
  id: string;
  entity: string;
  field_key: string;
  label: string;
  section: string | null;
  field_type: string;
  help_text: string | null;
  placeholder: string | null;
  default_value: string | null;
  max_length: number | null;
  min_value: string | number | null;
  max_value: string | number | null;
  is_required: number;
  show_in_list: number;
  is_active: number;
  sort_order: number;
};

type OptionRow = {
  id: string;
  field_id: string;
  name: string;
  colour: string | null;
  sort_order: number;
  is_active: number;
};

function toNumberOrNull(value: string | number | null): number | null {
  if (value === null || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** A `DATE` column arrives as a local `Date`; the wire format everywhere else is `yyyy-mm-dd`. */
export function isoDateOnly(value: Date | string | null): string | null {
  if (value === null) return null;
  if (typeof value === 'string') return value.slice(0, 10);
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Every definition, options attached, in the order the settings screen shows them. */
const readDefinitions = cache(async (): Promise<CustomFieldDefinition[]> => {
  const rows = await queryRows<DefinitionRow>(
    `SELECT id, entity, field_key, label, section, field_type, help_text, placeholder,
            default_value, max_length, min_value, max_value, is_required, show_in_list,
            is_active, sort_order
       FROM custom_fields
      ORDER BY entity ASC, sort_order ASC, label ASC`
  );
  const options = await queryRows<OptionRow>(
    `SELECT id, field_id, name, colour, sort_order, is_active
       FROM custom_field_options
      ORDER BY field_id ASC, sort_order ASC, name ASC`
  );

  const byField = new Map<string, CustomFieldOption[]>();
  for (const option of options) {
    const list = byField.get(option.field_id) ?? [];
    list.push({
      id: option.id,
      name: option.name,
      colour: option.colour,
      sortOrder: Number(option.sort_order),
      isActive: Number(option.is_active) === 1,
    });
    byField.set(option.field_id, list);
  }

  return rows.map((row) => ({
    id: row.id,
    entity: isCustomFieldEntity(row.entity) ? row.entity : 'customer',
    key: row.field_key,
    label: row.label,
    section: row.section,
    type: isCustomFieldType(row.field_type) ? row.field_type : 'text',
    helpText: row.help_text,
    placeholder: row.placeholder,
    defaultValue: row.default_value,
    maxLength: row.max_length === null ? null : Number(row.max_length),
    minValue: toNumberOrNull(row.min_value),
    maxValue: toNumberOrNull(row.max_value),
    isRequired: Number(row.is_required) === 1,
    showInList: Number(row.show_in_list) === 1,
    isActive: Number(row.is_active) === 1,
    sortOrder: Number(row.sort_order),
    options: byField.get(row.id) ?? [],
  }));
});

/** Every definition of every entity — what the settings screen and the report builder read. */
export async function listAllCustomFields(): Promise<CustomFieldDefinition[]> {
  await verifySession();
  return readDefinitions();
}

/** One entity's definitions, switched-off ones included (the settings screen needs those). */
export async function listCustomFields(entity: CustomFieldEntity): Promise<CustomFieldDefinition[]> {
  await verifySession();
  return (await readDefinitions()).filter((field) => field.entity === entity);
}

/** The definitions a form, table or report may show: active for this entity, in order. */
export async function getActiveCustomFields(entity: CustomFieldEntity): Promise<CustomFieldDefinition[]> {
  await verifySession();
  return activeCustomFields((await readDefinitions()).filter((field) => field.entity === entity));
}

/** Definitions grouped by section, for the form and the record card. */
export async function getCustomFieldGroups(
  entity: CustomFieldEntity
): Promise<{ section: string | null; fields: CustomFieldDefinition[] }[]> {
  return groupCustomFields(await getActiveCustomFields(entity));
}

type ValueRow = {
  entity_id: string;
  field_key: string;
  field_type: string;
  value_text: string | null;
  value_number: string | number | null;
  value_date: Date | string | null;
  value_bool: number | null;
};

/** One value row, in the shape the forms and the record card read. */
function storedValue(row: ValueRow): CustomFieldStoredValue {
  const type = isCustomFieldType(row.field_type) ? row.field_type : 'text';

  if (type === 'checkbox') return { bool: Number(row.value_bool ?? 0) === 1 };
  if (type === 'number' || type === 'decimal') return { number: toNumberOrNull(row.value_number) };
  if (type === 'date') return { date: isoDateOnly(row.value_date) };
  return { text: row.value_text };
}

/**
 * Every custom value of several records at once, keyed by record id and then by field
 * key. One query for a whole table page, exactly like the rest of the list reads.
 */
export async function readCustomFieldValuesForMany(
  entity: CustomFieldEntity,
  entityIds: string[]
): Promise<Map<string, CustomFieldValues>> {
  await verifySession();

  const result = new Map<string, CustomFieldValues>();
  const ids = Array.from(new Set(entityIds.filter((id) => typeof id === 'string' && id !== '')));
  if (ids.length === 0) return result;

  const rows = await queryRows<ValueRow>(
    `SELECT v.entity_id, f.field_key, f.field_type, v.value_text, v.value_number, v.value_date, v.value_bool
       FROM custom_field_values v
       JOIN custom_fields f ON f.id = v.field_id
      WHERE v.entity = ? AND v.entity_id IN (${ids.map(() => '?').join(', ')})`,
    [entity, ...ids]
  );

  for (const row of rows) {
    const values = result.get(row.entity_id) ?? {};
    values[row.field_key] = storedValue(row);
    result.set(row.entity_id, values);
  }

  return result;
}

/** One record's custom values. */
export async function readCustomFieldValues(
  entity: CustomFieldEntity,
  entityId: string
): Promise<CustomFieldValues> {
  const all = await readCustomFieldValuesForMany(entity, [entityId]);
  return all.get(entityId) ?? {};
}

/**
 * Writes one record's custom values on the caller's transaction.
 *
 * A field that is missing from `values` is left exactly as it is: the definitions passed
 * in are the active ones, and a field that was switched off must not lose its data just
 * because a record was saved. A field whose value was cleared is deleted instead of
 * being stored blank, so "not set" has one representation.
 */
export async function writeCustomFieldValues(
  connection: PoolConnection,
  entity: CustomFieldEntity,
  entityId: string,
  definitions: CustomFieldDefinition[],
  values: Record<string, CustomFieldStoredValue>,
  actorId: string | null
): Promise<void> {
  for (const field of definitions) {
    const value = values[field.key];
    if (!value) continue;

    if (customFieldValueIsEmpty(field, value)) {
      await runOn(
        connection,
        'DELETE FROM custom_field_values WHERE field_id = ? AND entity_id = ?',
        [field.id, entityId]
      );
      continue;
    }

    const stored = customFieldStorage(field, value);
    const bool = stored.bool === null ? null : stored.bool ? 1 : 0;

    const updated = await runOn(
      connection,
      `UPDATE custom_field_values
          SET entity = ?, value_text = ?, value_number = ?, value_date = ?, value_bool = ?, updated_by = ?
        WHERE field_id = ? AND entity_id = ?`,
      [entity, stored.text, stored.number, stored.date, bool, actorId, field.id, entityId]
    );

    if (updated.affectedRows > 0) continue;

    await runOn(
      connection,
      `INSERT INTO custom_field_values
         (id, field_id, entity, entity_id, value_text, value_number, value_date, value_bool, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [uuidv4(), field.id, entity, entityId, stored.text, stored.number, stored.date, bool, actorId]
    );
  }
}

/**
 * Removes the custom values of records that are being deleted.
 *
 * The value rows have no foreign key to `customers`/`contacts`/`quotes` — a polymorphic
 * `entity_id` cannot carry one — so every purge path has to call this itself, inside the
 * same transaction as the delete.
 */
export async function deleteCustomFieldValues(
  connection: PoolConnection,
  entity: CustomFieldEntity,
  entityIds: string[]
): Promise<void> {
  const ids = Array.from(new Set(entityIds.filter((id) => typeof id === 'string' && id !== '')));
  if (ids.length === 0) return;

  await runOn(
    connection,
    `DELETE FROM custom_field_values WHERE entity = ? AND entity_id IN (${ids.map(() => '?').join(', ')})`,
    [entity, ...ids]
  );
}

/** Everything the settings form submits; every value arrives as a string. */
export type CustomFieldInput = {
  entity: string;
  /** Read-only once created: forms and saved views address the field by this name. */
  key: string;
  label: string;
  section: string;
  type: string;
  helpText: string;
  placeholder: string;
  defaultValue: string;
  maxLength: string;
  minValue: string;
  maxValue: string;
  isRequired: boolean;
  showInList: boolean;
  isActive: boolean;
  sortOrder: string;
  /** The choices, as the hidden JSON field the settings form keeps in step. */
  options: unknown;
};

export type CustomFieldWriteResult =
  | { ok: true; id: string; label: string }
  | { ok: false; error: string; field?: string };

export type CustomFieldDeleteResult =
  | { ok: true; label: string; values: number }
  | { ok: false; error: string };

/** `field_key` is used inside input names and report configs, so it is deliberately narrow. */
const KEY_PATTERN = /^[a-z][a-z0-9_]{0,49}$/;
const COLOUR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const MAX_OPTION_NAME = 100;
const MAX_LABEL = 100;

type NormalisedOption = {
  /** `null` for a choice that has not been saved yet. */
  id: string | null;
  name: string;
  colour: string | null;
  isActive: boolean;
};

type NormalisedDefinition = {
  entity: CustomFieldEntity;
  key: string;
  label: string;
  section: string | null;
  type: CustomFieldType;
  helpText: string | null;
  placeholder: string | null;
  defaultValue: string | null;
  maxLength: number | null;
  minValue: number | null;
  maxValue: number | null;
  isRequired: boolean;
  showInList: boolean;
  isActive: boolean;
  sortOrder: number;
  options: NormalisedOption[];
};

function optionalText(value: string, limit: number): { ok: true; value: string | null } | { ok: false; error: string } {
  const trimmed = String(value ?? '').trim();
  if (trimmed === '') return { ok: true, value: null };
  if (trimmed.length > limit) return { ok: false, error: `That value is limited to ${limit} characters.` };
  return { ok: true, value: trimmed };
}

function optionalInteger(
  value: string,
  min: number,
  max: number
): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = String(value ?? '').trim();
  if (trimmed === '') return { ok: true, value: null };
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    return { ok: false, error: `Enter a whole number between ${min} and ${max}.` };
  }
  return { ok: true, value: parsed };
}

function optionalDecimal(
  value: string
): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = String(value ?? '').trim();
  if (trimmed === '') return { ok: true, value: null };
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return { ok: false, error: 'Enter a number.' };
  return { ok: true, value: parsed };
}

/** The choices, parsed defensively: the JSON arrives from a form a POST can forge. */
function readOptions(
  raw: unknown
): { ok: true; value: NormalisedOption[] } | { ok: false; error: string } {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    if (raw.trim() === '') return { ok: true, value: [] };
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ok: false, error: 'The choices could not be read — please try again.' };
    }
  }

  if (!Array.isArray(parsed)) return { ok: true, value: [] };

  const options: NormalisedOption[] = [];
  const seen = new Set<string>();

  for (const entry of parsed.slice(0, 100)) {
    if (!entry || typeof entry !== 'object') continue;
    const row = entry as { id?: unknown; name?: unknown; colour?: unknown; isActive?: unknown };
    const name = typeof row.name === 'string' ? row.name.trim() : '';
    if (name === '') continue;
    if (name.length > MAX_OPTION_NAME) {
      return { ok: false, error: `A choice is limited to ${MAX_OPTION_NAME} characters.` };
    }
    if (seen.has(name.toLowerCase())) {
      return { ok: false, error: `The choice "${name}" is listed twice.` };
    }
    seen.add(name.toLowerCase());

    const colour = typeof row.colour === 'string' ? row.colour.trim() : '';
    if (colour !== '' && !COLOUR_PATTERN.test(colour)) {
      return { ok: false, error: `The colour for "${name}" must be a hex colour such as #f59e0b.` };
    }

    options.push({
      id: typeof row.id === 'string' && row.id !== '' ? row.id : null,
      name,
      colour: colour === '' ? null : colour.toLowerCase(),
      isActive: row.isActive !== false,
    });
  }

  return { ok: true, value: options };
}

/** Shape checks for a definition. The key's uniqueness is a database question, below. */
function normaliseDefinition(
  input: CustomFieldInput
): { ok: true; value: NormalisedDefinition } | { ok: false; error: string; field?: string } {
  if (!isCustomFieldEntity(input.entity)) {
    return { ok: false, error: 'Pick whether this field belongs to customers, contacts or quotes.' };
  }

  const key = String(input.key ?? '').trim().toLowerCase();
  if (!KEY_PATTERN.test(key)) {
    return {
      ok: false,
      error: 'The key must start with a letter and use only lowercase letters, numbers and underscores.',
      field: 'key',
    };
  }

  const label = String(input.label ?? '').trim();
  if (label === '') return { ok: false, error: 'Give the field a name.', field: 'label' };
  if (label.length > MAX_LABEL) {
    return { ok: false, error: `The name is limited to ${MAX_LABEL} characters.`, field: 'label' };
  }

  if (!isCustomFieldType(input.type)) return { ok: false, error: 'Pick a field type.', field: 'type' };

  const section = optionalText(input.section, 100);
  if (!section.ok) return { ok: false, error: section.error, field: 'section' };
  const helpText = optionalText(input.helpText, 255);
  if (!helpText.ok) return { ok: false, error: helpText.error, field: 'helpText' };
  const placeholder = optionalText(input.placeholder, 100);
  if (!placeholder.ok) return { ok: false, error: placeholder.error, field: 'placeholder' };

  const maxLength = optionalInteger(input.maxLength, 1, customFieldMaxLength(input.type, 4000) || 4000);
  if (!maxLength.ok) return { ok: false, error: maxLength.error, field: 'maxLength' };

  const minValue = optionalDecimal(input.minValue);
  if (!minValue.ok) return { ok: false, error: minValue.error, field: 'minValue' };
  const maxValue = optionalDecimal(input.maxValue);
  if (!maxValue.ok) return { ok: false, error: maxValue.error, field: 'maxValue' };
  if (minValue.value !== null && maxValue.value !== null && minValue.value > maxValue.value) {
    return { ok: false, error: 'The lowest value cannot be above the highest.', field: 'minValue' };
  }

  const sortOrder = optionalInteger(input.sortOrder, 0, 9999);
  if (!sortOrder.ok) return { ok: false, error: sortOrder.error, field: 'sortOrder' };

  const options = readOptions(input.options);
  if (!options.ok) return { ok: false, error: options.error, field: 'options' };

  const hasOptions = customFieldHasOptions(input.type);
  if (hasOptions && options.value.length === 0) {
    return { ok: false, error: 'Add at least one choice, or pick a different field type.', field: 'options' };
  }

  // A default is only meaningful for the types whose value is not an option id: the
  // choices do not exist yet while a new field is being defined, so pre-selecting one
  // would mean guessing its id.
  let defaultValue: string | null = null;
  if (!hasOptions && String(input.defaultValue ?? '').trim() !== '') {
    const synthetic: CustomFieldDefinition = {
      id: 'pending',
      entity: input.entity,
      key,
      label,
      section: section.value,
      type: input.type,
      helpText: null,
      placeholder: null,
      defaultValue: null,
      maxLength: maxLength.value,
      minValue: minValue.value,
      maxValue: maxValue.value,
      isRequired: false,
      showInList: false,
      isActive: true,
      sortOrder: 0,
      options: [],
    };
    const checked = normaliseCustomFieldValues([synthetic], { [key]: input.defaultValue });
    if (!checked.ok) return { ok: false, error: checked.error, field: 'defaultValue' };

    const normalised = checked.value[key];
    if (input.type === 'checkbox') defaultValue = normalised.bool ? '1' : '0';
    else if (input.type === 'number' || input.type === 'decimal') defaultValue = String(normalised.number ?? '');
    else if (input.type === 'date') defaultValue = normalised.date ?? null;
    else defaultValue = normalised.text ?? null;

    if (defaultValue === '') defaultValue = null;
  }

  return {
    ok: true,
    value: {
      entity: input.entity,
      key,
      label,
      section: section.value,
      type: input.type,
      helpText: helpText.value,
      placeholder: placeholder.value,
      defaultValue,
      maxLength: maxLength.value,
      minValue: minValue.value,
      maxValue: maxValue.value,
      isRequired: input.isRequired === true,
      showInList: input.showInList === true,
      isActive: input.isActive !== false,
      sortOrder: sortOrder.value ?? 0,
      // Changing a picklist into a text field leaves no choices behind.
      options: hasOptions ? options.value : [],
    },
  };
}

function isDuplicateEntry(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { code?: string }).code === 'ER_DUP_ENTRY');
}

/** New fields go after the ones already on that entity unless a position is typed. */
async function nextSortOrder(entity: CustomFieldEntity): Promise<number> {
  const row = await queryOne<{ next: number | null }>(
    'SELECT MAX(sort_order) + 10 AS next FROM custom_fields WHERE entity = ?',
    [entity]
  );
  return Number(row?.next ?? 10);
}

/**
 * Adds a definition and its choices. Administrators only.
 *
 * The key is checked against the database rather than the memoised list, because two
 * administrators saving at the same moment would both see the old list — the unique
 * index is the real guard, and the friendly message below is what a clash looks like.
 */
export async function createCustomField(input: CustomFieldInput): Promise<CustomFieldWriteResult> {
  const actor = await verifySession();
  if (!actor.isAdmin) return { ok: false, error: ADMIN_ONLY_ERROR };

  const normalised = normaliseDefinition(input);
  if (!normalised.ok) return normalised;
  const value = normalised.value;

  const existing = await queryOne<{ id: string }>(
    'SELECT id FROM custom_fields WHERE entity = ? AND field_key = ? LIMIT 1',
    [value.entity, value.key]
  );
  if (existing) {
    return {
      ok: false,
      error: `${CUSTOM_FIELD_ENTITY_LABELS[value.entity]} already have a field with the key "${value.key}".`,
      field: 'key',
    };
  }

  const id = uuidv4();
  const sortOrder = value.sortOrder > 0 ? value.sortOrder : await nextSortOrder(value.entity);

  try {
    await withTransaction(async (connection) => {
      await runOn(
        connection,
        `INSERT INTO custom_fields
           (id, entity, field_key, label, section, field_type, help_text, placeholder, default_value,
            max_length, min_value, max_value, is_required, show_in_list, is_active, sort_order, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          value.entity,
          value.key,
          value.label,
          value.section,
          value.type,
          value.helpText,
          value.placeholder,
          value.defaultValue,
          value.maxLength,
          value.minValue,
          value.maxValue,
          value.isRequired ? 1 : 0,
          value.showInList ? 1 : 0,
          value.isActive ? 1 : 0,
          sortOrder,
          actor.id,
        ]
      );

      for (const [index, option] of value.options.entries()) {
        await runOn(
          connection,
          `INSERT INTO custom_field_options (id, field_id, name, colour, sort_order, is_active)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [uuidv4(), id, option.name, option.colour, index + 1, option.isActive ? 1 : 0]
        );
      }
    });
  } catch (error) {
    if (isDuplicateEntry(error)) {
      return { ok: false, error: 'A field with that key already exists.', field: 'key' };
    }
    console.error('[custom-fields] create failed', error);
    return { ok: false, error: 'Could not add that field. Please try again.' };
  }

  return { ok: true, id, label: value.label };
}

/**
 * Saves a definition. Administrators only.
 *
 * The key and the entity are deliberately not editable: forms, saved views and reports
 * address a field by `entity` + `key`, so renaming either would silently empty the
 * columns and filters built on it. The label, section, help, ordering and choices are
 * all editable, and a choice that is dropped from the list is switched off rather than
 * deleted — records holding it keep reading its name.
 */
export async function updateCustomField(id: string, input: CustomFieldInput): Promise<CustomFieldWriteResult> {
  const actor = await verifySession();
  if (!actor.isAdmin) return { ok: false, error: ADMIN_ONLY_ERROR };
  if (!id) return { ok: false, error: 'Missing field.' };

  const current = await queryOne<{
    id: string;
    entity: string;
    field_key: string;
    field_type: string;
    sort_order: number;
  }>(
    'SELECT id, entity, field_key, field_type, sort_order FROM custom_fields WHERE id = ? LIMIT 1',
    [id]
  );
  if (!current) return { ok: false, error: 'That field no longer exists.' };

  const normalised = normaliseDefinition({ ...input, key: current.field_key, entity: current.entity });
  if (!normalised.ok) return normalised;
  const value = normalised.value;
  // A blank position keeps the one the field already holds, like the status list.
  const sortOrder = value.sortOrder > 0 ? value.sortOrder : Number(current.sort_order);

  if (current.field_type !== value.type) {
    const used = await queryOne<{ total: number }>(
      'SELECT COUNT(*) AS total FROM custom_field_values WHERE field_id = ?',
      [id]
    );
    if (Number(used?.total ?? 0) > 0) {
      return {
        ok: false,
        error: 'This field already holds values, so its type cannot change. Create a new field instead.',
        field: 'type',
      };
    }
  }

  try {
    await withTransaction(async (connection) => {
      await runOn(
        connection,
        `UPDATE custom_fields
            SET label = ?, section = ?, field_type = ?, help_text = ?, placeholder = ?, default_value = ?,
                max_length = ?, min_value = ?, max_value = ?, is_required = ?, show_in_list = ?,
                is_active = ?, sort_order = ?, updated_at = CURRENT_TIMESTAMP, updated_by = ?
          WHERE id = ?`,
        [
          value.label,
          value.section,
          value.type,
          value.helpText,
          value.placeholder,
          value.defaultValue,
          value.maxLength,
          value.minValue,
          value.maxValue,
          value.isRequired ? 1 : 0,
          value.showInList ? 1 : 0,
          value.isActive ? 1 : 0,
          sortOrder,
          actor.id,
          id,
        ]
      );

      const stored = await queryRowsOn<{ id: string; name: string }>(
        connection,
        'SELECT id, name FROM custom_field_options WHERE field_id = ?',
        [id]
      );
      const storedIds = new Set(stored.map((option) => option.id));
      const kept = new Set<string>();

      for (const [index, option] of value.options.entries()) {
        if (option.id && storedIds.has(option.id)) {
          kept.add(option.id);
          await runOn(
            connection,
            'UPDATE custom_field_options SET name = ?, colour = ?, sort_order = ?, is_active = ? WHERE id = ? AND field_id = ?',
            [option.name, option.colour, index + 1, option.isActive ? 1 : 0, option.id, id]
          );
          continue;
        }

        await runOn(
          connection,
          `INSERT INTO custom_field_options (id, field_id, name, colour, sort_order, is_active)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [uuidv4(), id, option.name, option.colour, index + 1, option.isActive ? 1 : 0]
        );
      }

      // A choice that left the form is retired, never deleted: `custom_field_values` stores
      // the id, and a record holding it must keep reading a name.
      for (const option of stored) {
        if (kept.has(option.id)) continue;
        await runOn(
          connection,
          'UPDATE custom_field_options SET is_active = 0 WHERE id = ? AND field_id = ?',
          [option.id, id]
        );
      }
    });
  } catch (error) {
    if (isDuplicateEntry(error)) {
      return { ok: false, error: 'Two choices cannot share a name.', field: 'options' };
    }
    console.error('[custom-fields] update failed', error);
    return { ok: false, error: 'Could not save that field. Please try again.' };
  }

  return { ok: true, id, label: value.label };
}

/**
 * Switches a field on or off. Administrators only.
 *
 * Switching off is the reversible alternative to deleting: the forms, lists and reports
 * stop offering it, and every stored value stays exactly where it is.
 */
export async function setCustomFieldActive(
  id: string,
  isActive: boolean
): Promise<{ ok: true } | { ok: false; error: string }> {
  const actor = await verifySession();
  if (!actor.isAdmin) return { ok: false, error: ADMIN_ONLY_ERROR };
  if (!id) return { ok: false, error: 'Missing field.' };

  const existing = await queryOne<{ id: string }>('SELECT id FROM custom_fields WHERE id = ? LIMIT 1', [id]);
  if (!existing) return { ok: false, error: 'That field no longer exists.' };

  try {
    await run(
      'UPDATE custom_fields SET is_active = ?, updated_at = CURRENT_TIMESTAMP, updated_by = ? WHERE id = ?',
      [isActive ? 1 : 0, actor.id, id]
    );
  } catch (error) {
    console.error('[custom-fields] activate/deactivate failed', error);
    return { ok: false, error: 'Could not change that field. Please try again.' };
  }

  return { ok: true };
}

/**
 * Removes a definition for good. Administrators only, and irreversible.
 *
 * The definition's choices and every value recorded against it cascade away with it
 * (`ON DELETE CASCADE`), so the caller is told how many values that was — the same
 * number the confirmation dialog warns about.
 */
/** Escapes the LIKE wildcards, matching the tables' own term builder. */
function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
}

/**
 * One administrator-defined column's filter, as SQL plus bound parameters.
 *
 * The value table is read through an `EXISTS`, so a filter never multiplies rows and
 * never needs a join in the list query. Values within one column are OR'd (the same
 * rule the built-in columns follow), `none` means "no value row", and a numeric range
 * is its own ANDed predicate. `recordIdSql` is the record's id expression in the
 * surrounding query (`cu.id`, `t.id`, `q.id`).
 *
 * Returns `null` when the filter holds nothing usable, so the caller can skip it.
 */
export function customFieldFilterSql(args: {
  field: CustomFieldDefinition;
  recordIdSql: string;
  values: string[];
  range: { min?: number; max?: number };
}): { sql: string; params: SqlParam[] } | null {
  const { field, recordIdSql, values, range } = args;
  const kind = customFieldFilterKind(field.type);
  const clauses: string[] = [];
  const params: SqlParam[] = [];

  if (values.includes('none')) {
    clauses.push(
      `NOT EXISTS (SELECT 1 FROM custom_field_values v WHERE v.field_id = ? AND v.entity_id = ${recordIdSql})`
    );
    params.push(field.id);
  }

  const valuePredicates: string[] = [];
  const valueParams: SqlParam[] = [];

  if (kind === 'boolean') {
    const flags = Array.from(new Set(values.filter((value) => value === 'true' || value === 'false')));
    if (flags.length > 0) {
      valuePredicates.push(`v.value_bool IN (${flags.map(() => '?').join(', ')})`);
      valueParams.push(...flags.map((flag) => (flag === 'true' ? 1 : 0)));
    }
  } else if (kind === 'number') {
    // The number filter is a min/max range, handled below.
  } else if (kind === 'choice') {
    const ids = values.filter((value) => value !== 'none');
    if (ids.length > 0) {
      if (field.type === 'multiselect') {
        // `value_text` holds a JSON array of option ids; JSON_CONTAINS matches one member.
        for (const id of ids) {
          valuePredicates.push('JSON_CONTAINS(v.value_text, JSON_QUOTE(?))');
          valueParams.push(id);
        }
      } else {
        valuePredicates.push(`v.value_text IN (${ids.map(() => '?').join(', ')})`);
        valueParams.push(...ids);
      }
    }
  } else if (kind === 'date') {
    // The filter box is text, so a partial date (`2026-03`) narrows the year or month.
    for (const value of values.filter((entry) => entry !== 'none')) {
      valuePredicates.push("DATE_FORMAT(v.value_date, '%Y-%m-%d') LIKE ?");
      valueParams.push(likePattern(value));
    }
  } else {
    for (const value of values.filter((entry) => entry !== 'none')) {
      valuePredicates.push('v.value_text LIKE ?');
      valueParams.push(likePattern(value));
    }
  }

  if (valuePredicates.length > 0) {
    clauses.push(
      `EXISTS (SELECT 1 FROM custom_field_values v WHERE v.field_id = ? AND v.entity_id = ${recordIdSql} AND (${valuePredicates.join(
        ' OR '
      )}))`
    );
    params.push(field.id, ...valueParams);
  }

  if (kind === 'number' && (range.min !== undefined || range.max !== undefined)) {
    const bounds: string[] = [];
    if (range.min !== undefined) {
      bounds.push('v.value_number >= ?');
      params.push(range.min);
    }
    if (range.max !== undefined) {
      bounds.push('v.value_number <= ?');
      params.push(range.max);
    }
    // The field id is bound here too, so it goes before the bounds it precedes in SQL.
    const boundsParams = params.splice(params.length - bounds.length, bounds.length);
    clauses.push(
      `EXISTS (SELECT 1 FROM custom_field_values v WHERE v.field_id = ? AND v.entity_id = ${recordIdSql} AND ${bounds.join(
        ' AND '
      )})`
    );
    params.push(field.id, ...boundsParams);
  }

  if (clauses.length === 0) return null;
  return { sql: `(${clauses.join(' AND ')})`, params };
}

/**
 * A sort on one administrator-defined column: a correlated subquery reading the one
 * typed column the field stores into. Empty values sort as NULL, exactly as they read.
 */
export function customFieldSortSql(
  field: CustomFieldDefinition,
  recordIdSql: string
): { sql: string; params: SqlParam[] } {
  const kind = customFieldFilterKind(field.type);
  const column =
    kind === 'number'
      ? 'v.value_number'
      : kind === 'date'
        ? 'v.value_date'
        : kind === 'boolean'
          ? 'v.value_bool'
          : 'v.value_text';

  return {
    sql: `(SELECT ${column} FROM custom_field_values v WHERE v.field_id = ? AND v.entity_id = ${recordIdSql} LIMIT 1)`,
    params: [field.id],
  };
}

/**
 * Removes a definition for good. Administrators only, and irreversible.
 *
 * The definition's choices and every value recorded against it cascade away with it
 * (`ON DELETE CASCADE`), so the caller is told how many values that was — the same
 * number the confirmation dialog warns about.
 */
export async function deleteCustomField(id: string): Promise<CustomFieldDeleteResult> {
  const actor = await verifySession();
  if (!actor.isAdmin) return { ok: false, error: ADMIN_ONLY_ERROR };
  if (!id) return { ok: false, error: 'Missing field.' };

  try {
    return await withTransaction(async (connection) => {
      const field = await queryOneOn<{ label: string }>(
        connection,
        'SELECT label FROM custom_fields WHERE id = ? LIMIT 1',
        [id]
      );
      if (!field) return { ok: false as const, error: 'That field no longer exists.' };

      const counted = await queryOneOn<{ total: number }>(
        connection,
        'SELECT COUNT(*) AS total FROM custom_field_values WHERE field_id = ?',
        [id]
      );

      await runOn(connection, 'DELETE FROM custom_fields WHERE id = ?', [id]);

      return { ok: true as const, label: field.label, values: Number(counted?.total ?? 0) };
    });
  } catch (error) {
    console.error('[custom-fields] delete failed', error);
    return { ok: false, error: 'Could not delete that field. Please try again.' };
  }
}
