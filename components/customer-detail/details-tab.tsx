import type { ReactNode } from 'react';

import { IndustryBadge, Pill, StatusBadge } from '@/components/badges';
import { CustomFieldValues } from '@/components/custom-fields/custom-field-values';
import { EditableCell } from '@/components/customer-table/editable-cell';
import { EmptyRow, SectionCard } from '@/components/customer-detail/section';
import {
  CELL_EDIT_LABELS,
  CELL_EDIT_VALUES,
  columnDef,
  type CustomerColumnEdit,
  type CustomerColumnKey,
} from '@/lib/customer-query';
import type { AddressRow, CustomerDetail, LookupOption } from '@/lib/data/types';
import type { CustomFieldDefinition, CustomFieldValues as CustomFieldValueMap } from '@/lib/custom-fields';

type OptionLists = { statuses: LookupOption[]; industries: LookupOption[]; owners: LookupOption[] };

function optionsFor(edit: CustomerColumnEdit, lists: OptionLists): LookupOption[] {
  if (edit.options === 'statuses') return lists.statuses;
  if (edit.options === 'industries') return lists.industries;
  if (edit.options === 'owners') return lists.owners;
  return [];
}

/** How a field reads when it is not being edited. */
function display(column: CustomerColumnKey, customer: CustomerDetail): ReactNode {
  switch (column) {
    case 'status':
      return <StatusBadge name={customer.status_name} colour={customer.status_colour} />;
    case 'industry':
      return <IndustryBadge name={customer.industry_name} />;
    case 'assigned_to':
      if (customer.assigned_to_name) return customer.assigned_to_name;
      if (customer.assigned_group_name) {
        return (
          <span className="inline-flex items-center gap-1.5">
            <span>{customer.assigned_group_name}</span>
            <span className="rounded-full bg-[#f3ece2] px-1.5 text-[10px] tracking-wide text-[#8d622c] uppercase">
              group
            </span>
          </span>
        );
      }
      return <span className="text-xs text-[#7d6c58]">—</span>;
    default: {
      const value = CELL_EDIT_VALUES[column](customer);
      return value === '' ? <span className="text-xs text-[#7d6c58]">—</span> : value;
    }
  }
}

/** One labelled, inline-editable field (the same pencil + editor as the table). */
function EditableField({
  customer,
  column,
  lists,
}: {
  customer: CustomerDetail;
  column: CustomerColumnKey;
  lists: OptionLists;
}) {
  const definition = columnDef(column);
  const edit = definition.edit;
  if (!edit) return null;

  return (
    <div className="flex flex-col gap-1 border-b border-[#f2e8db] py-2 last:border-b-0">
      <dt className="text-[11px] font-semibold tracking-[0.1em] text-[#7d6c58] uppercase">
        {definition.label}
      </dt>
      <dd className="text-sm text-[#3d342c]">
        <EditableCell
          customerId={customer.id}
          column={column}
          label={definition.label}
          edit={edit}
          emptyLabel={definition.emptyLabel}
          value={CELL_EDIT_VALUES[column](customer)}
          valueLabel={CELL_EDIT_LABELS[column](customer)}
          display={display(column, customer)}
          options={optionsFor(edit, lists)}
        />
      </dd>
    </div>
  );
}

const FIELD_GROUPS: { title: string; columns: CustomerColumnKey[] }[] = [
  { title: 'Customer', columns: ['name', 'status', 'industry', 'assigned_to', 'email', 'phone'] },
  {
    title: 'Primary address',
    columns: ['address', 'address_line2', 'town', 'city', 'county', 'postcode', 'country'],
  },
];

/** An address as one readable line. */
function addressLine(address: AddressRow): string {
  return (
    [
      address.address,
      address.address_line2,
      address.town,
      address.city,
      address.county,
      address.postcode,
      address.country,
    ]
      .filter(Boolean)
      .join(', ') || '—'
  );
}

/**
 * The Details tab: every customer field is editable in place (same pencil, same
 * Server Action and audit trail as the table), with the customer's addresses listed
 * underneath.
 */
export function DetailsTab({
  customer,
  addresses,
  statuses,
  industries,
  owners,
  customFields = [],
  customValues = {},
}: {
  customer: CustomerDetail;
  addresses: AddressRow[];
  statuses: LookupOption[];
  industries: LookupOption[];
  owners: LookupOption[];
  /** The administrator-defined fields, and this customer's values for them. */
  customFields?: CustomFieldDefinition[];
  customValues?: CustomFieldValueMap;
}) {
  const lists: OptionLists = { statuses, industries, owners };

  return (
    <div className="space-y-4">
      {FIELD_GROUPS.map((group) => (
        <SectionCard key={group.title} title={group.title}>
          <dl className="grid gap-x-6 px-5 py-2 sm:grid-cols-2">
            {group.columns.map((column) => (
              <EditableField key={column} customer={customer} column={column} lists={lists} />
            ))}
          </dl>
          {group.title === 'Primary address' && !customer.address_id ? (
            <p className="px-5 pb-4 text-xs text-[#7d6c58]">
              This customer has no address yet — fill in Address line to create one.
            </p>
          ) : null}
        </SectionCard>
      ))}

      {customFields.length > 0 ? (
        <SectionCard title="Additional details">
          <div className="px-5 py-4">
            <CustomFieldValues fields={customFields} values={customValues} />
          </div>
        </SectionCard>
      ) : null}

      <SectionCard title="Addresses" count={addresses.length}>
        {addresses.length === 0 ? (
          <EmptyRow>No addresses recorded.</EmptyRow>
        ) : (
          <ul className="divide-y divide-[#f2e8db]">
            {addresses.map((address) => (
              <li key={address.id} className="crm-record-row px-5 py-4 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <Pill tone={address.address_type === 'BILLING' ? 'neutral' : 'warning'}>
                    {address.address_type}
                  </Pill>
                  {address.is_default ? (
                    <span className="text-xs text-[#7d6c58]">Default</span>
                  ) : null}
                  {address.source === 'VTIGER' ? (
                    <span className="text-xs text-[#7d6c58]">Imported</span>
                  ) : null}
                </div>
                <p className="mt-2 text-[#3d342c]">{addressLine(address)}</p>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
    </div>
  );
}

