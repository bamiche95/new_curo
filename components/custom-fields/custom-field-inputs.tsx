'use client';

import {
  customFieldChoices,
  customFieldInputName,
  customFieldMaxLength,
  groupCustomFields,
  type CustomFieldDefinition,
} from '@/lib/custom-fields';

const labelClasses = 'block text-sm font-medium text-zinc-700 dark:text-zinc-300';
const hintClasses = 'mt-1 text-xs text-zinc-500 dark:text-zinc-400';
const inputClasses =
  'crm-input-control mt-1 w-full rounded-lg border px-3 py-2 text-sm outline-none transition';
const errorInputClasses = 'border-red-400 dark:border-red-700';

/** The HTML input type for every single-line type. */
function inputType(type: CustomFieldDefinition['type']): string {
  if (type === 'email') return 'email';
  if (type === 'tel') return 'tel';
  if (type === 'url') return 'url';
  if (type === 'number' || type === 'decimal') return 'number';
  if (type === 'date') return 'date';
  return 'text';
}

function inputStep(type: CustomFieldDefinition['type']): string | undefined {
  if (type === 'number') return '1';
  if (type === 'decimal') return 'any';
  return undefined;
}

/**
 * One custom field, as the form control its type deserves.
 *
 * Every control is uncontrolled so the form still submits natively (and keeps working
 * before hydration): `defaultValue` is what the record stores, and the Server Action
 * re-reads and re-validates it. The one exception is a checkbox, where "off" submits
 * nothing at all — the action reads the absence as `false`, which is exactly why a
 * checkbox always has a stored value.
 */
function CustomFieldControl({
  field,
  value,
  invalid,
}: {
  field: CustomFieldDefinition;
  value: string | string[] | undefined;
  invalid: boolean;
}) {
  const name = customFieldInputName(field.key);
  const id = name;
  const limit = customFieldMaxLength(field.type, field.maxLength);
  const describedBy = field.helpText ? `${name}-help` : undefined;
  const classes = `${inputClasses} ${invalid ? errorInputClasses : ''}`;
  const required = field.isRequired ? <span className="text-red-600 dark:text-red-400"> *</span> : null;
  const help = field.helpText ? (
    <p id={describedBy} className={hintClasses}>
      {field.helpText}
    </p>
  ) : null;

  if (field.type === 'checkbox') {
    return (
      <div className="sm:col-span-2">
        <div className="flex items-start gap-2">
          <input
            id={id}
            name={name}
            type="checkbox"
            value="on"
            defaultChecked={value === 'true' || value === 'on'}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy}
            className="mt-0.5 h-4 w-4 rounded border-zinc-300 dark:border-zinc-700"
          />
          <label className={labelClasses} htmlFor={id}>
            {field.label}
            {required}
          </label>
        </div>
        {field.helpText ? (
          <p id={describedBy} className={`${hintClasses} ml-6`}>
            {field.helpText}
          </p>
        ) : null}
      </div>
    );
  }

  if (field.type === 'picklist') {
    const selected = typeof value === 'string' ? value : '';
    // A retired choice still renders when the record holds it, so opening a record to
    // edit something else cannot silently clear that value.
    const choices = customFieldChoices(field).filter(
      (option) => option.isActive || option.id === selected
    );

    return (
      <div>
        <label className={labelClasses} htmlFor={id}>
          {field.label}
          {required}
        </label>
        <select
          id={id}
          name={name}
          defaultValue={selected}
          required={field.isRequired}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          className={classes}
        >
          <option value="">{field.placeholder ?? 'Not set'}</option>
          {choices.map((option) => (
            <option key={option.id} value={option.id}>
              {option.name}
              {option.isActive ? '' : ' (retired)'}
            </option>
          ))}
        </select>
        {help}
      </div>
    );
  }

  if (field.type === 'multiselect') {
    const selected = Array.isArray(value) ? value : [];
    const choices = customFieldChoices(field).filter(
      (option) => option.isActive || selected.includes(option.id)
    );

    return (
      <div className="sm:col-span-2">
        <label className={labelClasses} htmlFor={id}>
          {field.label}
          {required}
        </label>
        <select
          id={id}
          name={name}
          multiple
          defaultValue={selected}
          required={field.isRequired}
          size={Math.min(8, Math.max(2, choices.length))}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          className={classes}
        >
          {choices.map((option) => (
            <option key={option.id} value={option.id}>
              {option.name}
              {option.isActive ? '' : ' (retired)'}
            </option>
          ))}
        </select>
        <p className={hintClasses}>
          {field.helpText ? `${field.helpText} ` : ''}
          Hold Ctrl (or Cmd) to choose more than one.
        </p>
      </div>
    );
  }

  if (field.type === 'textarea') {
    return (
      <div className="sm:col-span-2">
        <label className={labelClasses} htmlFor={id}>
          {field.label}
          {required}
        </label>
        <textarea
          id={id}
          name={name}
          rows={3}
          defaultValue={typeof value === 'string' ? value : ''}
          maxLength={limit || undefined}
          required={field.isRequired}
          placeholder={field.placeholder ?? undefined}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          className={classes}
        />
        {help}
      </div>
    );
  }

  return (
    <div>
      <label className={labelClasses} htmlFor={id}>
        {field.label}
        {required}
      </label>
      <input
        id={id}
        name={name}
        type={inputType(field.type)}
        step={inputStep(field.type)}
        defaultValue={typeof value === 'string' ? value : ''}
        maxLength={limit || undefined}
        min={field.minValue ?? undefined}
        max={field.maxValue ?? undefined}
        required={field.isRequired}
        placeholder={field.placeholder ?? undefined}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        className={classes}
      />
      {help}
    </div>
  );
}

/**
 * The custom fields of one form, grouped under their sections.
 *
 * Rendering nothing when the entity has no active fields is deliberate: a database with
 * no custom fields must look exactly like it did before this feature existed.
 */
export function CustomFieldInputs({
  fields,
  values,
  invalidField,
}: {
  fields: CustomFieldDefinition[];
  /** Keyed by field key; a missing key falls back to the field's default. */
  values?: Record<string, string | string[]>;
  /** The `field` a rejected save reported (`cf_<key>`), so the control can highlight it. */
  invalidField?: string | null;
}) {
  if (fields.length === 0) return null;

  return (
    <>
      {groupCustomFields(fields).map((group) => (
        <section key={group.section ?? '__none'} className="crm-panel rounded-xl border p-5">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
            {group.section ?? 'Additional details'}
          </h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {group.fields.map((field) => (
              <CustomFieldControl
                key={field.id}
                field={field}
                value={values?.[field.key]}
                invalid={invalidField === customFieldInputName(field.key)}
              />
            ))}
          </div>
        </section>
      ))}
    </>
  );
}