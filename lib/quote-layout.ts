/**
 * The quote document's layout registry.
 *
 * A quote type decides two things: which columns its line-item table prints, and
 * the standard text the document starts from. The legacy quotes made this obvious
 * — the same template printed three different tables:
 *
 *   Waste quotes      Bin size | Cost | Transport
 *   Hazardous quotes  Price PMT | Transport
 *   Metal quotes      Bin size | Transport | Revenue PMT
 *
 * Every layout also prints the two fixed leading columns (the catalogue item and a
 * free description). The legacy PDFs left their heading cells empty; here the printed
 * table falls back to the column's own label whenever a layout gives it no heading, so
 * those two columns print `Item` and `Description` (see `quoteColumnHeading`).
 *
 * The text below is the verbatim wording of the legacy documents (RM2135, RM2137,
 * RM2141, RM2147). It is a *default*: the create form shows every block in an
 * editable textarea with a "Reset to template" link, and the quote row stores what
 * was actually sent, so editing the wording here never rewrites a saved quote.
 *
 * There are no server-only imports in this file: the create form (client) and the
 * print view (server) both read the same registry.
 */

/** A money cell: the amount as typed, plus the qualifier printed after it. */
export type QuoteMoneyCell = {
  /** Free-form, e.g. `£189.00`. Kept as typed — the legacy quotes never stored a number. */
  amount: string;
  /** Printed after the amount, e.g. `per tonne disposal (min 3T)`. */
  note: string;
};

export type QuoteCellKind = 'ITEM' | 'DESCRIPTION' | 'TEXT' | 'MONEY';

export type QuoteLineColumn = {
  /** Stable key: `quote_items.columns` stores the cells under it. */
  key: string;
  /** The editor's field label. */
  label: string;
  kind: QuoteCellKind;
  /**
   * What the printed table prints above the column. A layout that leaves it blank gets
   * the column's `label` printed instead — see `quoteColumnHeading`; the two fixed
   * leading columns rely on that.
   */
  heading: string;
  /** Printed (and used as the editor's) column width, as a CSS percentage. */
  width: string;
  /**
   * For money columns: the catalogue fields to try, in order, when a catalogue item
   * is picked. The first value that reads as money wins. Only money columns
   * prefill — the legacy PDFs' text cells are hand-written.
   */
  catalogueAmountFields?: string[];
};

/** One line as the form holds it and as it is stored on `quote_items.columns`. */
export type QuoteLineValues = {
  /** Printed cell 1: the catalogue item's name, or the typed name for a free line. */
  itemName: string;
  itemType: 'PRODUCT' | 'SERVICE' | 'FREE';
  productId: string | null;
  serviceId: string | null;
  /** Printed cell 2: the free description (multi-line on the PDFs). */
  description: string;
  /** `TEXT` cells by column key. */
  texts: Record<string, string>;
  /** `MONEY` cells by column key. */
  money: Record<string, QuoteMoneyCell>;
};

/** A resolved layout: what the editor renders and what the document prints. */
export type QuoteLayout = {
  /** The registry key this layout came from (`WASTE_QUOTES` and friends). */
  key: string;
  /** The default document heading, e.g. `General Waste Quotation`. */
  heading: string;
  columns: QuoteLineColumn[];
  /** The paragraph under the greeting. */
  body: string;
  /** The de-murrage note printed under the table. */
  note: string;
  /** The Terms & Conditions block (blank lines separate its paragraphs). */
  terms: string;
};

/** The letterhead on every quote. Taken from the legacy PDFs. */
export const QUOTE_COMPANY = {
  strapline: 'SCRAP METAL, WASTE MANAGEMENT & REPORTING',
  website: 'www.recyclingmanagement.com',
  email: 'info@recman.com',
  phone: '(0121) 328 5000',
  registeredAddress: '106-116 Aston Church Road, Nechells, Birmingham, England, B7 5RX',
  companyNo: '5572758',
  vatNo: '871 420 635',
} as const;

export const QUOTE_TERMS_HEADING = 'Terms & Conditions';
/** `We are pleased to offer the following quotation, prices valid for 30 days`. */
export const QUOTE_BODY_DEFAULT =
  'We are pleased to offer the following quotation, prices valid for 30 days';

/** `De-murrage not included, charged at £85 per hour after 45 minutes on site.` */
export const QUOTE_NOTE_DEFAULT =
  'De-murrage not included, charged at £85 per hour after 45 minutes on site.';

/** The opening paragraph of the Terms & Conditions, common to all three layouts. */
const TERMS_INTRO =
  '* Charges for processing the waste have been assessed on the basis of information and/or samples supplied by the Customer. Any deviation in respect of chemical or physical composition between the envisaged and actual composition of the waste may affect the quoted price. Wherever possible any such amendment will be negotiated prior to disposal. RML must be notified of any change in circumstances which may alter the waste in any way compared with the original sample provided for the purposes of assessment and quotation.';

/** Printed on hazardous quotes only. */
const TERMS_HAZARDOUS =
  "Hazardous waste loads - under the terms of the Environmental Protection Act 1990 it is the waste producer's responsibility to ensure that all drums are securely sealed and in a safe condition for transportation and to ensure that all labels indicating their previous contents are removed or obliterated, all drums must be marked to indicate their current contents.";

/** The closing paragraph of the Terms & Conditions, common to all three layouts. */
const TERMS_OUTRO =
  'All quotations are based on current market prices and can be subject to change dependent on analysis. RML operate on a Service Level Agreement basis. If you are unsure or have any questions regarding the above, please do not hesitate to get in touch\n\nFull Terms & Conditions are available on our website at www.recyclingmanagement.com';

/** Cell 1 of every line: the item, headed by its label (`Item`) rather than a heading of its own. */
const ITEM_COLUMN: QuoteLineColumn = {
  key: 'item',
  label: 'Item',
  kind: 'ITEM',
  heading: '',
  width: '16%',
};

/** Cell 2 of every line: the free description, headed by its label rather than a heading of its own. */
const DESCRIPTION_COLUMN: QuoteLineColumn = {
  key: 'description',
  label: 'Description',
  kind: 'DESCRIPTION',
  heading: '',
  width: '34%',
};

const BIN_SIZE_COLUMN: QuoteLineColumn = {
  key: 'bin_size',
  label: 'Bin size',
  kind: 'TEXT',
  heading: 'Bin size',
  width: '12%',
};

const COST_COLUMN: QuoteLineColumn = {
  key: 'cost',
  label: 'Cost',
  kind: 'MONEY',
  heading: 'Cost',
  width: '19%',
  catalogueAmountFields: ['charge', 'disposal_charge_per_tonne', 'trans_and_service_charges'],
};

const TRANSPORT_COLUMN: QuoteLineColumn = {
  key: 'transport',
  label: 'Transport',
  kind: 'MONEY',
  heading: 'Transport',
  width: '19%',
  catalogueAmountFields: ['transport'],
};

const PRICE_PMT_COLUMN: QuoteLineColumn = {
  key: 'price_pmt',
  label: 'Price PMT',
  kind: 'MONEY',
  heading: 'Price PMT',
  width: '19%',
  catalogueAmountFields: ['disposal_charge_per_tonne', 'charge'],
};

const REVENUE_PMT_COLUMN: QuoteLineColumn = {
  key: 'revenue_pmt',
  label: 'Revenue PMT',
  kind: 'MONEY',
  heading: 'Revenue PMT',
  width: '19%',
  catalogueAmountFields: ['rebate', 'charge'],
};

/**
 * The layouts, keyed by `quote_types.code`. The codes are the seeded lookup values
 * (see `scripts/seed-lookups.mjs`), so a type renamed on a screen keeps its layout.
 */
const LAYOUTS: Record<string, QuoteLayout> = {
  WASTE_QUOTES: {
    key: 'WASTE_QUOTES',
    heading: 'General Waste Quotation',
    columns: [ITEM_COLUMN, DESCRIPTION_COLUMN, BIN_SIZE_COLUMN, COST_COLUMN, TRANSPORT_COLUMN],
    body: QUOTE_BODY_DEFAULT,
    note: QUOTE_NOTE_DEFAULT,
    terms: `${TERMS_INTRO}\n\n${TERMS_OUTRO}`,
  },
  HAZARDOUS_QUOTE: {
    key: 'HAZARDOUS_QUOTE',
    heading: 'Hazardous Waste Quotation',
    columns: [ITEM_COLUMN, DESCRIPTION_COLUMN, PRICE_PMT_COLUMN, TRANSPORT_COLUMN],
    body: QUOTE_BODY_DEFAULT,
    note: QUOTE_NOTE_DEFAULT,
    terms: `${TERMS_INTRO}\n\n${TERMS_HAZARDOUS}\n\n${TERMS_OUTRO}`,
  },
  METAL_QUOTE: {
    key: 'METAL_QUOTE',
    heading: 'Scrap Metals Quotation',
    columns: [ITEM_COLUMN, DESCRIPTION_COLUMN, BIN_SIZE_COLUMN, TRANSPORT_COLUMN, REVENUE_PMT_COLUMN],
    body: QUOTE_BODY_DEFAULT,
    note: QUOTE_NOTE_DEFAULT,
    terms: `${TERMS_INTRO}\n\n${TERMS_OUTRO}`,
  },
};

/** Used for a quote type the registry has never heard of (and for a missing one). */
export const FALLBACK_QUOTE_LAYOUT: QuoteLayout = {
  key: 'GENERIC',
  heading: 'Quotation',
  columns: [ITEM_COLUMN, DESCRIPTION_COLUMN, COST_COLUMN, TRANSPORT_COLUMN],
  body: QUOTE_BODY_DEFAULT,
  note: QUOTE_NOTE_DEFAULT,
  terms: `${TERMS_INTRO}\n\n${TERMS_OUTRO}`,
};

/** A quote type as the create form and the document need it. */
export type QuoteLayoutSource = {
  code: string | null;
  name: string | null;
};

/** Guesses a layout from a type's name when its code is not one we know. */
function layoutFromName(name: string): QuoteLayout | null {
  const lower = name.toLowerCase();
  if (lower.includes('hazard')) return LAYOUTS.HAZARDOUS_QUOTE;
  if (lower.includes('metal') || lower.includes('scrap')) return LAYOUTS.METAL_QUOTE;
  if (lower.includes('waste')) return LAYOUTS.WASTE_QUOTES;
  return null;
}

/**
 * The layout for a quote type. A code the registry knows wins, then the type's
 * name, then the generic fallback — so a new type still produces a usable quote.
 */
export function quoteLayout(type: QuoteLayoutSource | null | undefined): QuoteLayout {
  if (!type) return FALLBACK_QUOTE_LAYOUT;
  const byCode = type.code ? LAYOUTS[type.code.trim().toUpperCase()] : undefined;
  if (byCode) return byCode;
  return (type.name ? layoutFromName(type.name) : null) ?? FALLBACK_QUOTE_LAYOUT;
}

/** Every layout the registry ships, keyed by code. */
export const QUOTE_LAYOUTS = LAYOUTS;

/** The two columns every layout prints first, in order. */
export const FIXED_QUOTE_COLUMNS: QuoteLineColumn[] = [ITEM_COLUMN, DESCRIPTION_COLUMN];

/** The text columns of a layout (the ones whose cell is a plain string). */
export function quoteTextColumns(layout: QuoteLayout): QuoteLineColumn[] {
  return layout.columns.filter((column) => column.kind === 'TEXT');
}

/** The money columns of a layout. */
export function quoteMoneyColumns(layout: QuoteLayout): QuoteLineColumn[] {
  return layout.columns.filter((column) => column.kind === 'MONEY');
}

/** A blank line for the editor's "+ Add row". */
export function emptyQuoteLine(): QuoteLineValues {
  return {
    itemName: '',
    itemType: 'FREE',
    productId: null,
    serviceId: null,
    description: '',
    texts: {},
    money: {},
  };
}

/**
 * Parses an amount for the running total the create form shows.
 *
 * The money cells are free text (`£189.00 per tonne disposal (min 3T)`), so this
 * reads the first number it finds and ignores everything around it. It is only ever
 * a hint — the amount stored on the quote is what the user types in the amount box.
 */
export function quoteAmountValue(amount: string | null | undefined): number | null {
  if (!amount) return null;
  const match = /-?\d[\d,]*(?:\.\d+)?/.exec(amount);
  if (!match) return null;
  const value = Number(match[0].replace(/,/g, ''));
  return Number.isFinite(value) ? value : null;
}

/** Prints a money cell the way the legacy document does: `£12.00 ADR driver`. */
export function quoteMoneyText(cell: QuoteMoneyCell | undefined): string {
  if (!cell) return '';
  const amount = cell.amount.trim();
  const note = cell.note.trim();
  if (!amount) return note;
  return note ? `${amount} ${note}` : amount;
}

/** The cells a printed line shows, whatever kind of column is asked for. */
export type QuotePrintableLine = Pick<QuoteLineValues, 'itemName' | 'description' | 'texts' | 'money'>;

/**
 * The words the printed table puts above a column.
 *
 * A layout is allowed to leave a heading blank — the two fixed leading columns do,
 * because the legacy PDFs printed nothing above them — and a stored
 * `quote_types.layout` override can carry a blank one too. Rather than printing an
 * empty heading cell, the table falls back to the editor's label, so those columns read
 * `Item` and `Description`.
 */
export function quoteColumnHeading(column: QuoteLineColumn): string {
  return column.heading.trim() || column.label;
}

/** What a line's cell prints, whatever kind of column it is. */
export function quoteCellText(line: QuotePrintableLine, column: QuoteLineColumn): string {
  switch (column.kind) {
    case 'ITEM':
      return line.itemName;
    case 'DESCRIPTION':
      return line.description;
    case 'TEXT':
      return line.texts[column.key] ?? '';
    case 'MONEY':
      return quoteMoneyText(line.money[column.key]);
    default:
      return '';
  }
}

/** The catalogue fields a money cell may be prefilled from, as both tables share them. */
export type CatalogueAmountSource = Record<string, string | null | undefined>;

/**
 * The amount a catalogue item suggests for a money column, or `null`.
 *
 * Catalogue money-ish fields are free text too (`£160.00 ADR driver`), so anything
 * that does not start with a digit or a currency symbol is ignored — that keeps
 * notes such as `included` out of a price cell.
 */
export function catalogueAmountFor(
  column: QuoteLineColumn,
  item: CatalogueAmountSource
): string | null {
  for (const field of column.catalogueAmountFields ?? []) {
    const value = item[field];
    if (!value) continue;
    const trimmed = String(value).trim();
    if (/^[-£$€]?\s*\d/.test(trimmed)) return trimmed;
  }
  return null;
}

/** Longest value stored in each free-text cell (the quote_items columns are varchar). */
export const QUOTE_CELL_LIMITS = {
  itemName: 255,
  description: 500,
  amount: 100,
  note: 255,
  text: 255,
} as const;

function cleanString(value: unknown, limit: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, limit);
}

function cleanMoneyCell(value: unknown): QuoteMoneyCell {
  const record = (value ?? {}) as Record<string, unknown>;
  return {
    amount: cleanString(record.amount, QUOTE_CELL_LIMITS.amount),
    note: cleanString(record.note, QUOTE_CELL_LIMITS.note),
  };
}

/**
 * Normalises one submitted line against a layout: unknown columns are dropped,
 * every value is trimmed and clipped, and an empty line is recognised so it can be
 * skipped. This is the only place form JSON becomes a line, so a hand-crafted
 * request cannot write anything the layout does not define.
 */
export function normaliseQuoteLine(value: unknown, layout: QuoteLayout): QuoteLineValues | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;

  const productId = cleanString(record.productId, 36) || null;
  const serviceId = cleanString(record.serviceId, 36) || null;
  const itemType: QuoteLineValues['itemType'] = productId ? 'PRODUCT' : serviceId ? 'SERVICE' : 'FREE';

  const texts: Record<string, string> = {};
  for (const column of quoteTextColumns(layout)) {
    const text = cleanString(
      (record.texts as Record<string, unknown> | undefined)?.[column.key],
      QUOTE_CELL_LIMITS.text
    );
    if (text) texts[column.key] = text;
  }

  const money: Record<string, QuoteMoneyCell> = {};
  for (const column of quoteMoneyColumns(layout)) {
    const cell = cleanMoneyCell((record.money as Record<string, unknown> | undefined)?.[column.key]);
    if (cell.amount || cell.note) money[column.key] = cell;
  }

  const line: QuoteLineValues = {
    itemName: cleanString(record.itemName, QUOTE_CELL_LIMITS.itemName),
    itemType,
    productId,
    serviceId,
    description: cleanString(record.description, QUOTE_CELL_LIMITS.description),
    texts,
    money,
  };

  const isEmpty =
    !line.itemName &&
    !line.description &&
    Object.keys(line.texts).length === 0 &&
    Object.keys(line.money).length === 0;
  return isEmpty ? null : line;
}



/** The greeting printed under the header, e.g. `Hello Joe,`. */
export function quoteGreeting(firstName: string | null | undefined): string {
  const name = (firstName ?? '').trim();
  return name ? `Hello ${name},` : 'Hello,';
}

const ALLOWED_KINDS: QuoteCellKind[] = ['ITEM', 'DESCRIPTION', 'TEXT', 'MONEY'];

/**
 * Reads a `quote_types.layout` JSON override, or `null` when it is missing or not
 * usable. A stored column with a duplicate key or an unknown kind is dropped; the
 * two fixed columns are restored if the override left them out, so a document can
 * never print without its item and description cells.
 */
function parseStoredLayout(value: unknown): QuoteLayout | null {
  const record = (typeof value === 'string' ? safeJson(value) : value) as
    | Record<string, unknown>
    | null
    | undefined;
  if (!record || typeof record !== 'object' || !Array.isArray(record.columns)) return null;

  const columns: QuoteLineColumn[] = [];
  for (const entry of record.columns) {
    if (!entry || typeof entry !== 'object') continue;
    const column = entry as Record<string, unknown>;
    const key = typeof column.key === 'string' ? column.key.trim() : '';
    const kind = typeof column.kind === 'string' ? column.kind.toUpperCase() : '';
    if (!key || !ALLOWED_KINDS.includes(kind as QuoteCellKind)) continue;
    if (columns.some((existing) => existing.key === key)) continue;

    const fallback = [...FIXED_QUOTE_COLUMNS, BIN_SIZE_COLUMN, COST_COLUMN, TRANSPORT_COLUMN].find(
      (known) => known.key === key
    );
    columns.push({
      key,
      label: typeof column.label === 'string' && column.label.trim() ? column.label.trim().slice(0, 60) : (fallback?.label ?? key),
      kind: kind as QuoteCellKind,
      heading:
        typeof column.heading === 'string' ? column.heading.slice(0, 60) : (fallback?.heading ?? ''),
      width: typeof column.width === 'string' && column.width ? column.width : (fallback?.width ?? '19%'),
      catalogueAmountFields: fallback?.catalogueAmountFields,
    });
  }

  if (columns.length === 0) return null;

  // The item and description cells lead every printed table, whatever the override says.
  const ordered = [
    ...FIXED_QUOTE_COLUMNS.filter((fixed) => !columns.some((column) => column.key === fixed.key)),
    ...columns,
  ];
  const text = (key: keyof QuoteLayout, fallback: string) =>
    typeof record[key] === 'string' && (record[key] as string).trim()
      ? (record[key] as string).trim()
      : fallback;

  return {
    key: typeof record.key === 'string' && record.key.trim() ? record.key.trim() : 'STORED',
    heading: text('heading', FALLBACK_QUOTE_LAYOUT.heading),
    columns: ordered,
    body: text('body', FALLBACK_QUOTE_LAYOUT.body),
    // Unlike the blocks above, an empty note is respected: a stored layout that
    // clears it means the document prints no note, not the registry's wording.
    note: typeof record.note === 'string' ? record.note.trim() : FALLBACK_QUOTE_LAYOUT.note,
    terms: text('terms', FALLBACK_QUOTE_LAYOUT.terms),
  };
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/**
 * The layout for a stored quote type: the registry (by code, then by name), then
 * the type's own `layout` JSON, then the generic fallback.
 */
export function quoteLayoutFromRow(row: {
  code?: string | null;
  name?: string | null;
  layout?: unknown;
}): QuoteLayout {
  const code = row.code ? row.code.trim().toUpperCase() : '';
  if (code && LAYOUTS[code]) return LAYOUTS[code];

  const named = row.name ? layoutFromName(row.name) : null;
  if (named) return named;

  return parseStoredLayout(row.layout) ?? FALLBACK_QUOTE_LAYOUT;
}

