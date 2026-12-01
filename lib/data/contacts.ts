/**
 * Read and write queries for the contact screens.
 *
 * A contact always belongs to a customer (`contacts.customer_id` is NOT NULL, with
 * `ON DELETE CASCADE`), so every read joins the customer and every list row knows
 * which account it is attached to.
 *
 * Every exported function re-verifies the session, so these can never be read or
 * written by an unauthenticated caller even if Proxy were bypassed.
 */
import 'server-only';

import type { PoolConnection } from 'mysql2/promise';
import { v4 as uuidv4 } from 'uuid';

import { verifySession, type AuthUser } from '@/lib/auth/dal';
import type { ContactQueryState } from '@/lib/contact-query';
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
import { rememberEmailAddressOn } from '@/lib/data/mail-linking';
import { recordMailContext } from '@/lib/data/record-mail';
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
import type {
  ContactDetail,
  ContactOption,
  ContactTableRow,
  PagedResult,
  RecordMailContext,
} from '@/lib/data/types';


/** Every read shares this projection, so a row and a record always agree. */
const CONTACT_SELECT = `
        t.id,
        t.first_name,
        t.last_name,
        t.email,
        t.phone,
        t.customer_id,
        cu.name       AS customer_name,
        cu.account_no AS customer_account_no,
        t.vtiger_contact_id AS vtiger`;

const CONTACT_JOINS = `
    FROM contacts t
    JOIN customers cu ON cu.id = t.customer_id`;

function likeTerm(term: string): string {
  return `%${term.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
}

/** An unreasonably large selection is refused rather than turned into a huge `IN` list. */
const MAX_BATCH = 500;

const placeholders = (ids: string[]) => ids.map(() => '?').join(', ');

/** Shape and size check shared by the bulk actions. */
function normalizeIds(ids: string[]): { ok: true; ids: string[] } | { ok: false; error: string } {
  if (!Array.isArray(ids)) return { ok: false, error: 'Select at least one contact.' };

  const unique = Array.from(new Set(ids.filter((id) => typeof id === 'string' && id !== '')));
  if (unique.length === 0) return { ok: false, error: 'Select at least one contact.' };
  if (unique.length > MAX_BATCH) {
    return { ok: false, error: `Delete at most ${MAX_BATCH} contacts at a time.` };
  }

  return { ok: true, ids: unique };
}

/**
 * Narrows a batch of contact ids to those whose customer this account may see. One
 * plain read, so the locking delete below stays on `contacts` alone — a locking read
 * would also lock the group-membership rows the scope's subquery touches.
 */
async function visibleContactIds(actor: AuthUser, ids: string[]): Promise<string[]> {
  const scope = customerScopeOf(actor);
  if (!scope) return ids;

  const rows = await queryRows<{ id: string }>(
    `SELECT t.id
       FROM contacts t
       JOIN customers cu ON cu.id = t.customer_id
      WHERE t.id IN (${placeholders(ids)}) AND ${scope.sql}`,
    [...ids, ...scope.params]
  );

  return rows.map((row) => row.id);
}

/**
 * Text columns and the SQL they match on. `name` is the displayed contact name, so
 * it spans both name columns; `account`/`account_no` come from the joined customer.
 */
const TEXT_FILTER_SQL: Record<string, string> = {
  name: "(CONCAT_WS(' ', t.first_name, t.last_name))",
  first_name: 't.first_name',
  last_name: 't.last_name',
  email: 't.email',
  phone: 't.phone',
  account: 'cu.name',
  account_no: 'cu.account_no',
};

const NUMERIC_FILTER_SQL: Record<string, string> = {
  vtiger: 't.vtiger_contact_id',
};

const SORT_SQL: Record<string, string> = {
  name: "(CONCAT_WS(' ', t.first_name, t.last_name))",
  first_name: 't.first_name',
  last_name: 't.last_name',
  email: 't.email',
  phone: 't.phone',
  account: 'cu.name',
  account_no: 'cu.account_no',
  vtiger: 't.vtiger_contact_id',
};

/** Translates the per-column filters into SQL. Values within one column are OR'd. */
function buildContactWhere(
  state: ContactQueryState,
  scope: CustomerScope | null = null,
  customFields: CustomFieldDefinition[] = []
): { where: string; params: SqlParam[] } {
  // A contact of an archived customer is hidden with its customer, until an
  // administrator restores it from /customers/archived. Contacts of a customer the
  // reader cannot see follow that customer too.
  const clauses: string[] = ['cu.deleted_at IS NULL'];
  const params: SqlParam[] = [];
  const customByColumn = new Map(customFields.map((field) => [customFieldColumnKey(field.key), field]));

  for (const [key, values] of Object.entries(state.filters)) {
    if (values.length === 0) continue;

    if (key.startsWith('cf:')) {
      const field = customByColumn.get(key);
      if (!field) continue;
      const filter = customFieldFilterSql({ field, recordIdSql: 't.id', values, range: {} });
      if (!filter) continue;
      clauses.push(filter.sql);
      params.push(...filter.params);
      continue;
    }

    const sql = TEXT_FILTER_SQL[key];
    if (!sql) continue;
    clauses.push(`(${values.map(() => `${sql} LIKE ?`).join(' OR ')})`);
    params.push(...values.map(likeTerm));
  }

  for (const [key, range] of Object.entries(state.ranges)) {
    if (key.startsWith('cf:')) {
      const field = customByColumn.get(key);
      if (!field) continue;
      const filter = customFieldFilterSql({ field, recordIdSql: 't.id', values: [], range });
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

/** The flexible contacts table query: multi-value filters, sorting and paging. */
export async function listContacts(state: ContactQueryState): Promise<PagedResult<ContactTableRow>> {
  const user = await verifySession();
  const customFields = await getActiveCustomFields('contact');

  const { where, params } = buildContactWhere(state, customerScopeOf(user), customFields);

  const totalRow = await queryOne<{ total: number }>(
    `SELECT COUNT(*) AS total ${CONTACT_JOINS} ${where}`,
    params
  );
  const total = Number(totalRow?.total ?? 0);
  const pageCount = Math.max(1, Math.ceil(total / state.size));
  const page = Math.min(Math.max(1, state.page), pageCount);

  let orderBy = SORT_SQL[state.sort] ?? SORT_SQL.name;
  const sortParams: SqlParam[] = [];
  const customSortField = state.customSort
    ? customFields.find((field) => customFieldColumnKey(field.key) === state.customSort)
    : undefined;
  if (customSortField) {
    const sort = customFieldSortSql(customSortField, 't.id');
    orderBy = sort.sql;
    sortParams.push(...sort.params);
  }
  const direction = state.dir === 'desc' ? 'DESC' : 'ASC';

  const rows = await queryRows<ContactTableRow>(
    `SELECT ${CONTACT_SELECT}
     ${CONTACT_JOINS}
     ${where}
      ORDER BY ${orderBy} ${direction}, t.last_name ASC, t.first_name ASC
      LIMIT ? OFFSET ?`,
    [...params, ...sortParams, state.size, (page - 1) * state.size]
  );

  if (rows.length > 0 && (state.customCols ?? []).length > 0) {
    const values = await readCustomFieldValuesForMany('contact', rows.map((row) => row.id));
    for (const row of rows) row.custom = values.get(row.id) ?? {};
  }

  return { rows, total, page, pageCount };
}

/** One contact, with the customer it is attached to. */
export async function getContact(contactId: string): Promise<ContactDetail | null> {
  const user = await verifySession();
  const scope = customerScopeOf(user);

  const row = await queryOne<ContactDetail>(
    `SELECT ${CONTACT_SELECT}
     ${CONTACT_JOINS}
      WHERE t.id = ?${scope ? ` AND ${scope.sql}` : ''}
      LIMIT 1`,
    [contactId, ...(scope?.params ?? [])]
  );

  return row ?? null;
}

/**
 * Everything the contact's "Email" window opens with, or null when there is no such contact.
 *
 * Read through `getContact`, so a contact a narrowed account may not open cannot be emailed either.
 * The letter greets the person by their first name, and opens addressed to them — falling back to
 * the account's own address when they have none of their own.
 */
export async function getContactMailContext(contactId: string): Promise<RecordMailContext | null> {
  const actor = await verifySession();

  const contact = await getContact(contactId);
  if (!contact) return null;

  const name =
    [contact.first_name, contact.last_name].filter(Boolean).join(' ').trim() || 'Unnamed contact';

  return recordMailContext({
    actor,
    customerId: contact.customer_id,
    customerName: contact.customer_name,
    recordName: name,
    contact: { id: contact.id, name },
    greeting: contact.first_name?.trim() || name,
  });
}

/** The customer behind an id, for the attach picker's initial value. */
export async function getCustomerOption(customerId: string): Promise<ContactOption | null> {
  const user = await verifySession();
  const scope = customerScopeOf(user);

  const row = await queryOne<ContactOption>(
    `SELECT cu.id, cu.name, cu.account_no
       FROM customers cu
      WHERE cu.id = ? AND cu.deleted_at IS NULL${scope ? ` AND ${scope.sql}` : ''}
      LIMIT 1`,
    [customerId, ...(scope?.params ?? [])]
  );

  return row ?? null;
}

/**
 * Customers matching a typed term, for the attach picker.
 *
 * There are thousands of customers, so the picker searches on demand (name or
 * account number, 20 at a time) rather than shipping the whole list into the page.
 * An empty term returns the first page of customers, so the picker opens with
 * something to click.
 */
export async function searchCustomers(term: string, limit = 20): Promise<ContactOption[]> {
  const user = await verifySession();

  // The picker offers only customers the reader could then open, so a narrowed account
  // can never attach a contact to an account it is not allowed to see.
  const scope = customerScopeOf(user);
  const scopeSql = scope ? ` AND ${scope.sql}` : '';
  const scopeParams = scope?.params ?? [];

  const trimmed = term.trim();

  if (trimmed === '') {
    return queryRows<ContactOption>(
      `SELECT cu.id, cu.name, cu.account_no
         FROM customers cu
        WHERE cu.deleted_at IS NULL${scopeSql}
        ORDER BY cu.name ASC
        LIMIT ?`,
      [...scopeParams, limit]
    );
  }

  const like = likeTerm(trimmed);
  return queryRows<ContactOption>(
    `SELECT cu.id, cu.name, cu.account_no
       FROM customers cu
      WHERE cu.deleted_at IS NULL AND (cu.name LIKE ? OR cu.account_no LIKE ?)${scopeSql}
      ORDER BY cu.name ASC
      LIMIT ?`,
    [like, like, ...scopeParams, limit]
  );
}


/** Everything the create/edit form submits, reduced to trimmed strings by the action. */
export type ContactInput = {
  /** The customer the contact belongs to (the attach picker). */
  customerId: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  /** The submitted `cf_*` inputs, keyed by field key. Re-validated in the data layer. */
  customValues: CustomFieldSubmission;
};

export type ContactWriteResult =
  | { ok: true; id: string }
  | { ok: false; error: string; field?: string };

/** Column widths, mirroring `contacts` exactly. */
const CONTACT_LIMITS = { firstName: 100, lastName: 100, email: 255, phone: 50 } as const;

/** Deliberately loose: `something@something.something`, nothing more. */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A contact's display name, with a fallback for a row with no first name. */
function contactName(firstName: string | null, lastName: string | null): string {
  return [firstName, lastName].filter(Boolean).join(' ').trim() || 'Unnamed contact';
}

function blankToNull(value: string): string | null {
  return value === '' ? null : value;
}

type NormalisedContact = {
  customerId: string;
  /** The customer's name, so the trail can say where a contact sits. */
  customerName: string;
  firstName: string | null;
  lastName: string;
  email: string | null;
  phone: string | null;
};

/** Shape checks plus the existence check for the attached customer. */
async function validateContactInput(
  input: ContactInput,
  scope: CustomerScope | null = null
): Promise<{ ok: true; value: NormalisedContact } | { ok: false; error: string; field?: string }> {
  const customerId = input.customerId.trim();
  if (customerId === '') {
    return { ok: false, error: 'Choose the customer this contact belongs to.', field: 'customerId' };
  }

  const firstName = input.firstName.trim();
  const lastName = input.lastName.trim();
  const email = input.email.trim();
  const phone = input.phone.trim();

  if (lastName === '') return { ok: false, error: 'Last name is required.', field: 'lastName' };
  if (firstName.length > CONTACT_LIMITS.firstName) {
    return { ok: false, error: `First name is limited to ${CONTACT_LIMITS.firstName} characters.`, field: 'firstName' };
  }
  if (lastName.length > CONTACT_LIMITS.lastName) {
    return { ok: false, error: `Last name is limited to ${CONTACT_LIMITS.lastName} characters.`, field: 'lastName' };
  }
  if (email.length > CONTACT_LIMITS.email) {
    return { ok: false, error: `Email is limited to ${CONTACT_LIMITS.email} characters.`, field: 'email' };
  }
  if (email !== '' && !EMAIL_PATTERN.test(email)) {
    return { ok: false, error: 'That does not look like an email address.', field: 'email' };
  }
  if (phone.length > CONTACT_LIMITS.phone) {
    return { ok: false, error: `Phone is limited to ${CONTACT_LIMITS.phone} characters.`, field: 'phone' };
  }

  // Archived customers are invisible to the picklists, so a stale id must not attach
  // a contact to one.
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

  return {
    ok: true,
    value: {
      customerId: customer.id,
      customerName: customer.name,
      firstName: blankToNull(firstName),
      lastName,
      email: blankToNull(email),
      phone: blankToNull(phone),
    },
  };
}

/** What a contact save needs from the custom-field layer, or the first rejection. */
async function resolveContactCustomValues(
  input: ContactInput
): Promise<
  | { ok: true; fields: CustomFieldDefinition[]; values: Record<string, CustomFieldStoredValue> }
  | { ok: false; error: string; field?: string }
> {
  const fields = await getActiveCustomFields('contact');
  const checked = normaliseCustomFieldValues(fields, input.customValues ?? {});
  if (!checked.ok) return { ok: false, error: checked.error, field: checked.field };
  return { ok: true, fields, values: checked.value };
}


/**
 * Appends one description-only row to a customer's activity trail (same connection
 * as the change itself). Contact events are stored against the customer the contact
 * belongs to, with `entity_type = 'CONTACT'` and the contact's id as `entity_id`, so
 * they show on that customer's Updates tab.
 */
async function logActivityOn(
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
     VALUES (?, ?, ?, 'CONTACT', ?, ?, ?)`,
    [uuidv4(), entry.customerId, entry.action, entry.entityId, entry.description, entry.actorId]
  );
}

/** Appends one field-level change (old → new) to a customer's activity trail. */
async function logFieldChangeOn(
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
     VALUES (?, ?, 'CONTACT_UPDATED', 'CONTACT', ?, ?, ?, ?, ?)`,
    [uuidv4(), entry.customerId, entry.entityId, entry.fieldName, entry.previous, entry.next, entry.actorId]
  );
}

/**
 * Creates a contact attached to a customer, recording it on that customer's activity
 * trail so the customer's Updates tab shows who was added. Contact and trail row land
 * in one transaction, so a half-saved contact is impossible.
 */
export async function createContact(input: ContactInput): Promise<ContactWriteResult> {
  const actor = await verifySession();
  const validated = await validateContactInput(input, customerScopeOf(actor));
  if (!validated.ok) return validated;
  const value = validated.value;

  const custom = await resolveContactCustomValues(input);
  if (!custom.ok) return custom;

  const id = uuidv4();
  const name = contactName(value.firstName, value.lastName);

  try {
    await withTransaction(async (connection) => {
      await runOn(
        connection,
        `INSERT INTO contacts (id, customer_id, first_name, last_name, email, phone)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [id, value.customerId, value.firstName, value.lastName, value.email, value.phone]
      );

      // The address this person is reachable at, on the table that keeps addresses after they
      // change (`lib/data/mail-linking`). A contact added now is matched by the sync either way —
      // this is what makes the *next* edit keep their old address working.
      await rememberEmailAddressOn(connection, {
        customerId: value.customerId,
        contactId: id,
        email: value.email,
        now: new Date(),
      });

      await writeCustomFieldValues(connection, 'contact', id, custom.fields, custom.values, actor.id);

      await logActivityOn(connection, {
        customerId: value.customerId,
        action: 'CONTACT_CREATED',
        entityId: id,
        description: `Contact ${name} added by ${actor.name}`,
        actorId: actor.id,
      });
    });

    return { ok: true, id };
  } catch (error) {
    console.error('[contacts] create failed', error);
    return { ok: false, error: 'Could not save the contact. Please try again.' };
  }
}


/** The current row shape read back before an update, so changes can be diffed. */
type CurrentContact = {
  customer_id: string;
  customer_name: string;
  first_name: string | null;
  last_name: string;
  email: string | null;
  phone: string | null;
};

/**
 * Saves the whole contact in one transaction: re-points it at its customer (the
 * attach picker may have changed), writes every edited field and records the change
 * on the customer's activity trail — one `CONTACT_UPDATED` row per changed field, or
 * a `CONTACT_MOVED` entry on both customers when the contact changes hands.
 */
export async function updateContact(contactId: string, input: ContactInput): Promise<ContactWriteResult> {
  const actor = await verifySession();

  // Both ends matter: the contact's present customer and the one the picker chose. A
  // narrowed account can neither edit nor hand over a contact it cannot see, and cannot
  // park one on a customer it cannot see.
  const scope = customerScopeOf(actor);
  const validated = await validateContactInput(input, scope);
  if (!validated.ok) return validated;
  const value = validated.value;

  const custom = await resolveContactCustomValues(input);
  if (!custom.ok) return custom;
  const previousCustom =
    custom.fields.length > 0 ? await readCustomFieldValues('contact', contactId) : {};
  // Only the fields whose printed value changed: a save that touched nothing else must
  // not fill the trail with "unchanged" rows.
  const customChanges = custom.fields
    .map((field) => ({
      field: `cf_${field.key}`,
      previous: describeCustomFieldValue(field, previousCustom[field.key]),
      next: describeCustomFieldValue(field, custom.values[field.key]),
    }))
    .filter((change) => change.previous !== change.next);

  try {
    return await withTransaction(async (connection) => {
      const current = await queryOneOn<CurrentContact>(
        connection,
        `SELECT t.customer_id, cu.name AS customer_name, t.first_name, t.last_name, t.email, t.phone
           FROM contacts t
           JOIN customers cu ON cu.id = t.customer_id
          WHERE t.id = ?${scope ? ` AND ${scope.sql}` : ''}
          LIMIT 1`,
        [contactId, ...(scope?.params ?? [])]
      );
      if (!current) return { ok: false as const, error: 'That contact no longer exists.' };

      const changes: { field: string; previous: string | null; next: string | null }[] = [];
      if (value.firstName !== current.first_name) {
        changes.push({ field: 'first_name', previous: current.first_name, next: value.firstName });
      }
      if (value.lastName !== current.last_name) {
        changes.push({ field: 'last_name', previous: current.last_name, next: value.lastName });
      }
      if (value.email !== current.email) {
        changes.push({ field: 'email', previous: current.email, next: value.email });
      }
      if (value.phone !== current.phone) {
        changes.push({ field: 'phone', previous: current.phone, next: value.phone });
      }

      const moved = value.customerId !== current.customer_id;
      if (!moved && changes.length === 0 && customChanges.length === 0) {
        return { ok: true as const, id: contactId };
      }

      await runOn(
        connection,
        `UPDATE contacts
            SET customer_id = ?, first_name = ?, last_name = ?, email = ?, phone = ?
          WHERE id = ?`,
        [value.customerId, value.firstName, value.lastName, value.email, value.phone, contactId]
      );

      const name = contactName(value.firstName, value.lastName);

      // Where this person can be reached, before and after: the row they had under their old
      // customer is closed when the contact moves house, and the address they have now is opened
      // under the customer that keeps them (`lib/data/mail-linking`).
      const now = new Date();
      if (moved) {
        await rememberEmailAddressOn(connection, {
          customerId: current.customer_id,
          contactId,
          email: null,
          now,
        });
      }
      await rememberEmailAddressOn(connection, {
        customerId: value.customerId,
        contactId,
        email: value.email,
        now,
      });

      await writeCustomFieldValues(connection, 'contact', contactId, custom.fields, custom.values, actor.id);

      for (const change of customChanges) {
        await logFieldChangeOn(connection, {
          customerId: value.customerId,
          entityId: contactId,
          fieldName: change.field,
          previous: change.previous === '' ? null : change.previous,
          next: change.next === '' ? null : change.next,
          actorId: actor.id,
        });
      }

      if (moved) {
        // Both customers keep a note: the trail is per customer, so one row each side
        // is what makes the hand-over visible from either account.
        await logActivityOn(connection, {
          customerId: current.customer_id,
          action: 'CONTACT_MOVED',
          entityId: contactId,
          description: `Contact ${name} moved to ${value.customerName} by ${actor.name}`,
          actorId: actor.id,
        });
        await logActivityOn(connection, {
          customerId: value.customerId,
          action: 'CONTACT_MOVED',
          entityId: contactId,
          description: `Contact ${name} moved from ${current.customer_name} by ${actor.name}`,
          actorId: actor.id,
        });
      } else {
        for (const change of changes) {
          await logFieldChangeOn(connection, {
            customerId: value.customerId,
            entityId: contactId,
            fieldName: change.field,
            previous: change.previous,
            next: change.next,
            actorId: actor.id,
          });
        }
      }

      return { ok: true as const, id: contactId };
    });
  } catch (error) {
    console.error('[contacts] update failed', error);
    return { ok: false, error: 'Could not save the contact. Please try again.' };
  }
}

/** What one address edit did, or why it could not be made. */
export type ContactEmailResult =
  | {
      ok: true;
      /** The address as stored now; null when the field was cleared. */
      email: string | null;
      /** The address the contact had before this edit. */
      previous: string | null;
      /** The customer whose trail and address history this edit touched. */
      customerId: string;
    }
  | {
      ok: false;
      error: string;
      field?: string;
      /**
       * True when the contact itself is gone (deleted, or hidden by the account's scope).
       * The campaign page uses it to fall back to the customer's own address record instead
       * of reporting a dead end; a *validation* failure must never be retried elsewhere.
       */
      missing?: boolean;
    };

/**
 * Changes one contact's email and nothing else.
 *
 * The bounce report on a campaign corrects the address a person will be mailed at next
 * time; it must not touch their name, phone or custom fields, which is why it does not go
 * through `updateContact` (that one needs a whole valid form and would re-point the
 * contact's customer as a side effect of the picker's default).
 *
 * What it does share is the bookkeeping an address edit owes: the old address is closed and
 * the new one opened on `customer_email_addresses` (`rememberEmailAddressOn`), and one
 * `CONTACT_UPDATED` row lands on the customer's Updates trail — both inside the same
 * transaction, so the record, its mail history and its audit trail cannot disagree.
 */
export async function updateContactEmail(
  contactId: string,
  email: string
): Promise<ContactEmailResult> {
  const actor = await verifySession();
  const scope = customerScopeOf(actor);

  const trimmed = String(email ?? '').trim();
  if (trimmed.length > CONTACT_LIMITS.email) {
    return { ok: false, error: `Email is limited to ${CONTACT_LIMITS.email} characters.`, field: 'email' };
  }
  if (trimmed !== '' && !EMAIL_PATTERN.test(trimmed)) {
    return { ok: false, error: 'That does not look like an email address.', field: 'email' };
  }

  const next = trimmed === '' ? null : trimmed;

  try {
    return await withTransaction(async (connection) => {
      // The row is locked before it is read, so two corrections landing together cannot
      // both close the same address and both open a new one.
      const current = await queryOneOn<{
        customer_id: string;
        email: string | null;
      }>(
        connection,
        `SELECT t.customer_id, t.email
           FROM contacts t
           JOIN customers cu ON cu.id = t.customer_id
          WHERE t.id = ?${scope ? ` AND ${scope.sql}` : ''}
          LIMIT 1
          FOR UPDATE`,
        [contactId, ...(scope?.params ?? [])]
      );
      if (!current) {
        return { ok: false as const, error: 'That contact no longer exists.', missing: true };
      }

      // Nothing changed: leave the row, its mail history and the trail alone.
      if (current.email === next) {
        return {
          ok: true as const,
          email: current.email,
          previous: current.email,
          customerId: current.customer_id,
        };
      }

      await runOn(connection, 'UPDATE contacts SET email = ? WHERE id = ?', [next, contactId]);

      await rememberEmailAddressOn(connection, {
        customerId: current.customer_id,
        contactId,
        email: next,
        now: new Date(),
      });

      await logFieldChangeOn(connection, {
        customerId: current.customer_id,
        entityId: contactId,
        fieldName: 'email',
        previous: current.email,
        next,
        actorId: actor.id,
      });

      return {
        ok: true as const,
        email: next,
        previous: current.email,
        customerId: current.customer_id,
      };
    });
  } catch (error) {
    console.error('[contacts] email update failed', error);
    return { ok: false, error: 'Could not save the new address. Please try again.' };
  }
}

/** The rows a delete needs: the customer each contact hangs off, and its name for the trail. */
type DeletableContact = {
  id: string;
  customer_id: string;
  first_name: string | null;
  last_name: string;
};

/**
 * Deletes every named contact on an open transaction and writes one `CONTACT_DELETED`
 * row per contact to *its own* customer's trail.
 *
 * The rows are read (and locked) before the delete, so a trail row can never describe
 * a contact that was already gone, and the contacts and their trail rows are written
 * together — one transaction, or nothing. The contacts' comment tags cascade away
 * through `communication_mentions`.
 */
async function deleteContactsOn(
  connection: PoolConnection,
  actor: AuthUser,
  ids: string[]
): Promise<DeletableContact[]> {
  const rows = await queryRowsOn<DeletableContact>(
    connection,
    `SELECT id, customer_id, first_name, last_name
       FROM contacts
      WHERE id IN (${placeholders(ids)})
      FOR UPDATE`,
    ids
  );
  if (rows.length === 0) return [];

  const doomed = rows.map((row) => row.id);
  // `custom_field_values` has no foreign key to `contacts` (polymorphic `entity_id`),
  // so the contact's custom values are removed in the same transaction as the contact.
  await deleteCustomFieldValues(connection, 'contact', doomed);
  await runOn(connection, `DELETE FROM contacts WHERE id IN (${placeholders(doomed)})`, doomed);

  // One batched INSERT: a whole page of names would otherwise be a round trip each.
  const params: SqlParam[] = [];
  const tuples = rows.map((row) => {
    params.push(
      uuidv4(),
      row.customer_id,
      'CONTACT_DELETED',
      row.id,
      `Contact ${contactName(row.first_name, row.last_name)} deleted by ${actor.name}`,
      actor.id
    );
    return "(?, ?, ?, 'CONTACT', ?, ?, ?)";
  });

  await runOn(
    connection,
    `INSERT INTO customer_activity
       (id, customer_id, action, entity_type, entity_id, description, actor_id)
     VALUES ${tuples.join(', ')}`,
    params
  );

  return rows;
}

/**
 * Deletes one contact for good and records who removed it on the customer's trail.
 */
export async function deleteContact(
  contactId: string
): Promise<{ ok: true; customerId: string } | { ok: false; error: string }> {
  const actor = await verifySession();

  const [visible] = await visibleContactIds(actor, [contactId]);
  if (!visible) return { ok: false, error: 'That contact no longer exists.' };

  try {
    return await withTransaction(async (connection) => {
      const [deleted] = await deleteContactsOn(connection, actor, [visible]);
      if (!deleted) return { ok: false as const, error: 'That contact no longer exists.' };

      return { ok: true as const, customerId: deleted.customer_id };
    });
  } catch (error) {
    console.error('[contacts] delete failed', error);
    return { ok: false, error: 'Could not delete the contact. Please try again.' };
  }
}

/**
 * Deletes the selected contacts in one transaction — the table's bulk action.
 *
 * Returns the distinct customer ids the selection touched, so the caller can
 * revalidate exactly those records: each one's Contacts tab count and Updates trail
 * have changed.
 */
export async function deleteContacts(
  ids: string[]
): Promise<{ ok: true; deleted: number; customerIds: string[] } | { ok: false; error: string }> {
  const actor = await verifySession();
  const target = normalizeIds(ids);
  if (!target.ok) return target;

  const visible = await visibleContactIds(actor, target.ids);
  if (visible.length === 0) return { ok: true, deleted: 0, customerIds: [] };

  try {
    return await withTransaction(async (connection) => {
      const deleted = await deleteContactsOn(connection, actor, visible);

      return {
        ok: true as const,
        deleted: deleted.length,
        customerIds: Array.from(new Set(deleted.map((row) => row.customer_id))),
      };
    });
  } catch (error) {
    console.error('[contacts] bulk delete failed', error);
    return { ok: false, error: 'Could not delete the selected contacts. Please try again.' };
  }
}

