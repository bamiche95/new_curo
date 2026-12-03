/**
 * Everything that reads or writes a customer document.
 *
 * A document is one row in `documents` plus one file under
 * `private/customer-documents/<customer_id>/`; only the row is ever queried, and
 * `lib/document-storage.ts` is the only module that touches the bytes. A row without
 * its file is an honest state — the record page then says the file is missing — because
 * a file can be moved or lost outside this app, and hiding the record would not bring it
 * back.
 *
 * Three rules hold across this module:
 *
 *   * `documents.delete_requested_at IS NULL` is the one predicate that hides a
 *     document. It is what the tab, the tab badge, the dashboard counters and the
 *     record page all apply, so a document awaiting a decision is invisible in exactly
 *     the places an administrator would look for it — and nowhere else.
 *   * Anybody may *ask* for a deletion, only an administrator may destroy one. The
 *     flags are re-checked here rather than trusted from the caller, because a Server
 *     Action is reachable by direct POST.
 *   * Every stage is written to `document_deletion_log`, which carries no foreign keys
 *     so a `DELETED` row outlives the document, its customer and the person who asked.
 *
 * Every exported function re-verifies the session, so these can never be read or
 * written by an unauthenticated caller even if Proxy were bypassed.
 */
import 'server-only';

import type { PoolConnection } from 'mysql2/promise';
import { v4 as uuidv4 } from 'uuid';

import { verifySession, type AuthUser } from '@/lib/auth/dal';
import { customerAccessError, customerScopeOf } from '@/lib/customer-scope';
import {
  queryOne,
  queryRows,
  queryRowsOn,
  runOn,
  withTransaction,
  type SqlParam,
} from '@/lib/db';
import { parseDateTimeInput, toDateTimeInput } from '@/lib/document-expiry';
import { extensionOf } from '@/lib/document-file';
import type {
  DocumentDeletionRow,
  DocumentDetail,
  DocumentFilterOption,
  DocumentListRow,
  DocumentRow,
  PagedResult,
  PurgedDocumentRow,
} from '@/lib/data/types';
import type { DocumentQueryState } from '@/lib/document-query';

/** The error every administrator-only step returns to a non-administrator. */
const ADMIN_ONLY_ERROR = 'Only an administrator can delete a document for good.';

/** Titled documents read better in a trail than "a document". */
const TITLE_MAX = 120;

/** The note is a paragraph, not an essay. */
const DESCRIPTION_MAX = 2000;

const placeholders = (ids: string[]) => ids.map(() => '?').join(', ');

/** Escapes a search term for `LIKE`, so a `%` typed by a reader matches a `%`. */
function likeTerm(term: string): string {
  return `%${term.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
}

/** The columns every read of a document shares, with who uploaded it. */
const DOCUMENT_COLUMNS = `d.id, d.customer_id, d.title, d.description, d.original_name,
        d.document_path, d.storage_type, d.document_type, d.mime_type, d.file_size,
        d.document_expiry_date, d.created_at, creator.name AS created_by_name`;

const DOCUMENT_JOIN = 'LEFT JOIN users creator ON creator.id = d.created_by';

/**
 * Every document of one customer, live ones only, soonest expiry first and the
 * never-expiring ones last — the order the tab shows and the order that matters when
 * something is about to lapse.
 *
 * Not scoped itself: the Documents tab is reached from the customer record page, which
 * resolved `getCustomer()` first, and that is where a customer outside the reader's
 * scope becomes a 404.
 */
export async function getCustomerDocuments(customerId: string): Promise<DocumentRow[]> {
  await verifySession();

  return queryRows<DocumentRow>(
    `SELECT ${DOCUMENT_COLUMNS}
       FROM documents d
       ${DOCUMENT_JOIN}
      WHERE d.customer_id = ?
        AND d.delete_requested_at IS NULL
      ORDER BY (d.document_expiry_date IS NULL) ASC, d.document_expiry_date ASC, d.created_at DESC`,
    [customerId]
  );
}

/**
 * One document, with the customer it belongs to, or `null` when this reader may not see
 * it.
 *
 * `allowHidden` opens a document that is awaiting a deletion decision, and only for an
 * administrator — the review screen links to it with `?preview=1` so the decision can be
 * made against the file itself. For everyone else a marked document reads as missing,
 * exactly like a marked quote.
 */
export async function getDocument(
  id: string,
  options: { allowHidden?: boolean } = {}
): Promise<DocumentDetail | null> {
  const actor = await verifySession();
  if (!id) return null;

  const scope = customerScopeOf(actor, 'cu');
  const allowHidden = options.allowHidden === true && actor.isAdmin;

  const row = await queryOne<DocumentDetail>(
    `SELECT ${DOCUMENT_COLUMNS},
            cu.name AS customer_name,
            cu.account_no AS customer_account_no,
            d.delete_requested_at,
            requester.name AS delete_requested_by_name
       FROM documents d
       ${DOCUMENT_JOIN}
       JOIN customers cu ON cu.id = d.customer_id
       LEFT JOIN users requester ON requester.id = d.delete_requested_by
      WHERE d.id = ?${allowHidden ? '' : ' AND d.delete_requested_at IS NULL'}${scope ? ` AND ${scope.sql}` : ''}
      LIMIT 1`,
    [id, ...(scope?.params ?? [])]
  );

  return row ?? null;
}

/* ---------------------------------------------------------------------------
 * The documents table — every live document, with the customer it is filed under
 * ------------------------------------------------------------------------- */

/**
 * Text columns and the SQL they match on. The date-ish columns are matched as ISO text
 * (`DATE_FORMAT`), so a filter of `2026-09` finds everything filed that September — the
 * same convention the quotes table uses.
 */
const TEXT_FILTER_SQL: Record<string, string> = {
  title: 'd.title',
  customer: 'cu.name',
  uploaded_by: 'creator.name',
  uploaded_at: "DATE_FORMAT(d.created_at, '%Y-%m-%d')",
  expiry: "DATE_FORMAT(d.document_expiry_date, '%Y-%m-%d')",
};

/** Lookup columns match on the stored value, and on `none` for "not set". */
const LOOKUP_FILTER_SQL: Record<string, string> = {
  document_type: 'd.document_type',
};

const NUMERIC_FILTER_SQL: Record<string, string> = {
  file_size: 'd.file_size',
};

const SORT_SQL: Record<string, string> = {
  title: 'd.title',
  customer: 'cu.name',
  document_type: 'd.document_type',
  file_size: 'd.file_size',
  uploaded_by: 'creator.name',
  uploaded_at: 'd.created_at',
  expiry: 'd.document_expiry_date',
};

/** The projection every row of the documents table shares. */
const DOCUMENT_LIST_SELECT = `${DOCUMENT_COLUMNS},
        cu.name AS customer_name,
        cu.account_no AS customer_account_no`;

const DOCUMENT_LIST_JOIN = `FROM documents d
    JOIN customers cu ON cu.id = d.customer_id
    ${DOCUMENT_JOIN}`;

/** Translates the per-column filters into SQL. Values within one column are OR'd. */
function buildDocumentWhere(
  state: DocumentQueryState,
  scope: ReturnType<typeof customerScopeOf>
): { where: string; params: SqlParam[] } {
  // Same two rules as everywhere else a document is listed: an archived customer takes
  // its paperwork with it, and a document an administrator has been asked to delete is
  // hidden until the request is approved or refused.
  const clauses: string[] = ['cu.deleted_at IS NULL', 'd.delete_requested_at IS NULL'];
  const params: SqlParam[] = [];

  for (const [key, values] of Object.entries(state.filters)) {
    if (values.length === 0) continue;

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

/**
 * The flexible documents table query: multi-value filters, sorting and paging.
 *
 * A document belongs to a customer, so it follows that customer: an archived one hides
 * its files, and an account outside the reader's scope cannot reach them sideways —
 * exactly the rule the customer's own Documents tab obeys.
 */
export async function listDocuments(state: DocumentQueryState): Promise<PagedResult<DocumentListRow>> {
  const actor = await verifySession();
  const { where, params } = buildDocumentWhere(state, customerScopeOf(actor, 'cu'));

  const totalRow = await queryOne<{ total: number }>(
    `SELECT COUNT(*) AS total ${DOCUMENT_LIST_JOIN} ${where}`,
    params
  );
  const total = Number(totalRow?.total ?? 0);
  const pageCount = Math.max(1, Math.ceil(total / state.size));
  const page = Math.min(Math.max(1, state.page), pageCount);

  const orderBy = SORT_SQL[state.sort] ?? SORT_SQL.uploaded_at;
  const direction = state.dir === 'desc' ? 'DESC' : 'ASC';

  // `d.id` breaks ties, so paging through files uploaded in the same second cannot show
  // one row twice and skip another.
  const rows = await queryRows<DocumentListRow>(
    `SELECT ${DOCUMENT_LIST_SELECT}
     ${DOCUMENT_LIST_JOIN}
     ${where}
      ORDER BY ${orderBy} ${direction}, d.id ASC
      LIMIT ? OFFSET ?`,
    [...params, state.size, (page - 1) * state.size]
  );

  return { rows, total, page, pageCount };
}

/**
 * The choices behind the table's Type filter: the distinct document types actually
 * stored, each with how many live documents carry it.
 *
 * There is no lookup table behind `document_type` — it is the file's extension, written
 * at upload — so offering only what exists is the honest list. The counts honour the
 * reader's scope, so a chip never promises more files than the table will show.
 */
export async function getDocumentTypeOptions(): Promise<DocumentFilterOption[]> {
  const actor = await verifySession();
  const scope = customerScopeOf(actor, 'cu');

  const rows = await queryRows<{ document_type: string; document_count: number }>(
    `SELECT d.document_type AS document_type, COUNT(*) AS document_count
       FROM documents d
       JOIN customers cu ON cu.id = d.customer_id
      WHERE d.delete_requested_at IS NULL
        AND cu.deleted_at IS NULL
        AND d.document_type IS NOT NULL
        AND d.document_type <> ''${scope ? ` AND ${scope.sql}` : ''}
      GROUP BY d.document_type
      ORDER BY d.document_type ASC`,
    scope?.params ?? []
  );

  return rows.map((row) => ({
    id: row.document_type,
    name: row.document_type,
    colour: null,
    document_count: Number(row.document_count),
  }));
}

/** What the add/edit form submits, as the data layer sees it (all untrusted). */
export type DocumentInput = {
  title: string;
  description: string;
  /** The `datetime-local` value, or `''` for "does not expire". */
  expiry: string;
};

/** An upload: the form's fields plus what the storage layer wrote. */
export type DocumentCreateInput = DocumentInput & {
  customerId: string;
  /** The key `saveDocumentFile` returned — never a caller-made path. */
  storageKey: string;
  originalName: string;
  mimeType: string;
  fileSize: number;
};

export type DocumentWriteResult =
  | { ok: true; id: string; customerId: string }
  | { ok: false; error: string; field?: string };

type DocumentFields = { title: string; description: string; expiry: string | null };

/**
 * Checks the three things a reader types.
 *
 * The expiry is the interesting one: `''` means "does not expire" (the form's checkbox),
 * and anything else has to be a real wall-clock moment — `parseDateTimeInput` refuses a
 * shape the DATETIME column could not hold, rather than letting MySQL round it.
 */
function readDocumentFields(
  input: DocumentInput
): ({ ok: true } & DocumentFields) | { ok: false; error: string; field?: string } {
  const title = String(input?.title ?? '').trim();
  if (title === '') return { ok: false, error: 'Give the document a title.', field: 'title' };
  if (title.length > TITLE_MAX) {
    return { ok: false, error: `The title is limited to ${TITLE_MAX} characters.`, field: 'title' };
  }

  const description = String(input?.description ?? '').trim();
  if (description.length > DESCRIPTION_MAX) {
    return {
      ok: false,
      error: `The description is limited to ${DESCRIPTION_MAX} characters.`,
      field: 'description',
    };
  }

  const rawExpiry = String(input?.expiry ?? '').trim();
  if (rawExpiry === '') return { ok: true, title, description, expiry: null };

  const expiry = parseDateTimeInput(rawExpiry);
  if (expiry === null) {
    return { ok: false, error: 'That expiry is not a valid date and time.', field: 'expiry' };
  }

  return { ok: true, title, description, expiry };
}

/**
 * Records one uploaded file against a customer.
 *
 * The row and the customer's `DOCUMENT_ADDED` trail entry are written together, so an
 * upload can never appear on the tab without also appearing on Updates. The file has
 * already been written by the caller — `lib/document-actions.ts` removes it again when
 * this returns an error, which is why nothing here deletes it.
 */
export async function createDocument(input: DocumentCreateInput): Promise<DocumentWriteResult> {
  const actor = await verifySession();

  const fields = readDocumentFields(input);
  if (!fields.ok) return fields;

  const customerId = String(input?.customerId ?? '').trim();
  if (!customerId) return { ok: false, error: 'Missing customer.' };

  const denied = await customerAccessError(actor, customerId);
  if (denied) return { ok: false, error: denied };

  const storageKey = String(input?.storageKey ?? '').trim();
  const originalName = String(input?.originalName ?? '').trim();
  const mimeType = String(input?.mimeType ?? '').trim();
  const fileSize = Number(input?.fileSize ?? 0);

  if (!storageKey || !originalName || !mimeType || !Number.isFinite(fileSize) || fileSize <= 0) {
    return { ok: false, error: 'The uploaded file could not be recorded. Please try again.', field: 'file' };
  }

  const customer = await queryOne<{ name: string }>(
    'SELECT name FROM customers WHERE id = ? AND deleted_at IS NULL',
    [customerId]
  );
  if (!customer) return { ok: false, error: 'That customer is not available.' };

  const id = uuidv4();
  // The type is the extension, upper-cased (`DOCX`), so the tab and the review screen
  // can show a chip without a separate picklist nobody would maintain.
  const documentType = extensionOf(originalName).toUpperCase().slice(0, 30) || null;

  try {
    await withTransaction(async (connection) => {
      await runOn(
        connection,
        `INSERT INTO documents
           (id, customer_id, document_path, storage_type, title, description, original_name,
            document_type, mime_type, file_size, document_expiry_date, created_by)
         VALUES (?, ?, ?, 'FILE', ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          customerId,
          storageKey,
          fields.title,
          fields.description === '' ? null : fields.description,
          originalName,
          documentType,
          mimeType,
          fileSize,
          fields.expiry,
          actor.id,
        ]
      );

      await runOn(
        connection,
        `INSERT INTO customer_activity
           (id, customer_id, action, entity_type, entity_id, description, actor_id)
         VALUES (?, ?, 'DOCUMENT_ADDED', 'DOCUMENT', ?, ?, ?)`,
        [uuidv4(), customerId, id, `Document "${fields.title}" uploaded by ${actor.name}`, actor.id]
      );
    });
  } catch (error) {
    console.error('[documents] create failed', error);
    return { ok: false, error: 'Could not save that document. Please try again.' };
  }

  return { ok: true, id, customerId };
}

/** A document as a write sees it: every column the form can change, plus its flag. */
type DocumentForWrite = DocumentRow & { delete_requested_at: Date | null };

/**
 * The document behind a write, or `null` when this account may not touch it.
 *
 * Archived customers are excluded on purpose: their records wait for a decision, and a
 * document that is about to be purged should not be edited in the meantime.
 */
async function loadDocumentForWrite(actor: AuthUser, id: string): Promise<DocumentForWrite | null> {
  const scope = customerScopeOf(actor, 'cu');

  const row = await queryOne<DocumentForWrite>(
    `SELECT ${DOCUMENT_COLUMNS}, d.delete_requested_at
       FROM documents d
       ${DOCUMENT_JOIN}
       JOIN customers cu ON cu.id = d.customer_id
      WHERE d.id = ? AND cu.deleted_at IS NULL${scope ? ` AND ${scope.sql}` : ''}
      LIMIT 1`,
    [id, ...(scope?.params ?? [])]
  );

  return row ?? null;
}

export type DocumentUpdateResult =
  | { ok: true; id: string; customerId: string; changed: string[] }
  | { ok: false; error: string; field?: string };

/**
 * Saves the add/edit form's three fields. Only what actually changed is written and
 * recorded: a save that changes nothing writes no row and touches no trail, so the
 * Updates tab never fills up with "saved" entries that say nothing.
 *
 * The file itself is not replaceable — a different file is a different document. That
 * keeps the stored key stable, so a link to the file never starts serving something
 * else.
 */
export async function updateDocument(id: string, input: DocumentInput): Promise<DocumentUpdateResult> {
  const actor = await verifySession();
  if (!id) return { ok: false, error: 'Missing document.' };

  const fields = readDocumentFields(input);
  if (!fields.ok) return fields;

  const row = await loadDocumentForWrite(actor, id);
  if (!row) return { ok: false, error: 'That document is not available.' };

  if (row.delete_requested_at) {
    return {
      ok: false,
      error: 'That document is waiting for an administrator to decide on its deletion, so it cannot be edited.',
    };
  }

  const changed: string[] = [];
  const titleChanged = fields.title !== (row.title ?? '');
  const descriptionChanged = fields.description !== (row.description ?? '');
  const expiryChanged = (fields.expiry === null ? '' : toDateTimeInput(fields.expiry)) !== toDateTimeInput(row.document_expiry_date);

  if (titleChanged) changed.push('title');
  if (descriptionChanged) changed.push('description');
  if (expiryChanged) changed.push('expiry date');

  if (changed.length === 0) return { ok: true, id, customerId: row.customer_id, changed: [] };

  try {
    await withTransaction(async (connection) => {
      await runOn(
        connection,
        `UPDATE documents
            SET title = ?, description = ?, document_expiry_date = ?
          WHERE id = ?`,
        [
          fields.title,
          fields.description === '' ? null : fields.description,
          fields.expiry,
          id,
        ]
      );

      await runOn(
        connection,
        `INSERT INTO customer_activity
           (id, customer_id, action, entity_type, entity_id, description, actor_id)
         VALUES (?, ?, 'DOCUMENT_UPDATED', 'DOCUMENT', ?, ?, ?)`,
        [
          uuidv4(),
          row.customer_id,
          id,
          `Document "${fields.title}" updated by ${actor.name} (${changed.join(', ')})`,
          actor.id,
        ]
      );
    });
  } catch (error) {
    console.error('[documents] update failed', error);
    return { ok: false, error: 'Could not save that document. Please try again.' };
  }

  return { ok: true, id, customerId: row.customer_id, changed };
}



/* ---------------------------------------------------------------------------
 * Deleting a document — the same three stages a quote goes through
 *
 * `REQUESTED` (anybody) → `REQUEST_DENIED` (an administrator, which brings the
 * document back) or `DELETED` (an administrator, which removes the row and the file).
 * ------------------------------------------------------------------------- */

/** The row every deletion stage describes, read — and locked — before anything changes. */
type LoggableDocument = {
  id: string;
  customer_id: string;
  customer_name: string;
  title: string | null;
  original_name: string | null;
  document_type: string | null;
  file_size: number | null;
  /** Where the bytes are, so a permanent delete can remove them. */
  document_path: string;
};

type DocumentDeletionStage = 'REQUESTED' | 'REQUEST_DENIED' | 'DELETED';

const LOG_DOCUMENT_SELECT = `d.id, d.customer_id, cu.name AS customer_name, d.title,
        d.original_name, d.document_type, d.file_size, d.document_path`;

/** Appends one row per document to `document_deletion_log`, as a single batched INSERT. */
async function logDocumentDeletion(
  connection: PoolConnection,
  rows: LoggableDocument[],
  stage: DocumentDeletionStage,
  actor: AuthUser
): Promise<void> {
  if (rows.length === 0) return;

  const params: SqlParam[] = [];
  const tuples = rows.map((row) => {
    params.push(
      uuidv4(),
      row.id,
      stage,
      row.title,
      row.original_name,
      row.document_type,
      row.file_size,
      row.customer_id,
      row.customer_name,
      actor.id,
      actor.name
    );
    return '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';
  });

  await runOn(
    connection,
    `INSERT INTO document_deletion_log
       (id, document_id, action, title, original_name, document_type, file_size,
        customer_id, customer_name, actor_id, actor_name)
     VALUES ${tuples.join(', ')}`,
    params
  );
}

/** Shape and size check shared by the three bulk actions. */
function normalizeIds(ids: string[]): { ok: true; ids: string[] } | { ok: false; error: string } {
  const list = Array.isArray(ids)
    ? Array.from(new Set(ids.filter((id) => typeof id === 'string' && id.trim() !== '')))
    : [];

  if (list.length === 0) return { ok: false, error: 'Select at least one document.' };
  return { ok: true, ids: list };
}

/** The ids among `ids` this account may touch: live, and on a customer in scope. */
async function visibleDocumentIds(actor: AuthUser, ids: string[]): Promise<string[]> {
  const scope = customerScopeOf(actor, 'cu');

  const rows = await queryRows<{ id: string }>(
    `SELECT d.id
       FROM documents d
       JOIN customers cu ON cu.id = d.customer_id
      WHERE d.id IN (${placeholders(ids)})
        AND d.delete_requested_at IS NULL
        AND cu.deleted_at IS NULL${scope ? ` AND ${scope.sql}` : ''}`,
    [...ids, ...(scope?.params ?? [])]
  );

  return rows.map((row) => row.id);
}

/**
 * Marks documents for deletion — available to every signed-in user.
 *
 * Nothing is destroyed and nothing is hidden from an administrator: the documents leave
 * the tab, its badge and the dashboard until a decision is made on
 * `/documents/to-be-deleted`. A document already marked is left alone, so a second click
 * can never re-stamp who asked first.
 */
export async function requestDocumentDeletion(
  ids: string[]
): Promise<{ ok: true; requested: number; customerIds: string[] } | { ok: false; error: string }> {
  const actor = await verifySession();

  const target = normalizeIds(ids);
  if (!target.ok) return target;

  const visible = await visibleDocumentIds(actor, target.ids);
  if (visible.length === 0) return { ok: true, requested: 0, customerIds: [] };

  try {
    return await withTransaction(async (connection) => {
      const rows = await queryRowsOn<LoggableDocument>(
        connection,
        `SELECT ${LOG_DOCUMENT_SELECT}
           FROM documents d
           JOIN customers cu ON cu.id = d.customer_id
          WHERE d.id IN (${placeholders(visible)})
            AND d.delete_requested_at IS NULL
          FOR UPDATE`,
        visible
      );

      if (rows.length === 0) return { ok: true as const, requested: 0, customerIds: [] };

      const marked = rows.map((row) => row.id);
      await runOn(
        connection,
        `UPDATE documents SET delete_requested_at = NOW(), delete_requested_by = ?
          WHERE id IN (${placeholders(marked)})`,
        [actor.id, ...marked]
      );
      await logDocumentDeletion(connection, rows, 'REQUESTED', actor);

      return {
        ok: true as const,
        requested: marked.length,
        customerIds: Array.from(new Set(rows.map((row) => row.customer_id))),
      };
    });
  } catch (error) {
    console.error('[documents] request deletion failed', error);
    return { ok: false, error: 'Could not mark those documents for deletion. Please try again.' };
  }
}

/**
 * Administrators only: refuses the requests, clearing the flag so the documents come
 * back to the tab, its badge and the dashboard. Nothing is destroyed — which is exactly
 * why the refusal is logged as loudly as the deletion.
 */
export async function cancelDocumentDeletionRequests(
  ids: string[]
): Promise<{ ok: true; denied: number; customerIds: string[] } | { ok: false; error: string }> {
  const actor = await verifySession();
  if (!actor.isAdmin) return { ok: false, error: ADMIN_ONLY_ERROR };

  const target = normalizeIds(ids);
  if (!target.ok) return target;

  try {
    return await withTransaction(async (connection) => {
      const rows = await queryRowsOn<LoggableDocument>(
        connection,
        `SELECT ${LOG_DOCUMENT_SELECT}
           FROM documents d
           JOIN customers cu ON cu.id = d.customer_id
          WHERE d.id IN (${placeholders(target.ids)})
            AND d.delete_requested_at IS NOT NULL
          FOR UPDATE`,
        target.ids
      );

      if (rows.length === 0) return { ok: true as const, denied: 0, customerIds: [] };

      const released = rows.map((row) => row.id);
      await runOn(
        connection,
        `UPDATE documents SET delete_requested_at = NULL, delete_requested_by = NULL
          WHERE id IN (${placeholders(released)})`,
        released
      );
      await logDocumentDeletion(connection, rows, 'REQUEST_DENIED', actor);

      return {
        ok: true as const,
        denied: released.length,
        customerIds: Array.from(new Set(rows.map((row) => row.customer_id))),
      };
    });
  } catch (error) {
    console.error('[documents] refusal failed', error);
    return { ok: false, error: 'Could not refuse those requests. Please try again.' };
  }
}


/**
 * The irreversible step: write down what is about to vanish, delete the row, and hand
 * the storage keys back so the caller can remove the files.
 *
 * The files are NOT removed here. `withTransaction` commits only after this callback
 * returns, so unlinking inside it would destroy the bytes of a delete that then rolled
 * back. `lib/document-actions.ts` removes them once the commit has happened — the same
 * shape `purgeCustomers()` uses for a whole customer's folder.
 *
 * Only a marked document can be destroyed here: a permanent delete always comes through
 * the review screen, so nothing can disappear without its `REQUESTED` row first.
 */
export async function deleteDocuments(ids: string[]): Promise<
  | { ok: true; deleted: number; customerIds: string[]; storageKeys: string[] }
  | { ok: false; error: string }
> {
  const actor = await verifySession();
  if (!actor.isAdmin) return { ok: false, error: ADMIN_ONLY_ERROR };

  const target = normalizeIds(ids);
  if (!target.ok) return target;

  try {
    return await withTransaction(async (connection) => {
      const rows = await queryRowsOn<LoggableDocument>(
        connection,
        `SELECT ${LOG_DOCUMENT_SELECT}
           FROM documents d
           JOIN customers cu ON cu.id = d.customer_id
          WHERE d.id IN (${placeholders(target.ids)})
            AND d.delete_requested_at IS NOT NULL
          FOR UPDATE`,
        target.ids
      );

      if (rows.length === 0) {
        return { ok: false as const, error: 'Those documents are no longer waiting for a decision.' };
      }

      const doomed = rows.map((row) => row.id);
      await logDocumentDeletion(connection, rows, 'DELETED', actor);

      // One batched INSERT, so the trail rows and the delete share a transaction.
      const params: SqlParam[] = [];
      const tuples = rows.map((row) => {
        params.push(
          uuidv4(),
          row.customer_id,
          row.id,
          `Document "${row.title ?? row.original_name ?? 'untitled'}" deleted by ${actor.name}`,
          actor.id
        );
        return "(?, ?, 'DOCUMENT_DELETED', 'DOCUMENT', ?, ?, ?)";
      });
      await runOn(
        connection,
        `INSERT INTO customer_activity
           (id, customer_id, action, entity_type, entity_id, description, actor_id)
         VALUES ${tuples.join(', ')}`,
        params
      );

      await runOn(connection, `DELETE FROM documents WHERE id IN (${placeholders(doomed)})`, doomed);

      return {
        ok: true as const,
        deleted: doomed.length,
        customerIds: Array.from(new Set(rows.map((row) => row.customer_id))),
        storageKeys: rows.map((row) => row.document_path),
      };
    });
  } catch (error) {
    console.error('[documents] delete failed', error);
    return { ok: false, error: 'Could not delete those documents. Please try again.' };
  }
}


/**
 * The review list: every document an administrator has been asked to delete, oldest
 * request first. This is the one screen a marked document still appears on — and from
 * here it opens with `?preview=1`, so the decision can be made against the file.
 */
export async function listDocumentsAwaitingDeletion(): Promise<DocumentDeletionRow[]> {
  await verifySession();

  return queryRows<DocumentDeletionRow>(
    `SELECT d.id, d.title, d.original_name, d.document_type, d.file_size,
            d.document_expiry_date, d.created_at, d.customer_id, cu.name AS customer_name,
            creator.name AS uploaded_by_name,
            d.delete_requested_at,
            requester.name AS delete_requested_by_name
       FROM documents d
       JOIN customers cu ON cu.id = d.customer_id
       LEFT JOIN users creator ON creator.id = d.created_by
       LEFT JOIN users requester ON requester.id = d.delete_requested_by
      WHERE d.delete_requested_at IS NOT NULL
        AND cu.deleted_at IS NULL
      ORDER BY d.delete_requested_at ASC, d.created_at ASC`
  );
}

/** How many documents are waiting for a decision — the administrator's badge. */
export async function countDocumentsAwaitingDeletion(): Promise<number> {
  await verifySession();

  const row = await queryOne<{ total: number }>(
    `SELECT COUNT(*) AS total
       FROM documents d
       JOIN customers cu ON cu.id = d.customer_id
      WHERE d.delete_requested_at IS NOT NULL
        AND cu.deleted_at IS NULL`
  );

  return Number(row?.total ?? 0);
}

/**
 * The permanent deletions this app has performed, newest first — the only trace left,
 * because neither the row nor the file exists any more. Read from the log rather than
 * from `documents`, which is the whole reason the log keeps its own copies.
 */
export async function listRecentlyDeletedDocuments(limit = 20): Promise<PurgedDocumentRow[]> {
  await verifySession();

  const size = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 20;

  return queryRows<PurgedDocumentRow>(
    `SELECT id, document_id, action, title, original_name, customer_id, customer_name,
            actor_name, created_at
       FROM document_deletion_log
      WHERE action = 'DELETED'
      ORDER BY created_at DESC
      LIMIT ?`,
    [size]
  );
}
