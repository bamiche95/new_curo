/**
 * The report builder's view of administrator-defined fields.
 *
 * Each definition becomes an ordinary `ReportField`, so the builder, the filters, the
 * SQL generator, the CSV and the printout need no special case for it — the only thing
 * that changes is where the expression reads from.
 *
 * Two rules keep that safe:
 *
 * 1. The expression is a **correlated subquery** on `custom_field_values`, keyed by the
 *    field's own id, which is read from the database and validated as a UUID here. No
 *    part of the expression comes from a URL, so a filter key can only ever select a
 *    descriptor from this map.
 * 2. Keys are `customer.cf_<field key>` — a dot namespaced like every other report
 *    column, and no colon, because a report filter is `key:operator:values` and a colon
 *    inside the key would split it.
 *
 * Picklists report their choice *names*, not the stored option ids: a report that
 * printed `3f2a…` where "Hazardous" belongs would be worse than no column at all.
 * Multiselects join their names in the picker's own order.
 */
import type { CustomFieldDefinition, CustomFieldEntity } from '@/lib/custom-fields';
import type { ReportExtraFields, ReportField, ReportSourceKey } from '@/lib/report-fields';

/** Which report module owns each entity's records. */
const ENTITY_MODULE: Record<CustomFieldEntity, ReportSourceKey> = {
  customer: 'customers',
  contact: 'contacts',
  quote: 'quotes',
};

/** The alias each module always joins under (`lib/report-fields.ts` keeps them in step). */
const MODULE_ALIAS: Record<CustomFieldEntity, string> = {
  customer: 'cu',
  contact: 'ct',
  quote: 'q',
};

/** A definition id is a UUID; anything else is not something to interpolate into SQL. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The report column key for a custom field. */
export function customReportFieldKey(entity: CustomFieldEntity, key: string): string {
  return `${ENTITY_MODULE[entity]}.cf_${key}`;
}

/** The `WHERE` that pins one value row to one record. */
function rowScope(fieldId: string, entity: CustomFieldEntity, record: string): string {
  return `v.field_id = '${fieldId}' AND v.entity = '${entity}' AND v.entity_id = ${record}`;
}

/** The descriptor for one field. */
function reportFieldFor(field: CustomFieldDefinition): ReportField | null {
  if (!UUID_PATTERN.test(field.id)) return null;

  const record = `${MODULE_ALIAS[field.entity]}.id`;
  const scope = rowScope(field.id, field.entity, record);
  const value = `(SELECT v.value_text FROM custom_field_values v WHERE ${scope} LIMIT 1)`;
  const number = `(SELECT v.value_number FROM custom_field_values v WHERE ${scope} LIMIT 1)`;
  const date = `(SELECT v.value_date FROM custom_field_values v WHERE ${scope} LIMIT 1)`;
  const choiceName = (() => {
    const from = `FROM custom_field_values v JOIN custom_field_options o ON o.id = v.value_text WHERE ${scope}`;
    return `(SELECT o.name ${from} LIMIT 1)`;
  })();
  const choiceNames = (() => {
    const from =
      `FROM custom_field_values v JOIN custom_field_options o ON o.field_id = v.field_id ` +
      `AND JSON_CONTAINS(v.value_text, JSON_QUOTE(o.id)) WHERE ${scope}`;
    return `(SELECT GROUP_CONCAT(o.name ORDER BY o.sort_order SEPARATOR ', ') ${from})`;
  })();

  const base = {
    key: customReportFieldKey(field.entity, field.key),
    label: field.label,
    // A fresh report is never reshaped by a field somebody adds later.
    defaultVisible: false,
  };

  if (field.type === 'number') return { ...base, type: 'number', expression: number };
  if (field.type === 'decimal') return { ...base, type: 'number', expression: number };
  if (field.type === 'date') return { ...base, type: 'date', expression: date };
  if (field.type === 'checkbox') {
    return {
      ...base,
      type: 'text',
      expression: `CASE WHEN (SELECT v.value_bool FROM custom_field_values v WHERE ${scope} LIMIT 1) = 1 THEN 'Yes' ELSE 'No' END`,
    };
  }
  if (field.type === 'picklist') return { ...base, type: 'text', expression: choiceName };
  if (field.type === 'multiselect') return { ...base, type: 'text', expression: choiceNames };
  return { ...base, type: 'text', expression: value };
}

/**
 * Every active definition, grouped by the report module that owns it.
 *
 * Only active fields are offered: a switched-off field keeps its data but leaves the
 * report builder exactly as it leaves the forms and the tables.
 */
export function customReportFields(definitions: CustomFieldDefinition[]): ReportExtraFields {
  const extras: ReportExtraFields = {};

  for (const field of definitions) {
    if (!field.isActive) continue;
    const descriptor = reportFieldFor(field);
    if (!descriptor) continue;
    const moduleKey = ENTITY_MODULE[field.entity];
    (extras[moduleKey] ??= []).push(descriptor);
  }

  return extras;
}
