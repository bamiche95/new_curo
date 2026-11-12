/**
 * Read queries for the quotes screens, plus the one write the app performs (the
 * quote builder's `createQuote`).
 *
 * A quote always belongs to a customer (`quotes.customer_id` is NOT NULL) and may
 * name the contact it was raised for, so every list row joins the customer and the
 * contact, and carries who created it. Quotes of an archived customer are hidden
 * with their customer, exactly like contacts.
 *
 * Every exported function re-verifies the session, so these can never be read or
 * written by an unauthenticated caller even if Proxy were bypassed.
 */
import 'server-only';

import type { PoolConnection } from 'mysql2/promise';
import { v4 as uuidv4 } from 'uuid';

import { verifySession, type AuthUser } from '@/lib/auth/dal';
import {
  describeCustomFieldValue,
  customFieldColumnKey,
  normaliseCustomFieldValues,
  type CustomFieldDefinition,
  type CustomFieldStoredValue,
  type CustomFieldSubmission,
} from '@/lib/custom-fields';
import {
  deleteCustomFieldValues,
  customFieldFilterSql,
  customFieldSortSql,
  getActiveCustomFields,
  readCustomFieldValues,
  readCustomFieldValuesForMany,
  writeCustomFieldValues,
} from '@/lib/data/custom-fields';
import { customerScopeOf, type CustomerScope } from '@/lib/customer-scope';
import {
  queryOne,
  queryOneOn,
  queryRows,
  queryRowsOn,
  runOn,
  withTransaction,
  type SqlParam,
} from '@/lib/db';
import { QUOTE_STATUSES, type QuoteQueryState } from '@/lib/quote-query';
import { listMirrorMailboxes } from '@/lib/data/mail-mirror';
import { escapeHtml } from '@/lib/email/render';
import { formatDate, formatMoney } from '@/lib/format';
import {
  normaliseQuoteLine,
  quoteAmountValue,
  quoteGreeting,
  quoteLayoutFromRow,
  quoteMoneyColumns,
  type QuoteLayout,
  type QuoteLineValues,
} from '@/lib/quote-layout';
import type {
  ActivityRow,
  CatalogueItemOption,
  ContactOption,
  PagedResult,
  PurgedQuoteRow,
  QuoteContactOption,
  QuoteCustomerContext,
  QuoteDeletionRow,
  QuoteDocument,
  QuoteDocumentLine,
  QuoteEditData,
  QuoteFilterOption,
  QuoteTableRow,
  QuoteTypeOption,
} from '@/lib/data/types';


/** The sequence the quote table's numbers come from (see `scripts/sql/004_quote_catalogue.sql`). */
const QUOTE_NO_SEQUENCE = 'quote_no';

/** Every read shares this projection, so a row and a record always agree. */
const QUOTE_SELECT = `
        q.id,
        q.quote_no,
        q.quote_name,
        q.quote_date,
        q.valid_until,
        q.status,
        q.amount,
        q.currency,
        qt.name AS quote_type_name,
        q.contact_id,
        CASE WHEN q.contact_id IS NULL THEN NULL
             ELSE CONCAT_WS(' ', ct.first_name, ct.last_name) END AS contact_name,
        q.customer_id,
        cu.name AS customer_name,
        creator.name  AS created_by_name,
        creator.email AS created_by_email,
        q.created_at,
        q.vtiger_quote_id AS vtiger`;

const QUOTE_JOINS = `
    FROM quotes q
    JOIN customers cu ON cu.id = q.customer_id
    LEFT JOIN contacts ct ON ct.id = q.contact_id
    LEFT JOIN quote_types qt ON qt.id = q.quote_type_id
    LEFT JOIN users creator ON creator.id = q.created_by`;

function likeTerm(term: string): string {
  return `%${term.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
}

/** Bulk operations are capped, so one request can never try to wipe the whole book. */
const MAX_BATCH = 500;

/** Bringing a marked quote back, and deleting one for good, are administrator-only. */
const ADMIN_ONLY_ERROR = 'Only administrators can delete a quote outright.';

const placeholders = (ids: string[]) => ids.map(() => '?').join(', ');

/** Shape and size check shared by the request, deny and delete paths. */
function normalizeIds(ids: string[]): { ok: true; ids: string[] } | { ok: false; error: string } {
  if (!Array.isArray(ids)) return { ok: false, error: 'Select at least one quote.' };

  const unique = Array.from(new Set(ids.filter((id) => typeof id === 'string' && id.trim() !== '')));
  if (unique.length === 0) return { ok: false, error: 'Select at least one quote.' };
  if (unique.length > MAX_BATCH) {
    return { ok: false, error: `That is more than ${MAX_BATCH} quotes at once — please narrow the selection.` };
  }

  return { ok: true, ids: unique };
}

/**
 * Text columns and the SQL they match on. `contact` is the displayed contact name,
 * so it spans both name columns. The three date columns are matched as ISO text
 * (`DATE_FORMAT`), so a filter of `2026-09` finds everything from September 2026.
 */
const TEXT_FILTER_SQL: Record<string, string> = {
  quote_no: 'q.quote_no',
  quote_name: 'q.quote_name',
  contact: "(CONCAT_WS(' ', ct.first_name, ct.last_name))",
  customer: 'cu.name',
  created_by: 'creator.name',
  created_by_email: 'creator.email',
  created_at: "DATE_FORMAT(q.created_at, '%Y-%m-%d')",
  quote_date: "DATE_FORMAT(q.quote_date, '%Y-%m-%d')",
  valid_until: "DATE_FORMAT(q.valid_until, '%Y-%m-%d')",
};

/** Lookup columns match on the stored id/code, and on `none` for "not set". */
const LOOKUP_FILTER_SQL: Record<string, string> = {
  quote_type: 'q.quote_type_id',
  status: 'q.status',
};

const NUMERIC_FILTER_SQL: Record<string, string> = {
  amount: 'q.amount',
  vtiger: 'q.vtiger_quote_id',
};

const SORT_SQL: Record<string, string> = {
  // Quote numbers are a sequence, so they sort by the digits inside them.
  quote_no: "COALESCE(CAST(REGEXP_SUBSTR(q.quote_no, '[0-9]+') AS UNSIGNED), 0)",
  quote_name: 'q.quote_name',
  contact: 'ct.last_name',
  customer: 'cu.name',
  quote_type: 'qt.name',
  status: 'q.status',
  amount: 'q.amount',
  created_by: 'creator.name',
  created_by_email: 'creator.email',
  created_at: 'q.created_at',
  quote_date: 'q.quote_date',
  valid_until: 'q.valid_until',
  vtiger: 'q.vtiger_quote_id',
};

/** Translates the per-column filters into SQL. Values within one column are OR'd. */
function buildQuoteWhere(
  state: QuoteQueryState,
  scope: CustomerScope | null = null,
  customFields: CustomFieldDefinition[] = []
): { where: string; params: SqlParam[] } {
  // A quote of an archived customer is hidden with its customer, until an
  // administrator restores it from /customers/archived. A quote of a customer the
  // reader cannot see follows that customer too. A quote an administrator has been
  // asked to delete is hidden until the request is approved or denied —
  // `delete_requested_at IS NULL` is the one and only rule for that (see
  // `listQuotesAwaitingDeletion` for the one screen that still shows them).
  const clauses: string[] = ['cu.deleted_at IS NULL', 'q.delete_requested_at IS NULL'];
  const params: SqlParam[] = [];
  const customByColumn = new Map(customFields.map((field) => [customFieldColumnKey(field.key), field]));

  for (const [key, values] of Object.entries(state.filters)) {
    if (values.length === 0) continue;

    if (key.startsWith('cf:')) {
      const field = customByColumn.get(key);
      if (!field) continue;
      const filter = customFieldFilterSql({ field, recordIdSql: 'q.id', values, range: {} });
      if (!filter) continue;
      clauses.push(filter.sql);
      params.push(...filter.params);
      continue;
    }

    // Lookup columns match on ids; `none` (offered where an `emptyLabel` is set)
    // means the value is not set at all.
    const lookupSql = LOOKUP_FILTER_SQL[key];
    if (lookupSql) {
      const ids = values.filter((value) => value !== 'none');
      const parts: string[] = [];
      if (values.includes('none')) parts.push(`${lookupSql} IS NULL`);
      if (ids.length > 0) {
        parts.push(`${lookupSql} IN (${ids.map(() => '?').join(', ')})`);
        params.push(...ids);
      }
      clauses.push(`(${parts.join(' OR ')})`);
      continue;
    }

    const textSql = TEXT_FILTER_SQL[key];
    if (!textSql) continue;
    clauses.push(`(${values.map(() => `${textSql} LIKE ?`).join(' OR ')})`);
    params.push(...values.map(likeTerm));
  }

  for (const [key, range] of Object.entries(state.ranges)) {
    if (key.startsWith('cf:')) {
      const field = customByColumn.get(key);
      if (!field) continue;
      const filter = customFieldFilterSql({ field, recordIdSql: 'q.id', values: [], range });
      if (!filter) continue;
      clauses.push(filter.sql);
      params.push(...filter.params);
      continue;
    }

    const sql = NUMERIC_FILTER_SQL[key];
    if (!sql) continue;
    if (range.min !== undefined) {
      clauses.push(`${sql} >= ?`);
      params.push(range.min);
    }
    if (range.max !== undefined) {
      clauses.push(`${sql} <= ?`);
      params.push(range.max);
    }
  }

  if (scope) {
    clauses.push(scope.sql);
    params.push(...scope.params);
  }

  return { where: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

/** The flexible quotes table query: multi-value filters, sorting and paging. */
export async function listQuotes(state: QuoteQueryState): Promise<PagedResult<QuoteTableRow>> {
  const user = await verifySession();
  const customFields = await getActiveCustomFields('quote');

  const { where, params } = buildQuoteWhere(state, customerScopeOf(user), customFields);

  const totalRow = await queryOne<{ total: number }>(
    `SELECT COUNT(*) AS total ${QUOTE_JOINS} ${where}`,
    params
  );
  const total = Number(totalRow?.total ?? 0);
  const pageCount = Math.max(1, Math.ceil(total / state.size));
  const page = Math.min(Math.max(1, state.page), pageCount);

  let orderBy = SORT_SQL[state.sort] ?? SORT_SQL.quote_no;
  const sortParams: SqlParam[] = [];
  const customSortField = state.customSort
    ? customFields.find((field) => customFieldColumnKey(field.key) === state.customSort)
    : undefined;
  if (customSortField) {
    const sort = customFieldSortSql(customSortField, 'q.id');
    orderBy = sort.sql;
    sortParams.push(...sort.params);
  }
  const direction = state.dir === 'desc' ? 'DESC' : 'ASC';

  const rows = await queryRows<QuoteTableRow>(
    `SELECT ${QUOTE_SELECT}
     ${QUOTE_JOINS}
     ${where}
      ORDER BY ${orderBy} ${direction}, q.quote_no ASC
      LIMIT ? OFFSET ?`,
    [...params, ...sortParams, state.size, (page - 1) * state.size]
  );

  if (rows.length > 0 && (state.customCols ?? []).length > 0) {
    const values = await readCustomFieldValuesForMany('quote', rows.map((row) => row.id));
    for (const row of rows) row.custom = values.get(row.id) ?? {};
  }

  return { rows, total, page, pageCount };
}

/**
 * Narrows a batch of quote ids to those whose customer this account may see. One plain
 * read, so the locking statements below stay on `quotes` alone — a locking read would
 * also lock the group-membership rows the scope's subquery touches.
 */
async function visibleQuoteIds(actor: AuthUser, ids: string[]): Promise<string[]> {
  const scope = customerScopeOf(actor);
  if (!scope) return ids;

  const rows = await queryRows<{ id: string }>(
    `SELECT q.id
       FROM quotes q
       JOIN customers cu ON cu.id = q.customer_id
      WHERE q.id IN (${placeholders(ids)}) AND ${scope.sql}`,
    [...ids, ...scope.params]
  );

  return rows.map((row) => row.id);
}

/**
 * The choices behind the table's two picklist filters: the active quote types
 * (with how many quotes hold each) and the statuses.
 *
 * Statuses come from the registry list, because they are not a lookup table, and a
 * status found in the quotes that the list does not know about is appended so it
 * stays filterable. Both counts honour the reader's scope, so a chip never promises
 * more quotes than the table will show.
 */
export async function getQuoteLookupOptions(): Promise<{
  types: QuoteFilterOption[];
  statuses: QuoteFilterOption[];
}> {
  const user = await verifySession();
  const scope = customerScopeOf(user);
  const scopeExists = scope
    ? ` AND EXISTS (SELECT 1 FROM customers cu
                     WHERE cu.id = q.customer_id AND cu.deleted_at IS NULL AND ${scope.sql})`
    : '';
  const scopeParams = scope?.params ?? [];

  const types = await queryRows<QuoteFilterOption>(
    `SELECT qt.id, qt.name, NULL AS colour, COUNT(q.id) AS quote_count
       FROM quote_types qt
       LEFT JOIN quotes q ON q.quote_type_id = qt.id AND q.delete_requested_at IS NULL${scopeExists}
      WHERE qt.is_active = 1
      GROUP BY qt.id, qt.name, qt.sort_order
      ORDER BY qt.sort_order ASC, qt.name ASC`,
    scopeParams
  );

  const stored = await queryRows<{ status: string; quote_count: number }>(
    `SELECT q.status AS status, COUNT(*) AS quote_count
       FROM quotes q
      WHERE q.delete_requested_at IS NULL${scopeExists}
      GROUP BY q.status`,
    scopeParams
  );
  const counts = new Map(stored.map((row) => [row.status, Number(row.quote_count)]));
  const known = new Set(QUOTE_STATUSES.map((status) => status.key));

  const statuses: QuoteFilterOption[] = [
    ...QUOTE_STATUSES.map((status) => ({
      id: status.key,
      name: status.label,
      colour: null,
      quote_count: counts.get(status.key) ?? 0,
    })),
    ...stored
      .filter((row) => !known.has(row.status))
      .sort((a, b) => a.status.localeCompare(b.status))
      .map((row) => ({
        id: row.status,
        name: row.status,
        colour: null,
        quote_count: Number(row.quote_count),
      })),
  ];

  return { types, statuses };
}

/**
 * The number the next quote raised in the app will carry — `RM3000` on a fresh
 * install, because the legacy series stops at RM2155 and the numbers in between are
 * the app's own. The number is allocated (and the sequence raised) when a quote is
 * written, so this is a value to show, not one to store.
 */
export async function nextQuoteNo(): Promise<string | null> {
  await verifySession();

  const row = await queryOne<{ prefix: string; next_value: number }>(
    'SELECT prefix, next_value FROM number_sequences WHERE name = ? LIMIT 1',
    [QUOTE_NO_SEQUENCE]
  );
  if (!row) return null;

  return `${row.prefix}${Number(row.next_value)}`;
}


/** How many catalogue items the line editor's picker ever shows at once. */
const CATALOGUE_LIMIT = 20;

/** The customer's primary address: the flagged default, else the oldest row. */
const PRIMARY_ADDRESS_SQL = `SELECT city, county, postcode
                                FROM customer_addresses
                               WHERE customer_id = ?
                               ORDER BY is_default DESC, id ASC
                               LIMIT 1`;

/**
 * mysql2 hands a JSON column back already parsed. A string means the value came
 * across as text (a driver or a `CAST` we did not ask for), so decode it here
 * rather than trusting one shape.
 */
function jsonColumn<T>(value: unknown): T | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as T;
    } catch {
      return null;
    }
  }
  return value as T;
}

/**
 * The active quote types, each with its resolved layout, in the order the lookup
 * seeds them (Waste quotes, Hazardous quote, Metal quote).
 *
 * The layout is resolved here rather than on the client, so the create form and the
 * print view can never disagree about which columns a type prints.
 */
export async function getQuoteTypeOptions(): Promise<QuoteTypeOption[]> {
  await verifySession();

  const rows = await queryRows<{
    id: string;
    code: string;
    name: string;
    layout: unknown;
  }>(
    `SELECT id, code, name, layout
       FROM quote_types
      WHERE is_active = 1
      ORDER BY sort_order ASC, name ASC`
  );

  return rows.map((row) => ({
    id: row.id,
    code: row.code,
    name: row.name,
    layout: quoteLayoutFromRow(row),
  }));
}

/**
 * Everything the create form fills in from a customer: the site address to prefill,
 * the contacts the quote can be addressed to, and the customer itself so a
 * `?customer=<id>` deep link can open with the picker already resolved.
 *
 * The printed "Site address" is the customer's own address, as the legacy template
 * took it: the city, county and postcode of the primary address row. Missing parts
 * are skipped rather than printed as an empty `, .` (RM2147's document shows what a
 * blank address looks like).
 */
export async function getQuoteCustomerContext(
  customerId: string
): Promise<QuoteCustomerContext | null> {
  const user = await verifySession();

  const id = customerId.trim();
  if (id === '') return null;

  // A narrowed account can only start a quote for a customer it can see, so the
  // builder's context is gated exactly like the customer record itself.
  const scope = customerScopeOf(user);

  const customer = await queryOne<ContactOption>(
    `SELECT cu.id, cu.name, cu.account_no
       FROM customers cu
      WHERE cu.id = ? AND cu.deleted_at IS NULL${scope ? ` AND ${scope.sql}` : ''}
      LIMIT 1`,
    [id, ...(scope?.params ?? [])]
  );
  if (!customer) return null;

  const [address, contacts] = await Promise.all([
    queryOne<{ city: string | null; county: string | null; postcode: string | null }>(
      PRIMARY_ADDRESS_SQL,
      [customer.id]
    ),
    queryRows<QuoteContactOption>(
      `SELECT id, CONCAT_WS(' ', first_name, last_name) AS name, first_name, email
         FROM contacts
        WHERE customer_id = ?
        ORDER BY last_name ASC, first_name ASC`,
      [customer.id]
    ),
  ]);

  return {
    customer,
    siteAddress: [address?.city, address?.county, address?.postcode]
      .map((part) => (part ?? '').trim())
      .filter((part) => part !== '')
      .join(', '),
    contacts,
    defaultContactId: contacts[0]?.id ?? null,
  };
}

/**
 * Products and services matching a typed term, for the line editor's item picker.
 *
 * Both catalogue tables are searched in one round trip and the two are merged with
 * a `UNION ALL`, so a term finds a product and a service side by side. Only active
 * rows are offered, and an empty term lists the first page of each so the picker
 * opens with something to click (exactly how the customer picker behaves).
 */
export async function searchCatalogue(
  term: string,
  limit = CATALOGUE_LIMIT
): Promise<CatalogueItemOption[]> {
  await verifySession();

  const trimmed = term.trim();
  const capped = Math.min(Math.max(1, Math.trunc(limit) || CATALOGUE_LIMIT), 50);
  const like = trimmed === '' ? '%' : likeTerm(trimmed);

  return queryRows<CatalogueItemOption>(
    `SELECT * FROM (
        SELECT p.id           AS id,
               'PRODUCT'      AS kind,
               p.name         AS name,
               p.product_no   AS reference,
               p.usage_unit   AS unit,
               p.charge       AS charge,
               p.rebate       AS rebate,
               p.transport    AS transport,
               NULL           AS disposal_charge_per_tonne,
               NULL           AS trans_and_service_charges
          FROM products p
         WHERE p.is_active = 1 AND (p.name LIKE ? OR p.product_no LIKE ?)
        UNION ALL
        SELECT s.id,
               'SERVICE',
               s.name,
               s.service_no,
               s.unit,
               s.charge,
               s.rebate,
               s.transport,
               s.disposal_charge_per_tonne,
               s.trans_and_service_charges
          FROM services s
         WHERE s.is_active = 1 AND (s.name LIKE ? OR s.service_no LIKE ?)
     ) AS catalogue
      ORDER BY name ASC
      LIMIT ?`,
    [like, like, like, like, capped]
  );
}


/**
 * Everything the print view (and the create form's preview) needs about one quote:
 * the header, the text areas, the customer and contact, who raised it, and every
 * line with its cells.
 *
 * The text areas are read as stored, not as the layout now says: a quote keeps the
 * wording it was sent with, so editing a template never rewrites an old document.
 *
 * A quote marked for deletion returns `null` — its document must 404 like every other
 * screen hides it. `options.allowHidden` is the one exception, and only ever honours
 * an administrator: /quotes/to-be-deleted previews a marked quote through it.
 */
export async function getQuoteDocument(
  quoteId: string,
  options: { allowHidden?: boolean } = {}
): Promise<QuoteDocument | null> {
  const actor = await verifySession();
  const allowHidden = options.allowHidden === true && actor.isAdmin;

  // The document is the quote's printable self: a customer the reader cannot see hides
  // it here exactly as it hides the record and the table row.
  const scope = customerScopeOf(actor);

  const id = quoteId.trim();
  if (id === '') return null;

  // Everywhere but an administrator's preview, a marked quote's document is hidden.
  const hiddenClause = allowHidden ? '' : '\n        AND q.delete_requested_at IS NULL';
  const scopeClause = scope ? `\n        AND ${scope.sql}` : '';

  const quote = await queryOne<{
    id: string;
    quote_no: string | null;
    quote_name: string;
    document_heading: string | null;
    greeting: string | null;
    main_body: string | null;
    notes: string | null;
    terms_conditions: string | null;
    price_heading: string | null;
    site_address: string | null;
    quote_date: Date;
    valid_until: Date | null;
    status: string;
    amount: string | null;
    currency: string;
    created_at: Date;
    type_id: string | null;
    type_code: string | null;
    type_name: string | null;
    type_layout: unknown;
    customer_id: string;
    customer_name: string;
    customer_account_no: string;
    contact_id: string | null;
    contact_name: string | null;
    contact_first_name: string | null;
    contact_email: string | null;
    owner_name: string | null;
    owner_email: string | null;
    delete_requested_at: Date | null;
    delete_requested_by_name: string | null;
  }>(
    `SELECT q.id, q.quote_no, q.quote_name, q.document_heading, q.greeting, q.main_body, q.notes,
            q.terms_conditions, q.price_heading, q.site_address, q.quote_date, q.valid_until,
            q.status, q.amount, q.currency, q.created_at,
            qt.id     AS type_id,
            qt.code   AS type_code,
            qt.name   AS type_name,
            qt.layout AS type_layout,
            cu.id          AS customer_id,
            cu.name        AS customer_name,
            cu.account_no  AS customer_account_no,
            ct.id AS contact_id,
            CASE WHEN ct.id IS NULL THEN NULL
                 ELSE CONCAT_WS(' ', ct.first_name, ct.last_name) END AS contact_name,
            ct.first_name AS contact_first_name,
            ct.email      AS contact_email,
            owner.name  AS owner_name,
            owner.email AS owner_email,
            q.delete_requested_at,
            requester.name AS delete_requested_by_name
       FROM quotes q
       JOIN customers cu ON cu.id = q.customer_id
       LEFT JOIN contacts ct ON ct.id = q.contact_id
       LEFT JOIN quote_types qt ON qt.id = q.quote_type_id
       LEFT JOIN users owner ON owner.id = q.created_by
       LEFT JOIN users requester ON requester.id = q.delete_requested_by
      WHERE q.id = ? ${hiddenClause}${scopeClause}
      LIMIT 1`,
    [id, ...(scope?.params ?? [])]
  );
  if (!quote) return null;

  const stored = await queryRows<{
    line_no: number;
    item_name: string | null;
    description: string | null;
    columns: unknown;
  }>(
    `SELECT line_no, item_name, description, \`columns\`
       FROM quote_items
      WHERE quote_id = ?
      ORDER BY line_no ASC, id ASC`,
    [quote.id]
  );

  const lines: QuoteDocumentLine[] = stored.map((row) => {
    const cells = jsonColumn<{ texts?: Record<string, string>; money?: Record<string, unknown> }>(
      row.columns
    );
    // Read back through the same normaliser the write path used, so a hand-edited
    // row cannot print a cell the layout does not define.
    const normalised = normaliseQuoteLine(
      {
        itemName: row.item_name ?? '',
        description: row.description ?? '',
        texts: cells?.texts,
        money: cells?.money,
      },
      quoteLayoutFromRow({ code: quote.type_code, name: quote.type_name, layout: quote.type_layout })
    );

    return {
      line_no: Number(row.line_no),
      itemName: row.item_name ?? '',
      description: row.description ?? '',
      texts: normalised?.texts ?? {},
      money: normalised?.money ?? {},
    };
  });

  return {
    id: quote.id,
    quote_no: quote.quote_no,
    quote_name: quote.quote_name,
    document_heading: quote.document_heading,
    greeting: quote.greeting,
    main_body: quote.main_body,
    notes: quote.notes,
    terms_conditions: quote.terms_conditions,
    price_heading: quote.price_heading,
    site_address: quote.site_address,
    quote_date: quote.quote_date,
    valid_until: quote.valid_until,
    status: quote.status,
    amount: quote.amount,
    currency: quote.currency,
    quote_type:
      quote.type_id === null
        ? null
        : {
            id: quote.type_id,
            code: quote.type_code,
            name: quote.type_name,
            layout: quote.type_layout,
          },
    customer: {
      id: quote.customer_id,
      name: quote.customer_name,
      account_no: quote.customer_account_no,
    },
    contact:
      quote.contact_id === null
        ? null
        : {
            id: quote.contact_id,
            name: quote.contact_name ?? 'Unnamed contact',
            first_name: quote.contact_first_name,
            email: quote.contact_email,
          },
    owner: quote.owner_name === null ? null : { name: quote.owner_name, email: quote.owner_email },
    created_at: quote.created_at,
    lines,
    delete_requested_at: quote.delete_requested_at,
    delete_requested_by_name: quote.delete_requested_by_name,
  };
}

/* --------------------------------------------------------------------------- *
 * Emailing a quote
 * --------------------------------------------------------------------------- */

/** One person a quote email can be addressed to. `id` is a contact; null is the account itself. */
export type QuoteMailRecipient = {
  id: string | null;
  name: string;
  email: string;
};

/**
 * What the "Email quote" window opens with.
 *
 * The words are built here rather than in the browser for the same reason every other quote
 * sentence is: the amount and the validity date are the quote's, and a draft that says something
 * the document does not is the one mistake this feature could make that nobody would catch before
 * Send.
 *
 * The mailbox is the signed-in person's own, chosen by exactly the rule the mail screen uses
 * (`listMirrorMailboxes`), so "can I send this?" is answered once and in one place.
 */
export type QuoteMailContext = {
  quoteId: string;
  quoteNo: string | null;
  quoteName: string;
  customerId: string;
  customerName: string;
  /** Everyone at the customer with an address the picker can offer, alphabetically. */
  recipients: QuoteMailRecipient[];
  /** Who the message is addressed to before anybody chooses: the quote's contact, else the account. */
  primary: QuoteMailRecipient | null;
  /** The mailbox it would go from, or null when this person may not send mail at all. */
  mailbox: { id: string; name: string; email: string } | null;
  subject: string;
  /** The starting body, as the editor's HTML. */
  html: string;
};

/** The first name a letter would open with, from the shapes a contact can have. */
function salutationName(contact: { first_name: string | null; name: string } | null): string | null {
  if (!contact) return null;
  const first = contact.first_name?.trim();
  if (first) return first;
  return contact.name.trim() || null;
}

/**
 * The subject and the first draft of a quote email.
 *
 * Deliberately plain: a person is going to edit it, and a paragraph of marketing copy they have to
 * delete is worse than a sentence they have to extend. Everything quoted from the quote is
 * escaped, because a customer called `Smith & Sons` is normal and a body built from it must still
 * be valid markup.
 */
function quoteMailDefaults(quote: QuoteDocument): { subject: string; html: string } {
  const number = quote.quote_no?.trim();
  const subject = number
    ? `Quote ${number}${quote.quote_name.trim() ? ` — ${quote.quote_name.trim()}` : ''}`
    : `Quote — ${quote.quote_name.trim()}`;

  const hello = salutationName(quote.contact) ?? quote.customer.name.trim();
  const amount =
    quote.amount === null || quote.amount === ''
      ? ''
      : ` It comes to ${formatMoney(quote.amount, quote.currency)}`;
  const valid = quote.valid_until ? ` and is valid until ${formatDate(quote.valid_until)}` : '';

  const paragraphs = [
    `<p>Dear ${escapeHtml(hello)},</p>`,
    `<p>Please find our quote${number ? ` ${escapeHtml(number)}` : ''} attached as a PDF.${amount}${valid}.</p>`,
    '<p>If you would like to go ahead, or have any questions about it, just reply to this email.</p>',
  ];

  if (quote.owner?.name) {
    paragraphs.push(`<p>Kind regards,<br />${escapeHtml(quote.owner.name)}</p>`);
  }

  return { subject: subject.slice(0, 300), html: paragraphs.join('\n') };
}

/**
 * Everything the "Email quote" window needs, or null when the quote is not there to send.
 *
 * The quote is read through `getQuoteDocument`, so a quote marked for deletion cannot be emailed
 * by anybody — the same rule that hides it from the record and the print route. That also means
 * the draft is built from the stored document rather than from whatever the screen happens to be
 * showing, which is what keeps a re-sent quote identical to the one that was first sent.
 */
export async function getQuoteMailContext(quoteId: string): Promise<QuoteMailContext | null> {
  const actor = await verifySession();
  const quote = await getQuoteDocument(quoteId);
  if (!quote) return null;

  const [contacts, mailboxes, account] = await Promise.all([
    queryRows<{ id: string; first_name: string | null; last_name: string; email: string | null }>(
      `SELECT id, first_name, last_name, email
         FROM contacts
        WHERE customer_id = ? AND email IS NOT NULL AND email <> ''
        ORDER BY last_name ASC, first_name ASC`,
      [quote.customer.id]
    ),
    listMirrorMailboxes(actor),
    queryOne<{ email: string | null }>('SELECT email FROM customers WHERE id = ? LIMIT 1', [
      quote.customer.id,
    ]),
  ]);

  const recipients: QuoteMailRecipient[] = contacts.map((contact) => ({
    id: contact.id,
    name:
      [contact.first_name, contact.last_name].filter(Boolean).join(' ').trim() || 'Unnamed contact',
    email: (contact.email ?? '').trim(),
  }));

  // The account's own address is offered too, because a quote is sometimes answered by whoever
  // reads the switchboard rather than by the person who asked for it.
  const own = account?.email?.trim();
  if (own && !recipients.some((row) => row.email.toLowerCase() === own.toLowerCase())) {
    recipients.push({ id: null, name: quote.customer.name, email: own });
  }

  const primary =
    recipients.find((row) => row.id !== null && row.id === quote.contact?.id) ??
    (quote.contact?.email
      ? { id: quote.contact.id, name: quote.contact.name, email: quote.contact.email.trim() }
      : null) ??
    recipients[0] ??
    null;

  // The person's own mailbox before any other they may open, which is what "sent from" should mean.
  const mine = actor.email?.toLowerCase();
  const mailbox =
    mailboxes.find((row) => row.email.toLowerCase() === mine) ?? mailboxes[0] ?? null;

  return {
    quoteId: quote.id,
    quoteNo: quote.quote_no,
    quoteName: quote.quote_name,
    customerId: quote.customer.id,
    customerName: quote.customer.name,
    recipients,
    primary,
    mailbox: mailbox ? { id: mailbox.id, name: mailbox.name, email: mailbox.email } : null,
    ...quoteMailDefaults(quote),
  };
}




/* --------------------------------------------------------------------------- *
 * Marking quotes for deletion, approving it, and reading the trail
 *
 * A quote is never destroyed on the spot. Anyone signed in may *mark* it for
 * deletion: the quote leaves the table, the customer's Quotes tab, the dashboard's
 * open-quote count and its own printable document, and an administrator decides from
 * /quotes/to-be-deleted whether to delete it for good (cascading into `quote_items`)
 * or refuse the request, which brings it straight back.
 *
 * Every stage writes a row to `quote_deletion_log` — `REQUESTED`, `REQUEST_DENIED`,
 * `DELETED` — which carries no foreign keys and so outlives the quote and the user.
 * The irreversible step also drops a `QUOTE_DELETED` row on the customer's activity
 * trail, the same way `deleteContactsOn` records a contact's removal.
 * --------------------------------------------------------------------------- */

/** The row every deletion stage describes, read (and locked) before anything changes. */
type LoggableQuote = {
  id: string;
  quote_no: string | null;
  quote_name: string;
  customer_id: string;
  customer_name: string;
  /** How many `quote_items` rows a permanent delete would destroy. */
  items: number;
};

type QuoteDeletionStage = 'REQUESTED' | 'REQUEST_DENIED' | 'DELETED';

/** The columns shared by every deletion query, with the line count a delete destroys. */
const LOG_QUOTE_SELECT = `q.id, q.quote_no, q.quote_name, q.customer_id, cu.name AS customer_name,
        (SELECT COUNT(*) FROM quote_items qi WHERE qi.quote_id = q.id) AS items`;

/** Appends one row per quote to `quote_deletion_log`, as a single batched INSERT. */
async function logQuoteDeletion(
  connection: PoolConnection,
  rows: LoggableQuote[],
  stage: QuoteDeletionStage,
  actor: AuthUser
): Promise<void> {
  const params: SqlParam[] = [];
  const tuples = rows.map((row) => {
    params.push(
      uuidv4(),
      row.id,
      stage,
      row.quote_no,
      row.quote_name,
      row.customer_id,
      row.customer_name,
      row.items,
      actor.id,
      actor.name
    );
    return '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';
  });

  await runOn(
    connection,
    `INSERT INTO quote_deletion_log
       (id, quote_id, action, quote_no, quote_name, customer_id, customer_name, items,
        actor_id, actor_name)
     VALUES ${tuples.join(', ')}`,
    params
  );
}

/**
 * Marks quotes for deletion — available to every signed-in user.
 *
 * Nothing is destroyed: the quote is hidden from every screen and an administrator
 * reviews it on /quotes/to-be-deleted. A quote already marked is left alone, so a
 * second click can never re-stamp who asked first.
 */
export async function requestQuoteDeletion(
  ids: string[]
): Promise<{ ok: true; requested: number; customerIds: string[] } | { ok: false; error: string }> {
  const actor = await verifySession();
  const target = normalizeIds(ids);
  if (!target.ok) return target;

  // Only the quotes this account can see are marked; the rest are simply not in the
  // selection as far as this user is concerned.
  const visible = await visibleQuoteIds(actor, target.ids);
  if (visible.length === 0) return { ok: true, requested: 0, customerIds: [] };

  try {
    return await withTransaction(async (connection) => {
      const rows = await queryRowsOn<LoggableQuote>(
        connection,
        `SELECT ${LOG_QUOTE_SELECT}
           FROM quotes q
           JOIN customers cu ON cu.id = q.customer_id
          WHERE q.id IN (${placeholders(visible)})
            AND q.delete_requested_at IS NULL
          FOR UPDATE`,
        visible
      );

      if (rows.length === 0) return { ok: true as const, requested: 0, customerIds: [] };

      const marked = rows.map((row) => row.id);
      await runOn(
        connection,
        `UPDATE quotes SET delete_requested_at = NOW(), delete_requested_by = ?
          WHERE id IN (${placeholders(marked)})`,
        [actor.id, ...marked]
      );
      await logQuoteDeletion(connection, rows, 'REQUESTED', actor);

      return {
        ok: true as const,
        requested: rows.length,
        customerIds: Array.from(new Set(rows.map((row) => row.customer_id))),
      };
    });
  } catch (error) {
    console.error('[quotes] delete request failed', error);
    return { ok: false, error: 'Could not mark those quotes for deletion. Please try again.' };
  }
}

/**
 * Denies the requests: the quotes reappear everywhere, nothing is destroyed.
 * Administrators only, re-checked here because a Server Action is reachable by POST.
 */
export async function cancelQuoteDeletionRequests(
  ids: string[]
): Promise<{ ok: true; denied: number; customerIds: string[] } | { ok: false; error: string }> {
  const actor = await verifySession();
  if (!actor.isAdmin) return { ok: false, error: ADMIN_ONLY_ERROR };

  const target = normalizeIds(ids);
  if (!target.ok) return target;

  try {
    return await withTransaction(async (connection) => {
      const rows = await queryRowsOn<LoggableQuote>(
        connection,
        `SELECT ${LOG_QUOTE_SELECT}
           FROM quotes q
           JOIN customers cu ON cu.id = q.customer_id
          WHERE q.id IN (${placeholders(target.ids)})
            AND q.delete_requested_at IS NOT NULL
          FOR UPDATE`,
        target.ids
      );

      if (rows.length === 0) return { ok: true as const, denied: 0, customerIds: [] };

      const cleared = rows.map((row) => row.id);
      await runOn(
        connection,
        `UPDATE quotes SET delete_requested_at = NULL, delete_requested_by = NULL
          WHERE id IN (${placeholders(cleared)})`,
        cleared
      );
      await logQuoteDeletion(connection, rows, 'REQUEST_DENIED', actor);

      return {
        ok: true as const,
        denied: rows.length,
        customerIds: Array.from(new Set(rows.map((row) => row.customer_id))),
      };
    });
  } catch (error) {
    console.error('[quotes] delete request denial failed', error);
    return { ok: false, error: 'Could not refuse those requests. Please try again.' };
  }
}

/**
 * The irreversible step: write down what is about to vanish, then delete the quote.
 *
 * `quote_items` goes with it through its `ON DELETE CASCADE` foreign key, and each
 * affected customer's Updates tab gets a `QUOTE_DELETED` row so the removal is visible
 * where the quote used to appear. Administrators only — and a marked quote does not
 * have to be un-marked first: the table's Delete button and the review page both land
 * here.
 */
export async function deleteQuotes(
  ids: string[]
): Promise<{ ok: true; deleted: number; customerIds: string[] } | { ok: false; error: string }> {
  const actor = await verifySession();
  if (!actor.isAdmin) return { ok: false, error: ADMIN_ONLY_ERROR };

  const target = normalizeIds(ids);
  if (!target.ok) return target;

  try {
    return await withTransaction(async (connection) => {
      const rows = await queryRowsOn<LoggableQuote>(
        connection,
        `SELECT ${LOG_QUOTE_SELECT}
           FROM quotes q
           JOIN customers cu ON cu.id = q.customer_id
          WHERE q.id IN (${placeholders(target.ids)})
          FOR UPDATE`,
        target.ids
      );

      if (rows.length === 0) return { ok: true as const, deleted: 0, customerIds: [] };

      const doomed = rows.map((row) => row.id);
      await logQuoteDeletion(connection, rows, 'DELETED', actor);

      // `custom_field_values` is polymorphic, so `quote_items`'s cascade cannot reach it.
      await deleteCustomFieldValues(connection, 'quote', doomed);

      // One batched INSERT, so the trail rows and the delete share a transaction.
      const params: SqlParam[] = [];
      const tuples = rows.map((row) => {
        params.push(
          uuidv4(),
          row.customer_id,
          row.id,
          `${row.quote_no ?? row.quote_name} deleted by ${actor.name}`,
          actor.id
        );
        return "(?, ?, 'QUOTE_DELETED', 'QUOTE', ?, ?, ?)";
      });
      await runOn(
        connection,
        `INSERT INTO customer_activity
           (id, customer_id, action, entity_type, entity_id, description, actor_id)
         VALUES ${tuples.join(', ')}`,
        params
      );

      await runOn(connection, `DELETE FROM quotes WHERE id IN (${placeholders(doomed)})`, doomed);

      return {
        ok: true as const,
        deleted: doomed.length,
        customerIds: Array.from(new Set(rows.map((row) => row.customer_id))),
      };
    });
  } catch (error) {
    console.error('[quotes] delete failed', error);
    return { ok: false, error: 'Could not delete those quotes. Please try again.' };
  }
}

/**
 * The review list: every quote an administrator has been asked to delete, oldest
 * request first. This is the one screen a marked quote still appears on.
 */
export async function listQuotesAwaitingDeletion(): Promise<QuoteDeletionRow[]> {
  await verifySession();

  return queryRows<QuoteDeletionRow>(
    `SELECT q.id, q.quote_no, q.quote_name, q.quote_date, q.status, q.amount, q.currency,
            q.customer_id, cu.name AS customer_name,
            CASE WHEN q.contact_id IS NULL THEN NULL
                 ELSE CONCAT_WS(' ', ct.first_name, ct.last_name) END AS contact_name,
            q.delete_requested_at,
            requester.name AS delete_requested_by_name
       FROM quotes q
       JOIN customers cu ON cu.id = q.customer_id
       LEFT JOIN contacts ct ON ct.id = q.contact_id
       LEFT JOIN users requester ON requester.id = q.delete_requested_by
      WHERE q.delete_requested_at IS NOT NULL
        AND cu.deleted_at IS NULL
      ORDER BY q.delete_requested_at ASC, q.quote_no ASC`
  );
}

/** How many quotes are waiting for a decision — the administrator's badge. */
export async function countQuotesAwaitingDeletion(): Promise<number> {
  await verifySession();

  const row = await queryOne<{ total: number }>(
    `SELECT COUNT(*) AS total
       FROM quotes q
       JOIN customers cu ON cu.id = q.customer_id
      WHERE q.delete_requested_at IS NOT NULL
        AND cu.deleted_at IS NULL`
  );

  return Number(row?.total ?? 0);
}

/** Quotes deleted for good — the quote itself is long gone. */
export async function listRecentlyDeletedQuotes(limit = 10): Promise<PurgedQuoteRow[]> {
  await verifySession();

  return queryRows<PurgedQuoteRow>(
    `SELECT id, quote_no, quote_name, customer_name, actor_name, items, created_at
       FROM quote_deletion_log
      WHERE action = 'DELETED'
      ORDER BY created_at DESC
      LIMIT ?`,
    [limit]
  );
}

/** Everything the create form submits, as trimmed strings (the action's contract). */
export type QuoteInput = {
  customerId: string;
  /** Empty when the quote is not addressed to a particular contact. */
  contactId: string;
  /** Empty when the quote is raised without a type. */
  quoteTypeId: string;
  quoteName: string;
  documentHeading: string;
  greeting: string;
  siteAddress: string;
  mainBody: string;
  notes: string;
  termsConditions: string;
  /** `yyyy-mm-dd`. */
  quoteDate: string;
  /** `yyyy-mm-dd`, or empty. */
  validUntil: string;
  status: string;
  /** The amount as typed; empty falls back to the sum of the money cells. */
  amount: string;
  /** The line editor's rows, straight out of its hidden JSON field. */
  lines: unknown;
  /** The submitted `cf_*` inputs, keyed by field key. Re-validated in the data layer. */
  customValues: CustomFieldSubmission;
};

export type QuoteWriteResult =
  | { ok: true; id: string; quoteNo: string }
  | { ok: false; error: string; field?: string };

/**
 * A save's result. It carries every customer whose trail the save touched, because a
 * quote that has changed hands writes a `QUOTE_MOVED` row on *both* accounts — so the
 * action can refresh both and neither is left showing yesterday's history.
 */
export type QuoteUpdateResult =
  | { ok: true; id: string; quoteNo: string; customerIds: string[] }
  | { ok: false; error: string; field?: string };

/** Column widths, mirroring the quote columns the builder writes. */
const QUOTE_LIMITS = { name: 255, heading: 255, greeting: 255, siteAddress: 500 } as const;

/** ISO date, because that is exactly what a MySQL DATE column takes. */
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** The status stored when the submitted one is not one the app knows. */
const DEFAULT_QUOTE_STATUS = 'DRAFT';

/**
 * The amount stored on the quote: the number typed in the amount box, else the sum
 * of the money cells.
 *
 * It is deliberately a single figure: `quotes.amount` is decimal(12,2), while the
 * money cells are the free-text phrases the legacy quotes printed. When the box is
 * left blank the cells are added up as a convenience — the same number the form
 * shows next to the box — and a quote whose cells hold no numbers at all keeps a
 * NULL amount rather than a fake zero.
 */
function resolveQuoteAmount(
  typed: string,
  lines: QuoteLineValues[],
  layout: QuoteLayout
): string | null {
  const direct = quoteAmountValue(typed);
  if (direct !== null) return direct.toFixed(2);

  let total = 0;
  let found = false;
  for (const line of lines) {
    for (const column of quoteMoneyColumns(layout)) {
      const value = quoteAmountValue(line.money[column.key]?.amount);
      if (value === null) continue;
      total += value;
      found = true;
    }
  }

  return found ? total.toFixed(2) : null;
}


/**
 * Creates a quote with its lines, and records it on the customer's activity trail.
 *
 * The whole write is one transaction: the RM#### number is taken from
 * `number_sequences` under `FOR UPDATE` (so two saves can never share a number), the
 * header's text areas are snapshotted as submitted, the lines land in `quote_items`
 * with their layout cells as JSON, and the trail row that makes the quote appear on
 * the customer's Updates tab is written on the same connection.
 *
 * A quote can be raised by any signed-in user: quoting is everyday work, and the
 * legacy CRM did not restrict it either.
 */
export async function createQuote(input: QuoteInput): Promise<QuoteWriteResult> {
  const actor = await verifySession();

  const resolved = await resolveQuoteWrite(input, customerScopeOf(actor));
  if (!resolved.ok) return resolved;
  const write = resolved.value;

  const id = uuidv4();

  try {
    const quoteNo = await withTransaction(async (connection) => {
      // The sequence row is the only thing that hands out an RM#### number, so it is
      // locked for the length of the transaction and raised before anything is written.
      const sequence = await queryOneOn<{ prefix: string; next_value: number }>(
        connection,
        'SELECT prefix, next_value FROM number_sequences WHERE name = ? FOR UPDATE',
        [QUOTE_NO_SEQUENCE]
      );
      if (!sequence) {
        throw new Error(
          `number sequence "${QUOTE_NO_SEQUENCE}" is missing — run npm run db:migrate-catalogue`
        );
      }

      const nextValue = Number(sequence.next_value);
      const allocated = `${sequence.prefix}${nextValue}`;

      await runOn(connection, 'UPDATE number_sequences SET next_value = ? WHERE name = ?', [
        nextValue + 1,
        QUOTE_NO_SEQUENCE,
      ]);

      await insertQuoteHeaderOn(connection, id, allocated, write, actor.id);
      await insertQuoteLines(connection, id, write.lines);
      await writeCustomFieldValues(connection, 'quote', id, write.customFields, write.customValues, actor.id);

      // The customer's Updates tab reads this trail, so the new quote shows up there.
      await logQuoteActivityOn(connection, {
        customerId: write.customer.id,
        action: 'QUOTE_CREATED',
        entityId: id,
        description: `${allocated} raised by ${actor.name}`,
        actorId: actor.id,
      });

      return allocated;
    });

    return { ok: true, id, quoteNo };
  } catch (error) {
    console.error('[quotes] createQuote failed', error);
    return { ok: false, error: 'The quote could not be saved. Try again.' };
  }
}
/**
 * A quote ready to be stored: the resolved customer, contact and type, the text areas
 * with their template fallbacks applied, and the lines read through the layout.
 *
 * `createQuote` and `updateQuote` both go through it, so the two can never disagree
 * about what a valid quote is or which columns a save stores.
 */
type ResolvedQuoteWrite = {
  customer: { id: string; name: string };
  /** The display name is kept for the trail; the first name for the greeting fallback. */
  contact: { id: string; name: string; first_name: string | null } | null;
  type: { id: string; code: string; name: string; layout: unknown } | null;
  layout: QuoteLayout;
  quoteName: string;
  documentHeading: string;
  greeting: string;
  siteAddress: string | null;
  quoteDate: string;
  /** NULL when the quote never expires. */
  validUntil: string | null;
  status: string;
  amount: string | null;
  notes: string | null;
  priceHeading: string | null;
  mainBody: string;
  termsConditions: string;
  lines: QuoteLineValues[];
  /** The active quote fields at save time, and the value each one is to hold. */
  customFields: CustomFieldDefinition[];
  customValues: Record<string, CustomFieldStoredValue>;
};

/**
 * Writes one quote header. The number is passed in rather than allocated here, because
 * only the create path may raise the sequence — and `quote_no` is never touched again
 * after it has been handed out.
 */
async function insertQuoteHeaderOn(
  connection: PoolConnection,
  id: string,
  quoteNo: string,
  write: ResolvedQuoteWrite,
  actorId: string
): Promise<void> {
  await runOn(
    connection,
    `INSERT INTO quotes
       (id, customer_id, contact_id, quote_type_id, quote_no, quote_name, document_heading,
        greeting, site_address, quote_date, valid_until, status, amount, currency, notes,
        price_heading, main_body, terms_conditions, source, created_by, modified_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'GBP', ?, ?, ?, ?, 'APP', ?, ?)`,
    [
      id,
      write.customer.id,
      write.contact?.id ?? null,
      write.type?.id ?? null,
      quoteNo,
      write.quoteName,
      write.documentHeading,
      write.greeting,
      write.siteAddress,
      write.quoteDate,
      write.validUntil,
      write.status,
      write.amount,
      write.notes,
      write.priceHeading,
      write.mainBody,
      write.termsConditions,
      actorId,
      actorId,
    ]
  );
}

/**
 * Writes a quote's lines as one multi-row insert. The caller owns the transaction, so a
 * save either lands whole or not at all.
 */
async function insertQuoteLines(
  connection: PoolConnection,
  quoteId: string,
  lines: QuoteLineValues[]
): Promise<void> {
  const params: SqlParam[] = [];
  const tuples = lines.map((line, index) => {
    params.push(
      uuidv4(),
      quoteId,
      index + 1,
      line.itemType,
      line.productId,
      line.serviceId,
      line.itemName === '' ? null : line.itemName,
      line.description === '' ? null : line.description,
      JSON.stringify({ texts: line.texts, money: line.money })
    );
    return '(?, ?, ?, ?, ?, ?, ?, ?, ?)';
  });

  await runOn(
    connection,
    `INSERT INTO quote_items
       (id, quote_id, line_no, item_type, product_id, service_id, item_name, description,
        \`columns\`)
     VALUES ${tuples.join(', ')}`,
    params
  );
}

/**
 * Appends one description-only row to a customer's activity trail, on the same
 * connection the change itself is written with. Quote events carry `entity_type =
 * 'QUOTE'` and the quote's id as `entity_id`, which is what makes them the quote's own
 * history as well as part of its customer's.
 */
async function logQuoteActivityOn(
  connection: PoolConnection,
  entry: {
    customerId: string;
    action: string;
    entityId: string;
    description: string;
    actorId: string;
  }
): Promise<void> {
  await runOn(
    connection,
    `INSERT INTO customer_activity
       (id, customer_id, action, entity_type, entity_id, description, actor_id)
     VALUES (?, ?, ?, 'QUOTE', ?, ?, ?)`,
    [uuidv4(), entry.customerId, entry.action, entry.entityId, entry.description, entry.actorId]
  );
}

/**
 * Appends one field-level quote change (old → new) to the activity trail. These rows
 * belong to the quote: they are filtered out of its customer's Updates tab, which keeps
 * the summary row for the save and stays readable.
 */
async function logQuoteFieldChangeOn(
  connection: PoolConnection,
  entry: {
    customerId: string;
    entityId: string;
    fieldName: string;
    previous: string | null;
    next: string | null;
    actorId: string;
  }
): Promise<void> {
  await runOn(
    connection,
    `INSERT INTO customer_activity
       (id, customer_id, action, entity_type, entity_id, field_name, old_value, new_value, actor_id)
     VALUES (?, ?, 'QUOTE_UPDATED', 'QUOTE', ?, ?, ?, ?, ?)`,
    [
      uuidv4(),
      entry.customerId,
      entry.entityId,
      entry.fieldName,
      entry.previous,
      entry.next,
      entry.actorId,
    ]
  );
}

/**
 * Checks everything the builder submits — the customer exists, the contact is on it, the
 * type is active, the dates make sense, the lines belong to the layout — and resolves the
 * text areas' template fallbacks.
 *
 * It is deliberately the only place a submitted quote becomes a stored one, so creating
 * and saving accept exactly the same thing and a hand-made POST can never write a column
 * either of them would reject.
 */
async function resolveQuoteWrite(
  input: QuoteInput,
  scope: CustomerScope | null = null
): Promise<{ ok: true; value: ResolvedQuoteWrite } | { ok: false; error: string; field?: string }> {
  const customerId = input.customerId.trim();
  if (customerId === '') {
    return { ok: false, error: 'Choose the customer this quote is for.', field: 'customerId' };
  }

  // Archived customers are invisible to the pickers, so a stale id must not hang a
  // new quote off one. A narrowed account can only quote its own visible customers.
  const customer = await queryOne<{ id: string; name: string }>(
    `SELECT cu.id, cu.name
       FROM customers cu
      WHERE cu.id = ? AND cu.deleted_at IS NULL${scope ? ` AND ${scope.sql}` : ''}
      LIMIT 1`,
    [customerId, ...(scope?.params ?? [])]
  );
  if (!customer) {
    return {
      ok: false,
      error: 'That customer no longer exists — pick another one.',
      field: 'customerId',
    };
  }

  // The contact has to belong to that customer: the picker only ever offers the
  // customer's own contacts, and a direct POST must not leak another account's.
  const requestedContactId = input.contactId.trim();
  let contact: { id: string; name: string; first_name: string | null } | null = null;
  if (requestedContactId !== '') {
    contact =
      (await queryOne<{ id: string; name: string; first_name: string | null }>(
        `SELECT id, CONCAT_WS(' ', first_name, last_name) AS name, first_name
           FROM contacts
          WHERE id = ? AND customer_id = ?
          LIMIT 1`,
        [requestedContactId, customer.id]
      )) ?? null;
    if (!contact) {
      return {
        ok: false,
        error: 'That contact is not on this customer — pick another one.',
        field: 'contactId',
      };
    }
  }

  const requestedTypeId = input.quoteTypeId.trim();
  let type: { id: string; code: string; name: string; layout: unknown } | null = null;
  if (requestedTypeId !== '') {
    type =
      (await queryOne<{ id: string; code: string; name: string; layout: unknown }>(
        'SELECT id, code, name, layout FROM quote_types WHERE id = ? AND is_active = 1 LIMIT 1',
        [requestedTypeId]
      )) ?? null;
    if (!type) {
      return {
        ok: false,
        error: 'That quote type no longer exists — pick another one.',
        field: 'quoteTypeId',
      };
    }
  }

  // The layout decides the line columns *and* the wording the quote starts from.
  const layout = quoteLayoutFromRow(type ?? { code: null, name: null });

  const quoteName = input.quoteName.trim().slice(0, QUOTE_LIMITS.name);
  if (quoteName === '') return { ok: false, error: 'Give the quote a name.', field: 'quoteName' };

  const quoteDate = input.quoteDate.trim();
  if (!DATE_PATTERN.test(quoteDate)) {
    return { ok: false, error: 'Choose the date the quote is raised.', field: 'quoteDate' };
  }

  const validUntil = input.validUntil.trim();
  if (validUntil !== '' && !DATE_PATTERN.test(validUntil)) {
    return { ok: false, error: 'That valid-until date is not a date.', field: 'validUntil' };
  }
  if (validUntil !== '' && validUntil < quoteDate) {
    return { ok: false, error: 'The quote cannot expire before it is raised.', field: 'validUntil' };
  }

  const requestedStatus = input.status.trim().toUpperCase();
  const status = QUOTE_STATUSES.some((entry) => entry.key === requestedStatus)
    ? requestedStatus
    : DEFAULT_QUOTE_STATUS;

  const submittedLines = jsonColumn<unknown[]>(input.lines) ?? [];
  const lines = (Array.isArray(submittedLines) ? submittedLines : [])
    .map((line) => normaliseQuoteLine(line, layout))
    .filter((line): line is QuoteLineValues => line !== null);
  if (lines.length === 0) {
    return { ok: false, error: 'Add at least one line to the quote.', field: 'lines' };
  }

  // Every text area falls back to its template, so a document can never print blank.
  const documentHeading =
    input.documentHeading.trim().slice(0, QUOTE_LIMITS.heading) || layout.heading;
  const greeting =
    input.greeting.trim().slice(0, QUOTE_LIMITS.greeting) ||
    quoteGreeting(contact?.first_name ?? null);
  const mainBody = input.mainBody.trim() || layout.body;
  const notes = input.notes.trim();
  const termsConditions = input.termsConditions.trim() || layout.terms;
  const siteAddress = input.siteAddress.trim().slice(0, QUOTE_LIMITS.siteAddress) || null;

  // `price_heading` names the columns the money sits in (`Cost / Transport`). It is
  // written once, at save, so the legacy column carries what the document printed.
  const priceHeading =
    quoteMoneyColumns(layout)
      .map((column) => column.heading)
      .filter((heading) => heading !== '')
      .join(' / ')
      .slice(0, QUOTE_LIMITS.name) || null;

  const amount = resolveQuoteAmount(input.amount, lines, layout);

  const customFields = await getActiveCustomFields('quote');
  const custom = normaliseCustomFieldValues(customFields, input.customValues ?? {});
  if (!custom.ok) return { ok: false, error: custom.error, field: custom.field };

  return {
    ok: true,
    value: {
      customer,
      contact,
      type,
      layout,
      quoteName,
      documentHeading,
      greeting,
      siteAddress,
      quoteDate,
      validUntil: validUntil === '' ? null : validUntil,
      status,
      amount,
      notes: notes === '' ? null : notes,
      priceHeading,
      mainBody,
      termsConditions,
      lines,
      customFields,
      customValues: custom.value,
    },
  };
}



/* --------------------------------------------------------------------------- *
 * Editing a quote, and reading its own activity trail
 *
 * A quote re-opens like any other record: /quotes/<id>/edit rebuilds the create form
 * from the stored row, and saving writes the header, then replaces the lines wholesale
 * (a stored line has no identity of its own — the legacy quotes kept them as printed
 * text). The number is the one thing a save never touches: the document a customer is
 * holding keeps its RM#### forever.
 *
 * Every save lands on the activity trail as one `QUOTE_UPDATED` summary row plus a
 * field-level row per changed header field, and the whole save — header, lines, trail —
 * is one transaction.
 * --------------------------------------------------------------------------- */

/**
 * A DATE column as the `yyyy-mm-dd` a date input needs, read in UTC so the stored day
 * cannot slip when the server is west of Greenwich (and so a driver handing back text is
 * handled too).
 */
function dateInputValue(value: Date | string | null | undefined): string {
  if (!value) return '';
  if (typeof value === 'string') return value.slice(0, 10);
  return value.toISOString().slice(0, 10);
}

/** The header as it is read back before a save, so the old and new can be diffed. */
type CurrentQuote = {
  id: string;
  quote_no: string | null;
  customer_id: string;
  customer_name: string;
  contact_id: string | null;
  contact_name: string | null;
  quote_type_id: string | null;
  type_code: string | null;
  type_name: string | null;
  type_layout: unknown;
  quote_name: string;
  document_heading: string | null;
  greeting: string | null;
  site_address: string | null;
  main_body: string | null;
  notes: string | null;
  terms_conditions: string | null;
  price_heading: string | null;
  quote_date: Date;
  valid_until: Date | null;
  status: string;
  amount: string | null;
  delete_requested_at: Date | null;
};

/** One stored `quote_items` row, before it is read through a layout. */
type StoredLine = {
  line_no: number;
  item_type: string;
  product_id: string | null;
  service_id: string | null;
  item_name: string | null;
  description: string | null;
  columns: unknown;
};

/** How a quote's own lines are read, for the edit form and for the diff before a save. */
const STORED_LINE_SELECT = `SELECT line_no, item_type, product_id, service_id, item_name,
        description, \`columns\`
   FROM quote_items
  WHERE quote_id = ?
  ORDER BY line_no ASC, id ASC`;

/** The stored layout of a quote read with its type's code, name and layout JSON. */
function storedLayout(row: {
  type_code: string | null;
  type_name: string | null;
  type_layout: unknown;
}): QuoteLayout {
  return quoteLayoutFromRow({ code: row.type_code, name: row.type_name, layout: row.type_layout });
}

/**
 * Reads stored lines back through a layout, using the same normaliser the write path
 * uses: unknown columns are dropped and values are trimmed, so a hand-edited
 * `quote_items` row cannot come back as something the type never printed.
 */
function readStoredLines(rows: StoredLine[], layout: QuoteLayout): QuoteLineValues[] {
  return rows
    .map((row) => {
      const cells = jsonColumn<{ texts?: Record<string, string>; money?: Record<string, unknown> }>(
        row.columns
      );
      return normaliseQuoteLine(
        {
          itemName: row.item_name ?? '',
          productId: row.product_id,
          serviceId: row.service_id,
          description: row.description ?? '',
          texts: cells?.texts,
          money: cells?.money,
        },
        layout
      );
    })
    .filter((line): line is QuoteLineValues => line !== null);
}


/** One changed header field, as the trail stores it: column, old value, new value. */
type QuoteFieldChange = { field: string; previous: string | null; next: string | null };

/**
 * The header fields a save can change, in the order the trail lists them. Values are
 * compared with blanks read as NULL, so a field cleared back to empty is not reported as
 * a change, and a change from NULL to blank is not reported either.
 *
 * The contact and the type are recorded by *name*: a trail row reading
 * `contact_id: 8f2c… → 3ab1…` would tell nobody anything.
 */
function diffQuoteHeader(current: CurrentQuote, next: ResolvedQuoteWrite): QuoteFieldChange[] {
  const changes: QuoteFieldChange[] = [];
  const add = (field: string, previous: string | null, value: string | null) => {
    if ((previous ?? '') !== (value ?? '')) changes.push({ field, previous, next: value });
  };

  add('quote_name', current.quote_name, next.quoteName);
  add('quote_type_id', current.type_name, next.type?.name ?? null);
  add('contact_id', current.contact_name, next.contact?.name ?? null);
  add('quote_date', dateInputValue(current.quote_date), next.quoteDate);
  add('valid_until', dateInputValue(current.valid_until) || null, next.validUntil);
  add('status', current.status, next.status);
  add('amount', current.amount, next.amount);
  add('document_heading', current.document_heading, next.documentHeading);
  add('greeting', current.greeting, next.greeting);
  add('site_address', current.site_address, next.siteAddress);
  add('main_body', current.main_body, next.mainBody);
  add('notes', current.notes, next.notes);
  add('terms_conditions', current.terms_conditions, next.termsConditions);

  return changes;
}

/**
 * Everything the edit screen opens with: the stored header, the quote's own type and the
 * lines as the create form would have sent them.
 *
 * A quote marked for deletion reads as missing while it waits for a decision, exactly
 * like the screen it would open on. The picker's opening state — the customer's contacts
 * and site address — comes from `getQuoteCustomerContext`, so the edit form resolves the
 * account the same way the create form does.
 */
export async function getQuoteForEdit(quoteId: string): Promise<QuoteEditData | null> {
  const user = await verifySession();
  const scope = customerScopeOf(user);

  const id = quoteId.trim();
  if (id === '') return null;

  const quote = await queryOne<{
    id: string;
    quote_no: string | null;
    customer_id: string;
    customer_name: string;
    customer_account_no: string;
    contact_id: string | null;
    quote_type_id: string | null;
    type_code: string | null;
    type_name: string | null;
    type_layout: unknown;
    owner_name: string | null;
    owner_email: string | null;
    quote_name: string;
    document_heading: string | null;
    greeting: string | null;
    site_address: string | null;
    main_body: string | null;
    notes: string | null;
    terms_conditions: string | null;
    quote_date: Date;
    valid_until: Date | null;
    status: string;
    amount: string | null;
  }>(
    `SELECT q.id, q.quote_no, q.customer_id, cu.name AS customer_name, q.contact_id,
            q.quote_type_id, q.quote_name, q.document_heading, q.greeting, q.site_address,
            q.main_body, q.notes, q.terms_conditions, q.quote_date, q.valid_until, q.status,
            q.amount,
            cu.account_no AS customer_account_no,
            qt.code   AS type_code,
            qt.name   AS type_name,
            qt.layout AS type_layout,
            owner.name  AS owner_name,
            owner.email AS owner_email
       FROM quotes q
       JOIN customers cu ON cu.id = q.customer_id
       LEFT JOIN quote_types qt ON qt.id = q.quote_type_id
       LEFT JOIN users owner ON owner.id = q.created_by
      WHERE q.id = ? AND q.delete_requested_at IS NULL${scope ? ` AND ${scope.sql}` : ''}
      LIMIT 1`,
    [id, ...(scope?.params ?? [])]
  );
  if (!quote) return null;

  const layout = storedLayout(quote);
  const lines = readStoredLines(await queryRows<StoredLine>(STORED_LINE_SELECT, [quote.id]), layout);

  return {
    id: quote.id,
    quote_no: quote.quote_no,
    customerId: quote.customer_id,
    customerName: quote.customer_name,
    customerAccountNo: quote.customer_account_no,
    owner:
      quote.owner_name === null ? null : { name: quote.owner_name, email: quote.owner_email },
    type:
      quote.quote_type_id === null
        ? null
        : {
            id: quote.quote_type_id,
            code: quote.type_code ?? '',
            name: quote.type_name ?? 'Quote',
            layout,
          },
    contactId: quote.contact_id,
    quoteName: quote.quote_name,
    documentHeading: quote.document_heading,
    greeting: quote.greeting,
    mainBody: quote.main_body,
    notes: quote.notes,
    termsConditions: quote.terms_conditions,
    siteAddress: quote.site_address,
    quoteDate: dateInputValue(quote.quote_date),
    validUntil: dateInputValue(quote.valid_until),
    status: quote.status,
    amount: quote.amount ?? '',
    lines,
  };
}


/**
 * Saves an edited quote: the header, then its lines, then one trail row per change.
 *
 * The number is never rewritten — `quote_no` is the document's identity, and a quote
 * that has been sent keeps the number the customer is holding. The row is locked and the
 * old lines are read before anything changes, so the diff the trail describes is exact.
 *
 * A save is one `QUOTE_UPDATED` row per changed header field plus a summary row that heads
 * the quote's own history; a quote that has changed hands adds a `QUOTE_MOVED` row on
 * *both* accounts, so neither side loses sight of it.
 */
export async function updateQuote(
  quoteId: string,
  input: QuoteInput
): Promise<QuoteUpdateResult> {
  const actor = await verifySession();

  const id = quoteId.trim();
  if (id === '') return { ok: false, error: 'That quote no longer exists.' };

  // The quote's present customer and the customer it is being saved against both have
  // to be visible, or a narrowed account could move a hidden quote into its own list.
  const scope = customerScopeOf(actor);
  const [visible] = await visibleQuoteIds(actor, [id]);
  if (!visible) return { ok: false, error: 'That quote no longer exists — it may have been deleted.' };

  // The same checks the create path runs: a save accepts nothing a create would refuse.
  const resolved = await resolveQuoteWrite(input, scope);
  if (!resolved.ok) return resolved;
  const write = resolved.value;
  // Read before the save, so the quote's own trail can say what each field held.
  const previousCustom =
    write.customFields.length > 0 ? await readCustomFieldValues('quote', id) : {};

  try {
    return await withTransaction(async (connection): Promise<QuoteUpdateResult> => {
      const current = await queryOneOn<CurrentQuote>(
        connection,
        `SELECT q.id, q.quote_no, q.customer_id, cu.name AS customer_name, q.contact_id,
                CASE WHEN ct.id IS NULL THEN NULL
                     ELSE CONCAT_WS(' ', ct.first_name, ct.last_name) END AS contact_name,
                q.quote_type_id, qt.code AS type_code, qt.name AS type_name, qt.layout AS type_layout,
                q.quote_name, q.document_heading, q.greeting, q.site_address, q.main_body, q.notes,
                q.terms_conditions, q.price_heading, q.quote_date, q.valid_until, q.status, q.amount,
                q.delete_requested_at
           FROM quotes q
           JOIN customers cu ON cu.id = q.customer_id
           LEFT JOIN contacts ct ON ct.id = q.contact_id
           LEFT JOIN quote_types qt ON qt.id = q.quote_type_id
          WHERE q.id = ?
          LIMIT 1
          FOR UPDATE`,
        [id]
      );
      if (!current) {
        return { ok: false, error: 'That quote no longer exists — it may have been deleted.' };
      }
      if (current.delete_requested_at) {
        return {
          ok: false,
          error: 'This quote is marked for deletion — it cannot be edited until that is decided.',
        };
      }

      // Read before the lines are replaced, so the trail can say what went.
      const previousLines = readStoredLines(
        await queryRowsOn<StoredLine>(connection, STORED_LINE_SELECT, [id]),
        storedLayout(current)
      );

      await runOn(
        connection,
        `UPDATE quotes
            SET customer_id = ?, contact_id = ?, quote_type_id = ?, quote_name = ?,
                document_heading = ?, greeting = ?, site_address = ?, quote_date = ?,
                valid_until = ?, status = ?, amount = ?, notes = ?, price_heading = ?,
                main_body = ?, terms_conditions = ?, modified_by = ?
          WHERE id = ?`,
        [
          write.customer.id,
          write.contact?.id ?? null,
          write.type?.id ?? null,
          write.quoteName,
          write.documentHeading,
          write.greeting,
          write.siteAddress,
          write.quoteDate,
          write.validUntil,
          write.status,
          write.amount,
          write.notes,
          write.priceHeading,
          write.mainBody,
          write.termsConditions,
          actor.id,
          id,
        ]
      );

      // A stored line has no identity of its own, so the lines are replaced in one insert.
      await runOn(connection, 'DELETE FROM quote_items WHERE quote_id = ?', [id]);
      await insertQuoteLines(connection, id, write.lines);
      await writeCustomFieldValues(connection, 'quote', id, write.customFields, write.customValues, actor.id);


      const label = current.quote_no ?? current.quote_name;
      const moved = write.customer.id !== current.customer_id;

      if (moved) {
        // Both accounts keep a note: the trail is per customer, so a hand-over has to be
        // visible from either side of it.
        await logQuoteActivityOn(connection, {
          customerId: current.customer_id,
          action: 'QUOTE_MOVED',
          entityId: id,
          description: `${label} moved to ${write.customer.name} by ${actor.name}`,
          actorId: actor.id,
        });
        await logQuoteActivityOn(connection, {
          customerId: write.customer.id,
          action: 'QUOTE_MOVED',
          entityId: id,
          description: `${label} moved from ${current.customer_name} by ${actor.name}`,
          actorId: actor.id,
        });
      }

      // The field rows belong to the quote, so they are written on the account it now
      // belongs to — a move does not lose what else the save changed.
      for (const change of diffQuoteHeader(current, write)) {
        await logQuoteFieldChangeOn(connection, {
          customerId: write.customer.id,
          entityId: id,
          fieldName: change.field,
          previous: change.previous,
          next: change.next,
          actorId: actor.id,
        });
      }

      for (const field of write.customFields) {
        const previous = describeCustomFieldValue(field, previousCustom[field.key]);
        const next = describeCustomFieldValue(field, write.customValues[field.key]);
        if (previous === next) continue;

        await logQuoteFieldChangeOn(connection, {
          customerId: write.customer.id,
          entityId: id,
          fieldName: `cf_${field.key}`,
          previous: previous === '' ? null : previous,
          next: next === '' ? null : next,
          actorId: actor.id,
        });
      }

      // One row for the lines as a whole: they are replaced, not edited line by line.
      if (JSON.stringify(previousLines) !== JSON.stringify(write.lines)) {
        await logQuoteActivityOn(connection, {
          customerId: write.customer.id,
          action: 'QUOTE_UPDATED',
          entityId: id,
          description:
            `Line items changed (${previousLines.length} → ${write.lines.length}) ` +
            `by ${actor.name}`,
          actorId: actor.id,
        });
      }

      // Written last, so it heads the quote's own trail: one row describing the save.
      await logQuoteActivityOn(connection, {
        customerId: write.customer.id,
        action: 'QUOTE_UPDATED',
        entityId: id,
        description: `${label} updated by ${actor.name}`,
        actorId: actor.id,
      });

      return {
        ok: true,
        id,
        quoteNo: current.quote_no ?? '',
        customerIds: moved ? [current.customer_id, write.customer.id] : [write.customer.id],
      };
    });
  } catch (error) {
    console.error('[quotes] updateQuote failed', error);
    return { ok: false, error: 'Could not save the quote. Please try again.' };
  }
}


/** The one predicate that picks a quote's own rows out of the activity trail. */
const QUOTE_ACTIVITY_WHERE = "ca.entity_type = 'QUOTE' AND ca.entity_id = ?";

/** How many updates a quote's trail holds — the badge on the record page's tabs. */
export async function countQuoteActivity(quoteId: string): Promise<number> {
  await verifySession();

  const id = quoteId.trim();
  if (id === '') return 0;

  const row = await queryOne<{ total: number }>(
    `SELECT COUNT(*) AS total FROM customer_activity ca WHERE ${QUOTE_ACTIVITY_WHERE}`,
    [id]
  );

  return Number(row?.total ?? 0);
}

/**
 * A quote's own edit history, newest first: its creation, every save, and every field
 * those saves changed.
 *
 * These are the same rows the customer's Updates tab reads — told apart by
 * `entity_type = 'QUOTE'` and the quote's id — so the field-level detail lives with the
 * quote and the customer's tab only carries the summary of each save.
 */
export async function getQuoteActivity(
  quoteId: string,
  options: { page?: number; pageSize?: number } = {}
): Promise<PagedResult<ActivityRow>> {
  await verifySession();

  const id = quoteId.trim();
  const pageSize = options.pageSize ?? 20;
  if (id === '') return { rows: [], total: 0, page: 1, pageCount: 1 };

  const totalRow = await queryOne<{ total: number }>(
    `SELECT COUNT(*) AS total FROM customer_activity ca WHERE ${QUOTE_ACTIVITY_WHERE}`,
    [id]
  );
  const total = Number(totalRow?.total ?? 0);
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, options.page ?? 1), pageCount);

  const rows = await queryRows<ActivityRow>(
    `SELECT ca.id, ca.action, ca.entity_type, ca.entity_id, ca.field_name, ca.old_value, ca.new_value,
            ca.description, ca.created_at, u.name AS actor_name
       FROM customer_activity ca
       LEFT JOIN users u ON u.id = ca.actor_id
      WHERE ${QUOTE_ACTIVITY_WHERE}
      ORDER BY ca.created_at DESC, ca.id DESC
      LIMIT ? OFFSET ?`,
    [id, pageSize, (page - 1) * pageSize]
  );

  return { rows, total, page, pageCount };
}

