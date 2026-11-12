import {
  customFieldHasOptions,
  customFieldSelectedIds,
  describeCustomFieldValue,
  groupCustomFields,
  type CustomFieldDefinition,
  type CustomFieldStoredValue,
} from '@/lib/custom-fields';

/** The pale version of an option's colour, so a row of pills stays readable. */
function pillStyle(colour: string | null): { backgroundColor: string } | undefined {
  if (!colour) return undefined;
  return { backgroundColor: `${colour}22` };
}

/** One value, with a coloured pill per choice where a picklist has colours. */
function CustomFieldValue({
  field,
  value,
}: {
  field: CustomFieldDefinition;
  value: CustomFieldStoredValue | undefined;
}) {
  const described = describeCustomFieldValue(field, value);

  if (described === '') {
    return <span className="text-xs text-zinc-400 dark:text-zinc-600">—</span>;
  }

  if (!customFieldHasOptions(field.type)) return <>{described}</>;

  const chosen = customFieldSelectedIds(field, value)
    .map((id) => field.options.find((option) => option.id === id))
    .filter((option): option is NonNullable<typeof option> => Boolean(option));

  return (
    <span className="flex flex-wrap gap-1.5">
      {chosen.map((option) => (
        <span
          key={option.id}
          style={pillStyle(option.colour)}
          className="inline-flex items-center rounded-full border border-zinc-200 px-2 py-0.5 text-xs font-medium text-zinc-700 dark:border-zinc-700 dark:text-zinc-200"
        >
          {option.name}
        </span>
      ))}
    </span>
  );
}

/**
 * The custom fields of one record, as a definition list.
 *
 * Rendered inside the existing record cards (customer Details, contact overview, quote
 * overview). An empty field shows an em dash rather than disappearing, so the card is a
 * stable answer to "what does this record hold?" — and nothing is rendered at all when
 * the entity has no active fields.
 */
export function CustomFieldValues({
  fields,
  values,
}: {
  fields: CustomFieldDefinition[];
  /** Keyed by field key. */
  values: Record<string, CustomFieldStoredValue>;
}) {
  if (fields.length === 0) return null;

  return (
    <div className="space-y-5">
      {groupCustomFields(fields).map((group) => (
        <div key={group.section ?? '__none'}>
          {group.section ? (
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              {group.section}
            </h3>
          ) : null}
          <dl className="grid gap-4 sm:grid-cols-2">
            {group.fields.map((field) => (
              <div key={field.id}>
                <dt className="text-xs font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                  {field.label}
                </dt>
                <dd className="mt-1 text-sm text-zinc-900 dark:text-zinc-50">
                  <CustomFieldValue field={field} value={values[field.key]} />
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  );
}
