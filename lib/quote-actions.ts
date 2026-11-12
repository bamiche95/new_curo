'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  cancelQuoteDeletionRequests,
  createQuote,
  deleteQuotes,
  getQuoteCustomerContext,
  requestQuoteDeletion,
  searchCatalogue,
  updateQuote,
  type QuoteInput,
} from '@/lib/data/quotes';
import type { CatalogueItemOption, QuoteCustomerContext } from '@/lib/data/types';
import { getActiveCustomFields } from '@/lib/data/custom-fields';
import { readCustomFieldFormValues } from '@/lib/custom-fields';
import { fromParam, withFrom } from '@/lib/return-to';

/**
 * The create form's result, consumed by `useActionState`. Every field is held in
 * client state while it is being filled in, so a rejected submit does not need the
 * values echoed back — React keeps the form mounted.
 */
export type QuoteFormState = {
  error?: string;
  /** Which field the error belongs to, so the form can highlight it. */
  field?: string;
};

async function readQuoteForm(formData: FormData): Promise<QuoteInput> {
  const value = (field: string) => String(formData.get(field) ?? '');

  return {
    customerId: value('customerId'),
    contactId: value('contactId'),
    quoteTypeId: value('quoteTypeId'),
    quoteName: value('quoteName'),
    documentHeading: value('documentHeading'),
    greeting: value('greeting'),
    siteAddress: value('siteAddress'),
    mainBody: value('mainBody'),
    notes: value('notes'),
    termsConditions: value('termsConditions'),
    quoteDate: value('quoteDate'),
    validUntil: value('validUntil'),
    status: value('status'),
    amount: value('amount'),
    // Untrusted JSON: the data layer parses and normalises it against the layout.
    lines: value('lines'),
    customValues: readCustomFieldFormValues(await getActiveCustomFields('quote'), formData),
  };
}


/**
 * Creates a quote and opens its printable document.
 *
 * The data layer does every check that matters (the customer exists and is not
 * archived, the contact is on that customer, the type is active, at least one line)
 * and allocates the RM#### number; this action only reads the form, echoes it back
 * when something is rejected, and lands on the document.
 */
export async function createQuoteAction(
  _previous: QuoteFormState,
  formData: FormData
): Promise<QuoteFormState> {
  const input = await readQuoteForm(formData);
  const result = await createQuote(input);

  if (!result.ok) return { error: result.error, field: result.field };

  revalidatePath('/quotes');
  revalidatePath('/customers');
  revalidatePath(`/customers/${input.customerId}`);

  // `redirect` throws a control-flow exception, so it stays outside any try/catch.
  redirect(`/quotes/${result.id}/print?created=1`);
}

/**
 * Saves an edited quote and lands on its record page.
 *
 * The data layer does every check that matters — the customer exists and is not archived,
 * the contact is on it, the type is active, the dates make sense, at least one line — and
 * refuses a quote that is marked for deletion; this action only reads the form, hands a
 * rejection back to the form, and refreshes what the change shows on. The quote's number
 * is not part of the form: it is never rewritten after the quote is raised.
 */
export async function updateQuoteAction(
  _previous: QuoteFormState,
  formData: FormData
): Promise<QuoteFormState> {
  const quoteId = String(formData.get('id') ?? '');
  const input = await readQuoteForm(formData);
  const result = await updateQuote(quoteId, input);

  if (!result.ok) return { error: result.error, field: result.field };

  revalidatePath('/quotes');
  revalidatePath(`/quotes/${result.id}`);
  revalidatePath(`/quotes/${result.id}/print`);
  revalidatePath('/customers');
  // A quote that changed hands has a trail entry on both accounts, so both are refreshed.
  for (const customerId of result.customerIds) revalidatePath(`/customers/${customerId}`);

  // `redirect` throws a control-flow exception, so it stays outside any try/catch.
  // `from` is the quotes table the editor was opened from; validated, so a crafted
  // form cannot steer the redirect anywhere but one of this app's lists.
  const requestedFrom = formData.get('from');
  const from = fromParam(typeof requestedFrom === 'string' ? requestedFrom : undefined);
  redirect(withFrom(`/quotes/${result.id}?updated=1`, from));
}

/**
 * Catalogue items matching a typed term, for the line editor's item picker.
 *
 * Both catalogue tables hold thousands of rows, so the picker searches on demand
 * instead of shipping the catalogue into the form. The session is re-verified in the
 * data layer, because a Server Action is reachable by direct POST.
 */
export async function searchCatalogueAction(term: string): Promise<CatalogueItemOption[]> {
  const value = typeof term === 'string' ? term : '';
  return searchCatalogue(value);
}

/**
 * What a customer brings to the form: the contacts it can be addressed to and the
 * site address to prefill. Called when the customer picker changes.
 */
export async function quoteCustomerContextAction(
  customerId: string
): Promise<QuoteCustomerContext | null> {
  const value = typeof customerId === 'string' ? customerId : '';
  return getQuoteCustomerContext(value);
}

/** Actions are reachable by direct POST, so coerce the argument shape first. */
function toIdList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((id): id is string => typeof id === 'string');
}

/**
 * Everything that shows quotes has to be refreshed after a deletion change: the
 * quotes table, the administrator's review screen, the dashboard's open-quote count
 * and the Quotes tab (and trail) of every customer the selection touched.
 */
function revalidateQuoteDeletionViews(customerIds: string[]): void {
  revalidatePath('/quotes');
  revalidatePath('/quotes/to-be-deleted');
  revalidatePath('/dashboard');
  for (const customerId of new Set(customerIds)) revalidatePath(`/customers/${customerId}`);
}

/**
 * Marks quotes for deletion — available to every signed-in user.
 *
 * The quotes leave every screen until an administrator approves or refuses the
 * request on `/quotes/to-be-deleted`; a refusal brings them straight back. The role
 * check and the whole write live in the data layer, where a hand-made POST cannot
 * bypass them.
 */
export async function requestQuoteDeletionAction(input: {
  ids: string[];
}): Promise<{ ok: true; requested: number } | { ok: false; error: string }> {
  const result = await requestQuoteDeletion(toIdList(input?.ids));
  if (!result.ok) return { ok: false, error: result.error };

  revalidateQuoteDeletionViews(result.customerIds);
  return { ok: true, requested: result.requested };
}

/** Administrators only: refuse the requests, bringing the quotes back into every view. */
export async function cancelQuoteDeletionAction(input: {
  ids: string[];
}): Promise<{ ok: true; denied: number } | { ok: false; error: string }> {
  const result = await cancelQuoteDeletionRequests(toIdList(input?.ids));
  if (!result.ok) return { ok: false, error: result.error };

  revalidateQuoteDeletionViews(result.customerIds);
  return { ok: true, denied: result.denied };
}

/**
 * Administrators only, and irreversible: the quotes and their line items are removed
 * for good, and each affected customer's trail records it.
 */
export async function deleteQuotesAction(input: {
  ids: string[];
}): Promise<{ ok: true; deleted: number } | { ok: false; error: string }> {
  const result = await deleteQuotes(toIdList(input?.ids));
  if (!result.ok) return { ok: false, error: result.error };

  revalidateQuoteDeletionViews(result.customerIds);
  return { ok: true, deleted: result.deleted };
}
