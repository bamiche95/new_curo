/**
 * The report builder's read queries and its saved reports.
 *
 * Every export re-verifies the session and re-checks the report against the field
 * registry for the current user's role, so a hand-made state (or a stale saved one
 * that names a column the user may no longer see) can never widen what comes back.
 *
 * The SQL itself lives in `lib/report-sql.ts`, and the state in `lib/report-query.ts`;
 * this module is only the part that touches the database.
 */
import 'server-only';

import { v4 as uuidv4 } from 'uuid';

import { getCurrentUser, verifySession } from '@/lib/auth/dal';
import { customerScopeOf } from '@/lib/customer-scope';
import { listAllCustomFields } from '@/lib/data/custom-fields';
import { getLookupOptions } from '@/lib/data/customers';
import { getQuoteLookupOptions } from '@/lib/data/quotes';
import type { PagedResult, SavedReportRow } from '@/lib/data/types';
import { queryOne, queryRows, run } from '@/lib/db';
import { customReportFields } from '@/lib/report-custom-fields';
import {
  staticLookupOptions,
  type ReportExtraFields,
  type ReportLookupKey,
  type ReportOption,
} from '@/lib/report-fields';
import {
  MAX_EXPORT_ROWS,
  restrictReportState,
  stateToSavedReportConfig,
  type ReportQueryState,
} from '@/lib/report-query';
import { buildReport, type ReportColumn } from '@/lib/report-sql';

/** The choices behind every picklist filter, keyed by the field's `lookup`. */
export type ReportLookups = Record<ReportLookupKey, ReportOption[]>;

/** A page of a report, plus the columns that page is made of. */
export type ReportResult = PagedResult<Record<string, unknown>> & {
  columns: ReportColumn[];
  /** The group keys a banded report prints once above each band (empty otherwise). */
  bands: string[];
};

/** A whole report for CSV/print, capped, with the true number of matching rows. */
export type ReportExport = {
  columns: ReportColumn[];
  /** The group keys a banded report prints once above each band (empty otherwise). */
  bands: string[];
  rows: Record<string, unknown>[];
  /** How many rows the report matches in total — may exceed `rows.length`. */
  total: number;
  /** True when the report was longer than `MAX_EXPORT_ROWS`. */
  truncated: boolean;
};

/**
 * The lookups the builder's picklists are filled from.
 *
 * Reuses the customers' and quotes' own lookup queries, so a status renamed in
 * Settings appears in a report filter at the same moment it appears in the table.
 */
export async function getReportLookups(): Promise<ReportLookups> {
  await verifySession();

  const [customers, quotes] = await Promise.all([getLookupOptions(), getQuoteLookupOptions()]);
  const plain = (option: { id: string; name: string; colour?: string | null }): ReportOption => ({
    id: option.id,
    name: option.name,
    colour: option.colour ?? null,
  });

  return {
    customerStatuses: customers.statuses.map(plain),
    industries: customers.industries.map(plain),
    owners: customers.owners.map((owner) => ({ ...plain(owner), kind: owner.kind })),
    quoteTypes: quotes.types.map(plain),
    quoteStatuses: staticLookupOptions('quoteStatuses') ?? [],
  };
}

/**
 * The rows keyed by field key instead of by position.
 *
 * The builder's SQL aliases its columns `c0`, `c1`, … so that a column key — which
 * contains dots and colons — never has to be a SQL identifier. This maps them back,
 * in the same order the columns were built, so the table, the CSV and the printout
 * can all read `row['quote.amount']`.
 */
function keyRows(
  columns: ReportColumn[],
  rows: Record<string, unknown>[]
): Record<string, unknown>[] {
  return rows.map((row) => {
    const keyed: Record<string, unknown> = {};
    columns.forEach((column, index) => {
      keyed[column.key] = row[`c${index}`] ?? null;
    });
    return keyed;
  });
}

/**
 * The administrator-defined fields this request may report on.
 *
 * Read once per request (the definitions are memoised) and handed to `parseReportQuery`
 * so a link carrying a `cf_` column, filter, group or sort keeps it through the parse,
 * exactly like a registry column. The result is serialisable, so the builder receives
 * the same descriptors the SQL generator used.
 */
export async function getReportCustomFields(): Promise<ReportExtraFields> {
  return customReportFields(await listAllCustomFields());
}

/** One page of a report. */
export async function runReport(state: ReportQueryState): Promise<ReportResult> {
  const user = await verifySession();
  // The page that parsed the URL already resolved these; the export route may not have,
  // so they are read here as well. `React.cache` makes the second read free.
  const extras = state.extras ?? (await getReportCustomFields());
  const safe = restrictReportState({ ...state, extras }, user.isAdmin, extras);
  const built = buildReport(safe, { isAdmin: user.isAdmin, scope: customerScopeOf(user) });

  const totalRow = await queryOne<{ total: number }>(built.totalSql, built.params);
  const total = Number(totalRow?.total ?? 0);
  const pageCount = Math.max(1, Math.ceil(total / safe.size));
  // A stale link can ask for a page that no longer exists (rows were deleted since).
  const page = Math.min(Math.max(1, safe.page), pageCount);

  const rows = await queryRows<Record<string, unknown>>(
    `${built.rowsSql}\n    LIMIT ? OFFSET ?`,
    [...built.params, safe.size, (page - 1) * safe.size]
  );

  return {
    columns: built.columns,
    bands: built.bands,
    rows: keyRows(built.columns, rows),
    total,
    page,
    pageCount,
  };
}

/**
 * A whole report, for the CSV download and the printable page.
 *
 * Capped at `MAX_EXPORT_ROWS`, with one extra row fetched purely to notice that the
 * report was longer — a report is not a database dump, so an enormous one is
 * truncated and *says so* rather than quietly ending.
 */
export async function runReportExport(state: ReportQueryState): Promise<ReportExport> {
  const user = await verifySession();
  const extras = state.extras ?? (await getReportCustomFields());
  const safe = restrictReportState({ ...state, extras }, user.isAdmin, extras);
  const built = buildReport(safe, { isAdmin: user.isAdmin, scope: customerScopeOf(user) });

  const [rows, countRow] = await Promise.all([
    queryRows<Record<string, unknown>>(`${built.rowsSql}\n    LIMIT ?`, [
      ...built.params,
      MAX_EXPORT_ROWS + 1,
    ]),
    queryOne<{ total: number }>(built.totalSql, built.params),
  ]);

  const truncated = rows.length > MAX_EXPORT_ROWS;
  const limited = truncated ? rows.slice(0, MAX_EXPORT_ROWS) : rows;

  return {
    columns: built.columns,
    bands: built.bands,
    rows: keyRows(built.columns, limited),
    total: Number(countRow?.total ?? limited.length),
    truncated,
  };
}


/* --------------------------------------------------------------- saved reports */

type RawSavedReportRow = {
  id: string;
  name: string;
  entity: string;
  is_default: number;
  config: unknown;
  updated_at: Date;
};

const SAVED_REPORT_SELECT = `SELECT id, name, entity, is_default, config, updated_at
       FROM user_saved_reports`;

/**
 * A stored config arrives as JSON: `mysql2` parses a JSON column for us, but the string
 * form is accepted too, so a value written by an older client still loads.
 */
function toSavedReport(row: RawSavedReportRow): SavedReportRow {
  let config: unknown = row.config;
  if (typeof config === 'string') {
    try {
      config = JSON.parse(config);
    } catch {
      config = null;
    }
  }

  return {
    id: row.id,
    name: row.name,
    entity: row.entity,
    is_default: row.is_default,
    config: config ?? {},
    updated_at: row.updated_at,
  };
}

async function requireUserId(): Promise<string> {
  const user = await getCurrentUser();
  if (!user) throw new Error('Not authenticated');
  return user.id;
}

/** The signed-in user's saved reports, their default first. */
export async function listSavedReports(): Promise<SavedReportRow[]> {
  const userId = await requireUserId();
  const rows = await queryRows<RawSavedReportRow>(
    `${SAVED_REPORT_SELECT}
      WHERE user_id = ?
      ORDER BY is_default DESC, name ASC`,
    [userId]
  );
  return rows.map(toSavedReport);
}

export async function getSavedReport(id: string): Promise<SavedReportRow | null> {
  const userId = await requireUserId();
  const row = await queryOne<RawSavedReportRow>(
    `${SAVED_REPORT_SELECT}
      WHERE id = ? AND user_id = ?
      LIMIT 1`,
    [id, userId]
  );
  return row ? toSavedReport(row) : null;
}

export async function getDefaultSavedReport(): Promise<SavedReportRow | null> {
  const userId = await requireUserId();
  const row = await queryOne<RawSavedReportRow>(
    `${SAVED_REPORT_SELECT}
      WHERE user_id = ? AND is_default = 1
      LIMIT 1`,
    [userId]
  );
  return row ? toSavedReport(row) : null;
}


/** Creates, updates or (by reusing a name) overwrites a saved report. Returns its id. */
export async function saveSavedReport(input: {
  id?: string | null;
  name: string;
  state: ReportQueryState;
}): Promise<string> {
  const userId = await requireUserId();
  const name = input.name.trim();

  if (!name) throw new Error('A report name is required.');
  if (name.length > 100) throw new Error('Report names are limited to 100 characters.');

  // The column is still called `entity` — it is the module a saved report is filed
  // under, and the table predates the word "module".
  const sourceKey = input.state.base;
  const config = JSON.stringify(stateToSavedReportConfig(input.state));

  if (input.id) {
    const result = await run(
      `UPDATE user_saved_reports
          SET name = ?, config = ?
        WHERE id = ? AND user_id = ? AND entity = ?`,
      [name, config, input.id, userId, sourceKey]
    );
    if (result.affectedRows > 0) return input.id;
  }

  await run(
    `INSERT INTO user_saved_reports (id, user_id, entity, name, config, is_default)
     VALUES (?, ?, ?, ?, ?, 0)
     ON DUPLICATE KEY UPDATE config = VALUES(config)`,
    [uuidv4(), userId, sourceKey, name, config]
  );

  const row = await queryOne<{ id: string }>(
    'SELECT id FROM user_saved_reports WHERE user_id = ? AND entity = ? AND name = ? LIMIT 1',
    [userId, sourceKey, name]
  );

  if (!row) throw new Error('Could not save the report.');
  return row.id;
}

export async function deleteSavedReport(id: string): Promise<boolean> {
  const userId = await requireUserId();
  const result = await run('DELETE FROM user_saved_reports WHERE id = ? AND user_id = ?', [
    id,
    userId,
  ]);
  return result.affectedRows > 0;
}

/** Marks one report as the user's landing report (clearing the flag on the others). */
export async function makeDefaultSavedReport(id: string): Promise<boolean> {
  const userId = await requireUserId();

  await run('UPDATE user_saved_reports SET is_default = 0 WHERE user_id = ?', [userId]);

  const updated = await run(
    'UPDATE user_saved_reports SET is_default = 1 WHERE id = ? AND user_id = ?',
    [id, userId]
  );

  return updated.affectedRows > 0;
}

