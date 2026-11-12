'use client';

import { useActionState, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Plus, X } from 'lucide-react';

import {
  createCustomFieldAction,
  updateCustomFieldAction,
  type CustomFieldFormState,
} from '@/lib/custom-field-actions';
import {
  CUSTOM_FIELD_ENTITY_LABELS,
  CUSTOM_FIELD_ENTITIES,
  CUSTOM_FIELD_TYPES,
  CUSTOM_FIELD_TYPE_HINTS,
  CUSTOM_FIELD_TYPE_LABELS,
  customFieldHasOptions,
  isCustomFieldEntity,
  suggestedCustomFieldKey,
  type CustomFieldDefinition,
  type CustomFieldType,
} from '@/lib/custom-fields';

const initialState: CustomFieldFormState = {};

const labelClasses = 'block text-sm font-medium text-zinc-700 dark:text-zinc-300';
const hintClasses = 'mt-1 text-xs text-zinc-500 dark:text-zinc-400';
const inputClasses =
  'crm-input-control mt-1 w-full rounded-lg border px-3 py-2 text-sm outline-none transition';
const errorInputClasses = 'border-red-400 dark:border-red-700';
const smallButtonClasses = 'crm-secondary-button rounded-lg border px-3 py-1.5 text-xs font-medium transition';

/** One editable choice; `id` is the stored option id, or `null` until it is saved. */
type OptionDraft = { id: string | null; name: string; colour: string; isActive: boolean };

/** Textual and numeric types have a scalar default; option types cannot pre-select one. */
function canHaveDefault(type: CustomFieldType): boolean {
  return !customFieldHasOptions(type);
}

function Field({
  name,
  label,
  hint,
  error,
  children,
}: {
  name: string;
  label: string;
  hint?: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div>
      <label className={labelClasses} htmlFor={name}>
        {label}
      </label>
      {children}
      {error ? <p className="mt-1 text-xs text-red-600 dark:text-red-400">{error}</p> : null}
      {hint ? <p className={hintClasses}>{hint}</p> : null}
    </div>
  );
}

/**
 * The create/edit form for one custom field.
 *
 * A field's key and entity are fixed once it exists: forms, saved views and reports
 * address the field by `cf_<key>`, so changing either would silently empty them. The
 * type is fixed too once the field holds values — the data layer refuses that with a
 * message, and the form says so before it is submitted.
 *
 * The choices are held in client state because they are a list the administrator adds
 * to and reorders, and they are submitted as one hidden JSON field — the same shape the
 * quote line editor uses. Everything else is a plain native input, so a rejected save
 * keeps what was typed without any echo-back plumbing.
 */
export function CustomFieldForm({
  mode,
  field,
  defaultEntity = 'customer',
  onSuccess,
  onCancel,
}: {
  mode: 'create' | 'edit';
  /** The definition being edited; absent when creating. */
  field?: CustomFieldDefinition;
  /** Which entity a new field starts on (the section the button was pressed in). */
  defaultEntity?: string;
  onSuccess: () => void;
  onCancel: () => void;
}) {
  const [state, action, pending] = useActionState<CustomFieldFormState, FormData>(
    mode === 'create' ? createCustomFieldAction : updateCustomFieldAction,
    initialState
  );

  const initialEntity: string =
    field?.entity ?? (isCustomFieldEntity(defaultEntity) ? defaultEntity : 'customer');
  const [entity] = useState(initialEntity);
  const [type, setType] = useState<CustomFieldType>(field?.type ?? 'text');
  const [label, setLabel] = useState(field?.label ?? '');
  const [key, setKey] = useState(field?.key ?? '');
  /** Once the key is typed by hand it stops following the label. */
  const [keyTouched, setKeyTouched] = useState(mode === 'edit');
  const [options, setOptions] = useState<OptionDraft[]>(() =>
    (field?.options ?? []).map((option) => ({
      id: option.id,
      name: option.name,
      colour: option.colour ?? '',
      isActive: option.isActive,
    }))
  );

  useEffect(() => {
    if (state.success) onSuccess();
  }, [state.success, onSuccess]);

  const onLabelChange = (value: string) => {
    setLabel(value);
    if (!keyTouched) setKey(suggestedCustomFieldKey(value));
  };

  const setOption = (index: number, patch: Partial<OptionDraft>) =>
    setOptions((current) =>
      current.map((option, position) => (position === index ? { ...option, ...patch } : option))
    );

  const addOption = () =>
    setOptions((current) => [...current, { id: null, name: '', colour: '', isActive: true }]);

  const removeOption = (index: number) =>
    setOptions((current) => current.filter((_, position) => position !== index));

  const moveOption = (index: number, direction: -1 | 1) =>
    setOptions((current) => {
      const next = [...current];
      const target = index + direction;
      if (target < 0 || target >= next.length) return current;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });

  const hasOptions = customFieldHasOptions(type);
  const invalid = (name: string) => state.field === name;
  const fieldClasses = (name: string) => `${inputClasses} ${invalid(name) ? errorInputClasses : ''}`;

  return (
    <form action={action} className="space-y-5">
      {field ? <input type="hidden" name="fieldId" value={field.id} /> : null}
      {mode === 'edit' ? <input type="hidden" name="entity" value={entity} /> : null}
      <input type="hidden" name="options" value={JSON.stringify(options)} />

      {state.error ? (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300"
        >
          {state.error}
        </p>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        {mode === 'create' ? (
          <Field
            name="entity"
            label="Belongs to"
            hint="A field belongs to one entity; add another for the others."
          >
            <select id="entity" name="entity" defaultValue={entity} className={inputClasses}>
              {CUSTOM_FIELD_ENTITIES.map((value) => (
                <option key={value} value={value}>
                  {CUSTOM_FIELD_ENTITY_LABELS[value]}
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <div>
            <p className={labelClasses}>Belongs to</p>
            <p className="mt-1 text-sm text-zinc-900 dark:text-zinc-50">
              {CUSTOM_FIELD_ENTITY_LABELS[field?.entity ?? 'customer']}
            </p>
            <p className={hintClasses}>The entity and key cannot change once a field exists.</p>
          </div>
        )}

        <Field
          name="label"
          label="Name"
          error={invalid('label') ? state.error : undefined}
          hint="What people read on the form, the record and the column header."
        >
          <input
            id="label"
            name="label"
            type="text"
            value={label}
            onChange={(event) => onLabelChange(event.target.value)}
            maxLength={100}
            required
            aria-invalid={invalid('label') || undefined}
            className={fieldClasses('label')}
          />
        </Field>

        <Field
          name="key"
          label="Key"
          error={invalid('key') ? state.error : undefined}
          hint={
            mode === 'create'
              ? 'Used inside forms and saved views (cf_<key>). Lowercase letters, numbers and underscores.'
              : 'Fixed: saved views and reports refer to this key.'
          }
        >
          <input
            id="key"
            name="key"
            type="text"
            value={key}
            onChange={(event) => {
              setKeyTouched(true);
              setKey(event.target.value);
            }}
            readOnly={mode === 'edit'}
            required
            maxLength={50}
            aria-invalid={invalid('key') || undefined}
            className={`${fieldClasses('key')} font-mono ${mode === 'edit' ? 'opacity-70' : ''}`}
          />
        </Field>

        <Field
          name="type"
          label="Type"
          error={invalid('type') ? state.error : undefined}
          hint={CUSTOM_FIELD_TYPE_HINTS[type]}
        >
          <select
            id="type"
            name="type"
            value={type}
            onChange={(event) => setType(event.target.value as CustomFieldType)}
            aria-invalid={invalid('type') || undefined}
            className={fieldClasses('type')}
          >
            {CUSTOM_FIELD_TYPES.map((value) => (
              <option key={value} value={value}>
                {CUSTOM_FIELD_TYPE_LABELS[value]}
              </option>
            ))}
          </select>
        </Field>

        <Field
          name="section"
          label="Section"
          error={invalid('section') ? state.error : undefined}
          hint="Groups fields under a heading on the form and the record. Blank uses “Additional details”."
        >
          <input
            id="section"
            name="section"
            type="text"
            defaultValue={field?.section ?? ''}
            maxLength={100}
            className={fieldClasses('section')}
          />
        </Field>

        <Field
          name="helpText"
          label="Help text"
          error={invalid('helpText') ? state.error : undefined}
          hint="Shown under the field, and nowhere else."
        >
          <input
            id="helpText"
            name="helpText"
            type="text"
            defaultValue={field?.helpText ?? ''}
            maxLength={255}
            className={fieldClasses('helpText')}
          />
        </Field>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          name="placeholder"
          label="Placeholder"
          error={invalid('placeholder') ? state.error : undefined}
          hint="The grey text in an empty box (or the empty picklist option)."
        >
          <input
            id="placeholder"
            name="placeholder"
            type="text"
            defaultValue={field?.placeholder ?? ''}
            maxLength={100}
            className={fieldClasses('placeholder')}
          />
        </Field>

        {!hasOptions ? (
          <Field
            name="maxLength"
            label="Maximum length"
            error={invalid('maxLength') ? state.error : undefined}
            hint="Characters allowed in one value. Blank uses the default for the type."
          >
            <input
              id="maxLength"
              name="maxLength"
              type="number"
              min={1}
              max={4000}
              defaultValue={field?.maxLength ?? ''}
              className={fieldClasses('maxLength')}
            />
          </Field>
        ) : null}

        {type === 'number' || type === 'decimal' ? (
          <>
            <Field
              name="minValue"
              label="Lowest value"
              error={invalid('minValue') ? state.error : undefined}
              hint="Optional. A value below this is rejected."
            >
              <input
                id="minValue"
                name="minValue"
                type="number"
                step="any"
                defaultValue={field?.minValue ?? ''}
                className={fieldClasses('minValue')}
              />
            </Field>
            <Field
              name="maxValue"
              label="Highest value"
              error={invalid('maxValue') ? state.error : undefined}
              hint="Optional. A value above this is rejected."
            >
              <input
                id="maxValue"
                name="maxValue"
                type="number"
                step="any"
                defaultValue={field?.maxValue ?? ''}
                className={fieldClasses('maxValue')}
              />
            </Field>
          </>
        ) : null}

        {canHaveDefault(type) ? (
          <Field
            name="defaultValue"
            label="Default value"
            error={invalid('defaultValue') ? state.error : undefined}
            hint={
              type === 'checkbox'
                ? 'Type yes/true to start new records ticked; blank means unticked.'
                : 'What a new record starts with. Blank leaves it empty.'
            }
          >
            <input
              id="defaultValue"
              name="defaultValue"
              type="text"
              defaultValue={field?.defaultValue ?? ''}
              maxLength={500}
              className={fieldClasses('defaultValue')}
            />
          </Field>
        ) : null}

        <Field
          name="sortOrder"
          label="Sort order"
          error={invalid('sortOrder') ? state.error : undefined}
          hint="Lower numbers come first. Blank adds it to the end of its entity's fields."
        >
          <input
            id="sortOrder"
            name="sortOrder"
            type="number"
            min={0}
            max={9999}
            defaultValue={field?.sortOrder || ''}
            className={fieldClasses('sortOrder')}
          />
        </Field>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <label className="flex items-start gap-2 text-sm text-zinc-700 dark:text-zinc-300">
          <input
            type="checkbox"
            name="isRequired"
            defaultChecked={field?.isRequired ?? false}
            className="mt-0.5 h-4 w-4 rounded border-zinc-300 dark:border-zinc-700"
          />
          <span>
            Required
            <span className={hintClasses}>A save is refused while it is empty (not for yes/no).</span>
          </span>
        </label>

        <label className="flex items-start gap-2 text-sm text-zinc-700 dark:text-zinc-300">
          <input
            type="checkbox"
            name="showInList"
            defaultChecked={field?.showInList ?? false}
            className="mt-0.5 h-4 w-4 rounded border-zinc-300 dark:border-zinc-700"
          />
          <span>
            Offer as a column
            <span className={hintClasses}>Adds it to the table&apos;s column picker and filters.</span>
          </span>
        </label>

        <label className="flex items-start gap-2 text-sm text-zinc-700 dark:text-zinc-300">
          <input
            type="checkbox"
            name="isActive"
            defaultChecked={field?.isActive ?? true}
            className="mt-0.5 h-4 w-4 rounded border-zinc-300 dark:border-zinc-700"
          />
          <span>
            Active
            <span className={hintClasses}>Switched-off fields keep their data but leave the screens.</span>
          </span>
        </label>
      </div>

      {hasOptions ? (
        <section className="rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Choices</h3>
            <button type="button" onClick={addOption} className={`${smallButtonClasses} inline-flex items-center gap-1`}>
              <Plus aria-hidden="true" size={14} />
              Add choice
            </button>
          </div>

          {options.length === 0 ? (
            <p className={`${hintClasses} mt-2`}>
              No choices yet. A picklist needs at least one before it can be saved.
            </p>
          ) : (
            <ul className="mt-3 space-y-2">
              {options.map((option, index) => (
                <li key={option.id ?? `new-${index}`} className="flex flex-wrap items-center gap-2">
                  <input
                    aria-label={`Choice ${index + 1}`}
                    value={option.name}
                    onChange={(event) => setOption(index, { name: event.target.value })}
                    maxLength={100}
                    placeholder="Choice name"
                    className={`${inputClasses} mt-0 min-w-40 flex-1`}
                  />
                  <input
                    type="color"
                    aria-label={`Colour for ${option.name || `choice ${index + 1}`}`}
                    value={/^#[0-9a-fA-F]{6}$/.test(option.colour) ? option.colour : '#a1a1aa'}
                    onChange={(event) => setOption(index, { colour: event.target.value })}
                    className="h-9 w-12 shrink-0 cursor-pointer rounded-lg border border-zinc-300 bg-white p-1 dark:border-zinc-700 dark:bg-zinc-900"
                  />
                  <label className="inline-flex items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-400">
                    <input
                      type="checkbox"
                      checked={option.isActive}
                      onChange={(event) => setOption(index, { isActive: event.target.checked })}
                      className="h-4 w-4 rounded border-zinc-300 dark:border-zinc-700"
                    />
                    Active
                  </label>
                  <button
                    type="button"
                    onClick={() => moveOption(index, -1)}
                    disabled={index === 0}
                    aria-label={`Move ${option.name || 'choice'} up`}
                    className={`${smallButtonClasses} disabled:opacity-40`}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    onClick={() => moveOption(index, 1)}
                    disabled={index === options.length - 1}
                    aria-label={`Move ${option.name || 'choice'} down`}
                    className={`${smallButtonClasses} disabled:opacity-40`}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    onClick={() => removeOption(index)}
                    aria-label={`Remove ${option.name || 'choice'}`}
                    className={`${smallButtonClasses} inline-flex items-center`}
                  >
                    <X aria-hidden="true" size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}

          {invalid('options') ? (
            <p className="mt-2 text-xs text-red-600 dark:text-red-400">{state.error}</p>
          ) : null}
          <p className={hintClasses}>
            Renaming a choice keeps every record that holds it. Removing one from this list retires it — records keep
            the name, but the picker stops offering it.
          </p>
        </section>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={pending}
          className="crm-primary-button rounded-lg px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60"
        >
          {pending ? 'Saving…' : mode === 'create' ? 'Add field' : 'Save changes'}
        </button>
        <button type="button" onClick={onCancel} className={smallButtonClasses}>
          Cancel
        </button>
      </div>
    </form>
  );
}
