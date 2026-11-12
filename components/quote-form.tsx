'use client';

import Link from 'next/link';
import { useActionState, useState } from 'react';

import { CustomerPicker } from '@/components/customer-picker';
import { CustomFieldInputs } from '@/components/custom-fields/custom-field-inputs';
import { QuoteLinesEditor } from '@/components/quote-lines-editor';
import { QUOTE_STATUSES } from '@/lib/quote-query';
import type { CustomFieldDefinition } from '@/lib/custom-fields';
import {
  FALLBACK_QUOTE_LAYOUT,
  quoteGreeting,
  type QuoteLayout,
  type QuoteLineValues,
} from '@/lib/quote-layout';
import {
  createQuoteAction,
  quoteCustomerContextAction,
  updateQuoteAction,
  type QuoteFormState,
} from '@/lib/quote-actions';
import type { ContactOption, QuoteContactOption, QuoteCustomerContext, QuoteTypeOption } from '@/lib/data/types';
import { withFrom } from '@/lib/return-to';

const initialState: QuoteFormState = {};

const labelClasses = 'block text-sm font-medium text-zinc-700 dark:text-zinc-300';
const inputClasses =
  'crm-input-control mt-1 w-full rounded-lg border px-3 py-2 text-sm outline-none transition';
const errorInputClasses = 'border-red-400 dark:border-red-700';
const cardClasses = 'crm-form-section border-l-2 p-5';
const hintClasses = 'mt-1 text-xs text-zinc-500 dark:text-zinc-400';

/**
 * The text areas the create form can override, and where their template default
 * comes from. Everything here is *editable*: the document prints what the quote row
 * says, so a quote can differ from the template without changing it.
 */
type QuoteTextField = 'documentHeading' | 'greeting' | 'siteAddress' | 'mainBody' | 'notes' | 'termsConditions';

/**
 * What the form opens with on the edit screen: the quote's stored header fields and the
 * lines it already prints.
 *
 * A text block stored as NULL is left out of `text`, so the field falls back to its
 * template — which is exactly what the document prints for it. The site address is the one
 * block whose blank value means "print nothing", so it is always carried.
 */
export type QuoteFormValues = {
  /** The stored type id; empty when the quote was raised without a type. */
  quoteTypeId: string;
  contactId: string;
  quoteName: string;
  /** The amount as typed; empty means "the sum of the money cells". */
  amount: string;
  /** `yyyy-mm-dd`. */
  quoteDate: string;
  /** `yyyy-mm-dd`, or empty when the quote never expires. */
  validUntil: string;
  status: string;
  text: Partial<Record<QuoteTextField, string>>;
  lines: QuoteLineValues[];
};

/** The default a text area starts from, given the chosen customer and type. */
function templateDefaults(
  layout: QuoteLayout,
  context: QuoteCustomerContext | null,
  contact: QuoteContactOption | null
): Record<QuoteTextField, string> {
  return {
    documentHeading: layout.heading,
    greeting: quoteGreeting(contact?.first_name ?? null),
    siteAddress: context?.siteAddress ?? '',
    mainBody: layout.body,
    notes: layout.note,
    termsConditions: layout.terms,
  };
}

/** The name the quote opens with: the account and the type, e.g. `Morgan Motors — Metal Quote`. */
function defaultQuoteName(customer: ContactOption | null, type: QuoteTypeOption | null): string {
  const parts = [customer?.name, type?.name].filter((part): part is string => Boolean(part));
  return parts.join(' — ');
}

/**
 * The quote builder: pick a customer, a contact and a type, fill the table the type
 * defines, adjust the wording, and save.
 *
 * Two things make the type matter. It decides the line-item columns (waste quotes
 * print `Bin size · Cost · Transport`, hazardous quotes `Price PMT · Transport`,
 * metal quotes `Bin size · Transport · Revenue PMT`), and it decides the text the
 * document starts from. Every text block is a normal textarea with a "Reset to
 * template" link, and the value the form submits is snapshotted onto the quote, so
 * editing a template later never rewrites a quote that has already been sent.
 *
 * `mode` is what makes it the edit screen as well: the same fields, opened on the values
 * the quote already stores and submitted to `updateQuoteAction`, which saves it and lands
 * back on the record. The quote's number is not part of the form — a saved quote keeps the
 * number the customer is holding.
 */
export function QuoteForm({
  customer,
  context,
  types,
  owner,
  nextQuoteNo,
  today,
  validFor,
  mode = 'create',
  quoteId,
  quoteNo,
  values,
  customFields = [],
  customValues,
  from = '',
}: {
  /** The customer from `?customer=<id>`, or null when the form opens empty. */
  customer: ContactOption | null;
  /** That customer's contacts and site address, for the picker's opening state. */
  context: QuoteCustomerContext | null;
  types: QuoteTypeOption[];
  /** Who is raising the quote; the document prints this as `From` / `Email`. */
  owner: { name: string; email: string };
  /** The number the next quote will carry, for the create screen's hint. */
  nextQuoteNo?: string | null;
  /** Today's date, `yyyy-mm-dd`; the date inputs' default when nothing is stored. */
  today?: string;
  /** `today + 30 days`, the validity the PDFs use. */
  validFor?: string;
  /** `edit` swaps the action, the buttons and what every field opens with. */
  mode?: 'create' | 'edit';
  /** The quote being edited — also the hidden `id` the action reads. */
  quoteId?: string;
  /** The quote's own number, shown instead of the "will be numbered" hint when editing. */
  quoteNo?: string | null;
  /** The stored values; only the edit screen passes them. */
  values?: QuoteFormValues;
  /** The administrator-defined quote fields. */
  customFields?: CustomFieldDefinition[];
  /** Their opening values, keyed by field key (edit), or undefined to use the defaults. */
  customValues?: Record<string, string | string[]>;
  /**
   * The quotes table this quote was opened from. It opens on the quote and is posted
   * back, so Cancel and the save redirect both keep the way back (see `lib/return-to.ts`).
   */
  from?: string;
}) {
  const [state, formAction, pending] = useActionState<QuoteFormState, FormData>(
    mode === 'edit' ? updateQuoteAction : createQuoteAction,
    initialState
  );

  const [selectedCustomer, setSelectedCustomer] = useState<ContactOption | null>(customer);
  const [customerContext, setCustomerContext] = useState<QuoteCustomerContext | null>(context);
  const [contactId, setContactId] = useState(values?.contactId ?? context?.defaultContactId ?? '');
  const [typeId, setTypeId] = useState(values?.quoteTypeId ?? types[0]?.id ?? '');
  /**
   * What a field shows where it has been edited. On the edit screen it opens on the stored
   * values — bar the text blocks the quote stores as NULL, which keep their template — so
   * the form shows what the document prints before anything is touched.
   */
  const [overrides, setOverrides] = useState<
    Partial<Record<QuoteTextField | 'quoteName' | 'amount', string>>
  >(() => {
    if (!values) return {};

    const seed: Partial<Record<QuoteTextField | 'quoteName' | 'amount', string>> = {
      quoteName: values.quoteName,
      amount: values.amount,
    };
    for (const [key, value] of Object.entries(values.text)) {
      if (value != null) seed[key as QuoteTextField] = value;
    }
    seed.siteAddress = values.text.siteAddress ?? '';
    return seed;
  });
  const [loadingContext, setLoadingContext] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [total, setTotal] = useState<number | null>(null);

  const type = types.find((entry) => entry.id === typeId) ?? null;
  const layout: QuoteLayout = type?.layout ?? FALLBACK_QUOTE_LAYOUT;
  const contacts = customerContext?.contacts ?? [];
  const contact = contacts.find((entry) => entry.id === contactId) ?? null;
  const defaults = templateDefaults(layout, customerContext, contact);
  const invalid = (field: string) => (state.field === field ? errorInputClasses : '');

  /** What a field shows: what was typed, else the template's default. */
  const text = (field: QuoteTextField): string => overrides[field] ?? defaults[field];
  const setText = (field: QuoteTextField, value: string) =>
    setOverrides((current) => ({ ...current, [field]: value }));
  /** Back to the template: the override is dropped and the default shows through. */
  const resetText = (field: QuoteTextField) =>
    setOverrides((current) => {
      const next = { ...current };
      delete next[field];
      return next;
    });

  /**
   * Picking a customer replaces everything the previous one brought: its contacts,
   * the site address, and the greeting (unless the greeting was written by hand).
   */
  const onCustomerChange = (option: ContactOption | null) => {
    setSelectedCustomer(option);
    setCustomerContext(null);
    setContactId('');
    setPickerError(null);
    setOverrides((current) => {
      const next = { ...current };
      delete next.siteAddress;
      delete next.greeting;
      return next;
    });

    if (!option) return;

    setLoadingContext(true);
    void quoteCustomerContextAction(option.id)
      .then((next) => {
        if (!next) {
          setPickerError('That customer no longer exists — pick another one.');
          return;
        }
        setCustomerContext(next);
        setContactId(next.defaultContactId ?? '');
      })
      .finally(() => setLoadingContext(false));
  };

  /** The contact select only ever holds contacts of the chosen customer. */
  const onContactChange = (id: string) => {
    setContactId(id);
    // The greeting follows the contact until it is edited by hand.
    setOverrides((current) => {
      const next = { ...current };
      delete next.greeting;
      return next;
    });
  };

  return (
    <form action={formAction} className="space-y-4">
      {quoteId ? <input type="hidden" name="id" value={quoteId} /> : null}
      {from ? <input type="hidden" name="from" value={from} /> : null}

      {state.error ? (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300"
        >
          {state.error}
        </p>
      ) : null}

      {/* ---------------------------------------------------------------- who */}
      <section className={cardClasses}>
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Who the quote is for</h2>

        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <div>
            <label className={labelClasses} htmlFor="customerId">
              Customer
            </label>
            <CustomerPicker initial={customer} invalid={state.field === 'customerId'} onChange={onCustomerChange} />
            {pickerError ? (
              <p className="mt-1 text-xs text-red-600 dark:text-red-400">{pickerError}</p>
            ) : null}
            {selectedCustomer ? (
              <p className={hintClasses}>
                Account #{selectedCustomer.account_no}
                {mode === 'edit' && quoteNo ? ` · quote ${quoteNo}` : ''}
                {nextQuoteNo && !pickerError ? ` · the quote will be numbered ${nextQuoteNo}` : ''}
              </p>
            ) : (
              <p className={hintClasses}>Start typing a name or an account number.</p>
            )}
          </div>

          <div>
            <label className={labelClasses} htmlFor="contactId">
              Contact
            </label>
            <select
              id="contactId"
              name="contactId"
              value={contactId}
              onChange={(event) => onContactChange(event.target.value)}
              disabled={contacts.length === 0}
              className={`${inputClasses} disabled:opacity-60`}
            >
              <option value="">
                {loadingContext ? 'Loading contacts…' : 'No contact (address the account)'}
              </option>
              {contacts.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                  {entry.email ? ` · ${entry.email}` : ''}
                </option>
              ))}
            </select>
            <p className={hintClasses}>
              Printed as <span className="font-medium">Attention</span> and used for the opening line.
            </p>
          </div>

          <div className="md:col-span-2">
            <label className={labelClasses} htmlFor="siteAddress">
              Site address
            </label>
            <input
              id="siteAddress"
              name="siteAddress"
              value={text('siteAddress')}
              onChange={(event) => setText('siteAddress', event.target.value)}
              placeholder="The address printed as Site address"
              className={inputClasses}
            />
            <p className={hintClasses}>
              Prefilled from the customer&apos;s own address, and printed on its own line. Blank prints
              nothing at all.
            </p>
          </div>
        </div>
      </section>
      {/* ------------------------------------------------------------- the quote */}
      <section className={cardClasses}>
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">The quote</h2>

        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <div>
            <label className={labelClasses} htmlFor="quoteTypeId">
              Quote type
            </label>
            <select
              id="quoteTypeId"
              name="quoteTypeId"
              value={typeId}
              onChange={(event) => setTypeId(event.target.value)}
              className={inputClasses}
            >
              <option value="">No type (generic quotation)</option>
              {types.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </select>
            <p className={hintClasses}>
              The type chooses the table&apos;s columns:{' '}
              {layout.columns
                .filter((column) => column.kind === 'TEXT' || column.kind === 'MONEY')
                .map((column) => column.label)
                .join(' · ') || 'none'}
              .
            </p>
          </div>

          <div>
            <label className={labelClasses} htmlFor="quoteName">
              Quote name
            </label>
            <input
              id="quoteName"
              name="quoteName"
              value={overrides.quoteName ?? defaultQuoteName(selectedCustomer, type)}
              onChange={(event) =>
                setOverrides((current) => ({ ...current, quoteName: event.target.value }))
              }
              placeholder="What this quote is called in the list"
              className={`${inputClasses} ${invalid('quoteName')}`}
            />
            <p className={hintClasses}>Internal: the document prints the heading below, not this.</p>
          </div>

          <div className="md:col-span-2">
            <label className={labelClasses} htmlFor="documentHeading">
              Document heading
            </label>
            <input
              id="documentHeading"
              name="documentHeading"
              value={text('documentHeading')}
              onChange={(event) => setText('documentHeading', event.target.value)}
              className={inputClasses}
            />
            <p className={hintClasses}>
              Printed in bold above the table — `General Waste Quotation`, `Scrap Metals Quotation`…
              <button type="button" className="ml-2 underline" onClick={() => resetText('documentHeading')}>
                Reset to template
              </button>
            </p>
          </div>

          <div>
            <label className={labelClasses} htmlFor="quoteDate">
              Quote date
            </label>
            <input
              id="quoteDate"
              name="quoteDate"
              type="date"
              defaultValue={values?.quoteDate ?? today ?? ''}
              className={`${inputClasses} ${invalid('quoteDate')}`}
            />
          </div>

          <div>
            <label className={labelClasses} htmlFor="validUntil">
              Valid until
            </label>
            <input
              id="validUntil"
              name="validUntil"
              type="date"
              defaultValue={values?.validUntil ?? validFor ?? ''}
              className={`${inputClasses} ${invalid('validUntil')}`}
            />
          </div>

          <div>
            <label className={labelClasses} htmlFor="status">
              Status
            </label>
            <select id="status" name="status" defaultValue={values?.status ?? 'DRAFT'} className={inputClasses}>
              {QUOTE_STATUSES.map((status) => (
                <option key={status.key} value={status.key}>
                  {status.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className={labelClasses} htmlFor="amount">
              Amount
            </label>
            <div className="flex items-center gap-2">
              <input
                id="amount"
                name="amount"
                value={overrides.amount ?? ''}
                onChange={(event) =>
                  setOverrides((current) => ({ ...current, amount: event.target.value }))
                }
                placeholder={total === null ? 'Optional' : total.toFixed(2)}
                className={`${inputClasses} ${invalid('amount')}`}
              />
              {total === null ? null : (
                <button
                  type="button"
                  className="crm-secondary-button mt-1 shrink-0 rounded-lg border px-2 py-2 text-xs font-medium transition"
                  onClick={() =>
                    setOverrides((current) => ({ ...current, amount: total.toFixed(2) }))
                  }
                >
                  Use {total.toFixed(2)}
                </button>
              )}
            </div>
            <p className={hintClasses}>
              Left blank, the quote stores the sum of the money cells. It is a summary figure for the
              quotes list — the document prints the cells themselves.
            </p>
          </div>

          <div className="md:col-span-2">
            <p className={hintClasses}>
              Raised by <span className="font-medium">{owner.name}</span> ({owner.email}), printed as{' '}
              <span className="font-medium">From</span> / <span className="font-medium">Email</span>.
            </p>
          </div>
        </div>
      </section>
      {/* -------------------------------------------------------------- the lines */}
      <section className={cardClasses}>
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Lines</h2>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          Each row is one printed line: the item, a free description, and the cells the type defines.
          Picking a catalogue item fills any price column it has a figure for; typing a name that is not
          in the catalogue keeps the line as free text.
        </p>

        <div className="mt-4">
          <QuoteLinesEditor
            layout={layout}
            error={state.field === 'lines' ? state.error : undefined}
            onTotalChange={setTotal}
            initialLines={values?.lines}
          />
        </div>
      </section>

      {/* ------------------------------------------------------------ the wording */}
      <section className={cardClasses}>
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">The wording</h2>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          These are the template&apos;s own words, ready to adjust. Whatever is here when you save is
          stored on the quote, so changing a template later never rewrites a document that has gone out.
        </p>

        <div className="mt-4 space-y-4">
          <WordingBlock
            name="greeting"
            label="Opening line"
            rows={1}
            hint="Printed under the header, e.g. `Hello Joe,` or `Dear Sirs,`."
            value={text('greeting')}
            onChange={(value) => setText('greeting', value)}
            onReset={() => resetText('greeting')}
          />

          <WordingBlock
            name="mainBody"
            label="Introduction"
            rows={2}
            hint="The paragraph between the header and the heading."
            value={text('mainBody')}
            onChange={(value) => setText('mainBody', value)}
            onReset={() => resetText('mainBody')}
          />

          <WordingBlock
            name="notes"
            label="Note under the table"
            rows={2}
            hint="The de-murrage line on every legacy quote — `De-murrage not included, charged at £85 per hour after 45 minutes on site.`"
            value={text('notes')}
            onChange={(value) => setText('notes', value)}
            onReset={() => resetText('notes')}
          />

          <WordingBlock
            name="termsConditions"
            label="Terms & Conditions"
            rows={10}
            hint="Printed under the table. A blank line starts a new paragraph."
            value={text('termsConditions')}
            onChange={(value) => setText('termsConditions', value)}
            onReset={() => resetText('termsConditions')}
          />
        </div>
      </section>

      <CustomFieldInputs fields={customFields} values={customValues} invalidField={state.field} />

      <div className="flex flex-wrap items-center justify-end gap-3">
        <Link
          href={withFrom(quoteId ? `/quotes/${quoteId}` : '/quotes', from)}
          className="crm-secondary-button rounded-lg border px-4 py-2 text-sm font-medium transition"
        >
          Cancel
        </Link>
        <button
          type="submit"
          disabled={pending}
          className="crm-primary-button rounded-lg px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60"
        >
          {pending ? 'Saving…' : mode === 'create' ? 'Save & preview' : 'Save changes'}
        </button>
      </div>
    </form>
  );
}

/** One editable text block: its textarea, and the link back to the template wording. */
function WordingBlock({
  name,
  label,
  hint,
  rows,
  value,
  onChange,
  onReset,
}: {
  name: string;
  label: string;
  hint: string;
  rows: number;
  value: string;
  onChange: (value: string) => void;
  onReset: () => void;
}) {
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className={labelClasses} htmlFor={name}>
          {label}
        </label>
        <button
          type="button"
          onClick={onReset}
          className="text-xs text-zinc-500 underline transition hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-100"
        >
          Reset to template
        </button>
      </div>
      <textarea
        id={name}
        name={name}
        rows={rows}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={`${inputClasses} resize-y`}
      />
      <p className={hintClasses}>{hint}</p>
    </div>
  );
}
