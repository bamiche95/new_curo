'use client';

import { useState } from 'react';

import {
  REPORT_OPERATORS,
  isLookupOperator,
  operatorsForType,
  type ReportField,
  type ReportFieldGroup,
  type ReportOption,
  type ReportOperator,
} from '@/lib/report-fields';
import type { ReportFilter } from '@/lib/report-query';

const controlClasses =
  'crm-input-control w-full rounded-md border px-2 py-1 text-sm outline-none transition';
const smallButtonClasses =
  'crm-secondary-button rounded-md border px-2 py-1 text-xs font-medium transition';

/** The `type` attribute a field's value input should carry. */
function inputType(field: ReportField): string {
  if (field.type === 'number' || field.type === 'money') return 'number';
  if (field.type === 'date') return 'date';
  if (field.type === 'datetime') return 'datetime-local';
  return 'text';
}

/** One value input; a `between` shows two of these. */
function ValueInput({
  field,
  value,
  label,
  onCommit,
}: {
  field: ReportField;
  value: string;
  label: string;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);

  return (
    <input
      type={inputType(field)}
      defaultValue={value}
      step={field.type === 'number' || field.type === 'money' ? 'any' : undefined}
      placeholder="Value…"
      aria-label={label}
      className={controlClasses}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          onCommit(draft);
        }
      }}
      onBlur={() => onCommit(draft)}
    />
  );
}

/**
 * The values of a picklist operator: the lookup's own choices, as checkboxes.
 *
 * A report filter is not a form — the choice applies on the spot, exactly like the
 * table's own filter cells, so the report behind the panel updates with it.
 */
function LookupValues({
  options,
  values,
  onChange,
}: {
  options: ReportOption[];
  values: string[];
  onChange: (values: string[]) => void;
}) {
  return (
    <div className="max-h-44 space-y-0.5 overflow-y-auto rounded-md border border-zinc-200 p-1 dark:border-zinc-800">
      {options.map((option) => (
        <label
          key={option.id}
          className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800"
        >
          <input
            type="checkbox"
            checked={values.includes(option.id)}
            onChange={(event) =>
              onChange(
                event.target.checked
                  ? [...values, option.id]
                  : values.filter((value) => value !== option.id)
              )
            }
          />
          <span className="truncate">{option.name}</span>
          {option.kind ? (
            <span className="text-xs text-zinc-400 dark:text-zinc-500">{option.kind}</span>
          ) : null}
        </label>
      ))}

      {options.length === 0 ? (
        <p className="px-1 py-1 text-xs text-zinc-500 dark:text-zinc-400">No choices available.</p>
      ) : null}
    </div>
  );
}

/**
 * One line of the report's filter: what it is, how it is compared, and with what.
 *
 * There is no Apply button: a value commits when it is finished with (Enter, or
 * leaving the field) and a picklist commits on the click, because a report is a
 * question asked of the data rather than a form to submit.
 *
 * Changing the field or the operator replaces the whole filter and clears its values:
 * `contains` and `between` do not ask the same question, and a value left over from
 * the previous operator would be a lie.
 *
 * A new field also re-checks the operator against that field's type. Not every operator
 * suits every field — a lookup is asked `is any of`, never `contains` — and a filter
 * whose operator the field cannot use is dropped by `restrictReportState` the moment it
 * reaches the URL, which would look like the filter had simply vanished. So the operator
 * is kept when it still fits (a text column to another text column keeps `contains`) and
 * replaced by the field's first operator when it does not.
 *
 * The fields arrive grouped by the source they belong to, because a report can filter by
 * any of them and the picker has to say which is which.
 */
export function ReportFilterRow({
  filter,
  groups,
  lookups,
  onChange,
  onRemove,
}: {
  filter: ReportFilter;
  groups: ReportFieldGroup[];
  lookups: Record<string, ReportOption[]>;
  onChange: (filter: ReportFilter) => void;
  onRemove: () => void;
}) {
  const fields = groups.flatMap((group) => group.fields);
  const field = fields.find((entry) => entry.key === filter.key) ?? fields[0];
  const operators = operatorsForType(field.type);
  const spec = REPORT_OPERATORS[filter.op];
  const list = isLookupOperator(filter.op);
  const options = field.lookup ? (lookups[field.lookup] ?? []) : [];

  const commit = (values: string[]) => {
    const trimmed = values.map((value) => value.trim());
    if (spec.values === 'days' && !trimmed[0]) return;
    if (spec.values === 1 && !trimmed[0]) return;
    if (spec.values === 2 && (!trimmed[0] || !trimmed[1])) return;
    onChange({ ...filter, values: trimmed });
  };

  return (
    <div className="space-y-1 rounded-lg border border-zinc-200 p-2 dark:border-zinc-800">
      <div className="flex items-start gap-2">
        <select
          value={field.key}
          aria-label="Filter field"
          className={controlClasses}
          onChange={(event) => {
            const next = fields.find((entry) => entry.key === event.target.value);
            if (!next) return;
            const allowed = operatorsForType(next.type);
            onChange({
              ...filter,
              key: next.key,
              op: allowed.includes(filter.op) ? filter.op : allowed[0],
              values: [],
            });
          }}
        >
          {groups.map((group) => (
            <optgroup key={group.key} label={group.label}>
              {group.fields.map((entry) => (
                <option key={entry.key} value={entry.key}>
                  {entry.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>

        <select
          value={filter.op}
          aria-label="Filter operator"
          className={controlClasses}
          onChange={(event) =>
            onChange({ ...filter, op: event.target.value as ReportOperator, values: [] })
          }
        >
          {operators.map((operator) => (
            <option key={operator} value={operator}>
              {REPORT_OPERATORS[operator].label}
            </option>
          ))}
        </select>

        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove the ${field.label} filter`}
          className={`${smallButtonClasses} shrink-0 text-red-600 dark:text-red-400`}
        >
          ✕
        </button>
      </div>

      {list ? (
        <LookupValues
          options={options}
          values={filter.values}
          onChange={(values) => onChange({ ...filter, values })}
        />
      ) : null}

      {spec.values === 1 ? (
        <ValueInput
          key={`v1-${filter.values[0] ?? ''}`}
          field={field}
          value={filter.values[0] ?? ''}
          label={`${field.label} value`}
          onCommit={(value) => commit([value, filter.values[1] ?? ''])}
        />
      ) : null}

      {spec.values === 2 ? (
        <div className="flex items-center gap-2">
          <ValueInput
            key={`v1-${filter.values[0] ?? ''}`}
            field={field}
            value={filter.values[0] ?? ''}
            label={`${field.label} from`}
            onCommit={(value) => commit([value, filter.values[1] ?? ''])}
          />
          <span className="text-xs text-zinc-400">and</span>
          <ValueInput
            key={`v2-${filter.values[1] ?? ''}`}
            field={field}
            value={filter.values[1] ?? ''}
            label={`${field.label} to`}
            onCommit={(value) => commit([filter.values[0] ?? '', value])}
          />
        </div>
      ) : null}

      {spec.values === 'days' ? (
        <div className="flex items-center gap-2">
          <ValueInput
            key={`days-${filter.values[0] ?? ''}`}
            field={{ ...field, type: 'number' }}
            value={filter.values[0] ?? '30'}
            label={`${field.label} days`}
            onCommit={(value) => commit([value])}
          />
          <span className="shrink-0 text-xs text-zinc-500 dark:text-zinc-400">
            {filter.op === 'next_days' ? 'days ahead' : 'days ago'}
          </span>
        </div>
      ) : null}
    </div>
  );
}

