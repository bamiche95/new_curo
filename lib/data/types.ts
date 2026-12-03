/**
 * Shared shapes for the read-only data layer (no server-only imports here, so the
 * types can be used from anywhere).
 */

import type { CustomFieldValues } from '@/lib/custom-fields';
import type { QuoteLayout, QuoteLineValues, QuoteMoneyCell } from '@/lib/quote-layout';

export type PagedResult<TRow> = {
  rows: TRow[];
  total: number;
  page: number;
  pageCount: number;
};

/** A tag on a comment: a contact of the customer, or a colleague (a signed-in user). */
export type MentionRef = {
  kind: 'contact' | 'user';
  id: string;
  name: string;
};

export type CommunicationListItem = {
  id: string;
  content: string;
  communication_type: string;
  created_at: Date;
  customer_id: string;
  customer_name: string;
  account_no: string;
  author_name: string | null;
  /** Who wrote it — the only person who may delete it (null for unowned imports). */
  author_id: string | null;
  /** Who was tagged in this comment (empty for the rows imported from Vtiger). */
  mentions: MentionRef[];
};

export type CustomerListItem = {
  id: string;
  account_no: string;
  name: string;
  email: string | null;
  phone: string | null;
  communication_count: number;
  status_id: string | null;
  status_name: string | null;
  status_colour: string | null;
  industry_id: string | null;
  industry_name: string | null;
};

export type CustomerDetail = {
  id: string;
  account_no: string;
  name: string;
  email: string | null;
  phone: string | null;
  vtiger_account_id: number | null;
  status_id: string | null;
  status_name: string | null;
  status_colour: string | null;
  industry_id: string | null;
  industry_name: string | null;
  assigned_to: string | null;
  assigned_to_name: string | null;
  assigned_group_id: string | null;
  assigned_group_name: string | null;
  transport_customer_id: number | null;
  transport_sync_status: 'none' | 'pending' | 'linked' | 'error' | 'needs_review';
  transport_sync_error: string | null;
  transport_synced_at: Date | null;
  /** Set while the customer is archived (soft deleted) and pending a decision. */
  deleted_at: Date | null;
  deleted_by: string | null;
  /** The customer's primary address row (the one the address fields come from). */
  address_id: string | null;
  address: string | null;
  address_line2: string | null;
  town: string | null;
  city: string | null;
  county: string | null;
  postcode: string | null;
  country: string | null;
};

export type ContactRow = {
  id: string;
  first_name: string | null;
  last_name: string;
  email: string | null;
  phone: string | null;
};

export type AddressRow = {
  id: string;
  address_type: string;
  address: string;
  address_line2: string | null;
  town: string | null;
  city: string | null;
  county: string | null;
  postcode: string | null;
  country: string | null;
  is_default: number;
  source: string;
};

export type DocumentRow = {
  id: string;
  customer_id: string;
  title: string | null;
  /** The note that goes with the file, written on the add/edit form. */
  description: string | null;
  /** The name the reader uploaded. The file on disk is a uuid, so this is the only copy. */
  original_name: string | null;
  /** `<customer_id>/<uuid>.<ext>` — a key, resolved against the storage root. */
  document_path: string;
  storage_type: string;
  document_type: string | null;
  mime_type: string | null;
  file_size: number | null;
  /** NULL = does not expire. A DATETIME, so it carries an hour. */
  document_expiry_date: Date | null;
  created_at: Date;
  /** Who uploaded it; NULL once that account is gone. */
  created_by_name: string | null;
};

/** One document on its own record page, with the customer it belongs to. */
export type DocumentDetail = DocumentRow & {
  customer_name: string;
  customer_account_no: string | null;
  /** A document awaiting a decision is visible to an administrator previewing it. */
  delete_requested_at: Date | null;
  delete_requested_by_name: string | null;
};

/**
 * One row of the documents table: a document plus the customer it is filed under.
 *
 * The table lives on its own screen, so it has to say whose paperwork each file is —
 * the tab it grew out of could leave that to the page around it.
 */
export type DocumentListRow = DocumentRow & {
  customer_name: string;
  customer_account_no: string | null;
};

/**
 * One choice in the documents table's Type filter.
 *
 * `document_type` is the file's extension, upper-cased at upload, and there is no
 * lookup table behind it — so the options are the distinct values the table actually
 * holds, each with how many documents carry it.
 */
export type DocumentFilterOption = {
  id: string;
  name: string;
  colour: string | null;
  document_count: number;
};

/** One request on `/documents/to-be-deleted`. */
export type DocumentDeletionRow = {
  id: string;
  title: string | null;
  original_name: string | null;
  document_type: string | null;
  file_size: number | null;
  document_expiry_date: Date | null;
  created_at: Date;
  customer_id: string;
  customer_name: string;
  uploaded_by_name: string | null;
  delete_requested_at: Date;
  delete_requested_by_name: string | null;
};

/** One row of `document_deletion_log` — what happened to a document, and to whom. */
export type PurgedDocumentRow = {
  id: string;
  document_id: string;
  action: string;
  title: string | null;
  original_name: string | null;
  customer_id: string | null;
  customer_name: string | null;
  actor_name: string | null;
  created_at: Date;
};

export type QuoteRow = {
  id: string;
  quote_no: string | null;
  quote_name: string;
  quote_date: Date;
  valid_until: Date | null;
  status: string;
  amount: string | null;
  currency: string;
  notes: string | null;
  quote_type_name: string | null;
  created_by_name: string | null;
};

export type ActivityRow = {
  id: string;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  field_name: string | null;
  old_value: string | null;
  new_value: string | null;
  description: string | null;
  actor_name: string | null;
  created_at: Date;
};

export type LookupOption = {
  id: string;
  name: string;
  colour: string | null;
  customer_count: number;
  /** Set for the mixed people/groups list that fills the Assigned to picklist. */
  kind?: 'user' | 'group';
};

/**
 * One row of the industry lookup, plus how many live customers point at it.
 * Archived customers are not counted: they are pending a decision, and a delete
 * only unlinks the customers still in the book.
 */
export type IndustryRow = {
  id: string;
  code: string;
  name: string;
  sort_order: number;
  is_active: number;
  created_at: Date;
  /** How many customers a delete would leave with no industry. */
  customer_count: number;
};

/**
 * One row of the customer status lookup, plus how many live customers hold it.
 * Archived customers are not counted: a delete only unlinks the customers still
 * in the book.
 */
export type CustomerStatusRow = {
  id: string;
  code: string;
  name: string;
  /** CSS hex colour, or null for the badge's default grey. */
  colour: string | null;
  sort_order: number;
  is_active: number;
  created_at: Date;
  /** How many customers a delete would leave without a status. */
  customer_count: number;
};

/**
 * One row of the users screen, plus what deleting it would leave behind. The
 * counts come from the same foreign keys the delete triggers: the cascading ones
 * (saved views, comment tags, group memberships) are removed outright, and
 * `customers.assigned_to` is nulled — so a delete never destroys a customer.
 */
export type UserRow = {
  id: string;
  /** `first_name` and `last_name` joined — the one-cell form every other screen reads. */
  name: string;
  /** The two parts the users screen edits and the signature prints. NULL on a row nobody split. */
  first_name: string | null;
  last_name: string | null;
  email: string;
  /** Printed under their name in the email signature; NULL when nobody has written one. */
  job_title: string | null;
  is_admin: number;
  must_change_password: number;
  /** True once a password has been set; a NULL hash means the account cannot sign in. */
  has_password: number;
  /** Set while the account is locked out after repeated failed sign-ins. */
  locked_until: Date | null;
  /** Resolved in SQL (`locked_until > NOW()`) so the server and the browser agree. */
  is_locked: number;
  last_login_at: Date | null;
  password_changed_at: Date | null;
  vtiger_user_id: number | null;
  /** Customers they own: a delete leaves those customers unassigned. */
  customers_owned: number;
  /** Fields below are destroyed by a delete (ON DELETE CASCADE). */
  saved_views: number;
  comment_tags: number;
  group_memberships: number;
};

/** One row of the administrator-only Archived customers review screen. */
export type ArchivedCustomerRow = {
  id: string;
  name: string;
  account_no: string;
  deleted_at: Date;
  deleted_by_name: string | null;
  /** What a permanent delete would take with it. */
  contacts: number;
  communications: number;
  addresses: number;
  quotes: number;
  documents: number;
};

/** A permanent deletion, read back from `customer_deletion_log`. */
export type PurgedCustomerRow = {
  id: string;
  name: string;
  account_no: string | null;
  actor_name: string | null;
  created_at: Date;
  contacts: number;
  communications: number;
  addresses: number;
  quotes: number;
  documents: number;
};

/** One row of the flexible customer data table (every column the registry can show). */
export type CustomerTableRow = {
  id: string;
  name: string;
  account_no: string;
  status_id: string | null;
  status_name: string | null;
  status_colour: string | null;
  industry_id: string | null;
  industry_name: string | null;
  assigned_to: string | null;
  assigned_to_name: string | null;
  assigned_group_id: string | null;
  assigned_group_name: string | null;
  address: string | null;
  address_line2: string | null;
  town: string | null;
  city: string | null;
  county: string | null;
  postcode: string | null;
  country: string | null;
  email: string | null;
  phone: string | null;
  communications: number;
  vtiger: number | null;
  /**
   * Administrator-defined values, keyed by field key. Only present when one of the
   * table's visible columns is a custom field, so a table without them reads exactly
   * as it did before this feature existed.
   */
  custom?: CustomFieldValues;
};

/** A saved table view, already parsed out of its JSON columns. */
export type SavedViewRow = {
  id: string;
  name: string;
  is_default: number;
  page_size: number;
  columns: string[];
  filters: Record<string, string[]>;
  ranges: Record<string, { min?: number; max?: number }>;
  sort: { key: string; dir: 'asc' | 'desc' } | null;
  updated_at: Date;
};

/**
 * A saved report belonging to one user (`user_saved_reports`).
 *
 * Its `config` is the report itself — columns, filters, grouping, measures, sort, the
 * row toggles — exactly as `stateToSavedReportConfig` wrote it, and is left unparsed
 * here so `lib/data/reports.ts` can hand it to `savedReportToState`, which validates
 * every part of it against the field registry.
 */
export type SavedReportRow = {
  id: string;
  name: string;
  entity: string;
  is_default: number;
  config: unknown;
  updated_at: Date;
};


/** One row of the flexible contacts data table (every column the registry can show). */
export type ContactTableRow = {
  id: string;
  first_name: string | null;
  last_name: string;
  email: string | null;
  phone: string | null;
  /** The customer this contact is attached to. */
  customer_id: string;
  customer_name: string;
  customer_account_no: string;
  vtiger: number | null;
  /** Administrator-defined values, keyed by field key (only when a custom column is shown). */
  custom?: CustomFieldValues;
};

/** A contact on its own record page (the same fields as a table row). */
export type ContactDetail = ContactTableRow;

/** One person a record's email window can be addressed to. `id: null` is the account itself. */
export type RecordMailRecipient = {
  id: string | null;
  name: string;
  email: string;
};

/**
 * Everything the "Email" window on a customer or a contact opens with.
 *
 * Read from the record rather than from the screen, so the same window appears whether it was
 * opened from the customer's page or from one of their contacts' (`lib/data/record-mail`).
 */
export type RecordMailContext = {
  customerId: string;
  /** The contact whose page opened the window, or null on a customer's page. */
  contactId: string | null;
  /** The record the window belongs to: the customer's name, or the contact's. */
  recordName: string;
  customerName: string;
  /** The customer's people, by surname, with the account's own address last. */
  recipients: RecordMailRecipient[];
  /** Who the window opens addressed to, or null when nobody on the account has an address. */
  primary: RecordMailRecipient | null;
  /** The mailbox the message would leave from: the sender's own when they have one. */
  mailbox: { id: string; name: string; email: string } | null;
  subject: string;
  /** The first draft, already carrying the greeting and the mailbox's signature. */
  html: string;
};

/** One choice in the "attach to customer" picker. */
export type ContactOption = {
  id: string;
  name: string;
  account_no: string;
};

export type CustomerFilters = {
  search?: string;
  /** A customer_id_statuses id, or the literal `none` for "no status set". */
  statusId?: string;
  industryId?: string;
};

/** One row of the flexible quotes data table (every column the registry can show). */
export type QuoteTableRow = {
  id: string;
  /** The business number, `RM####` from RM3000 (NULL for a legacy row without one). */
  quote_no: string | null;
  quote_name: string;
  quote_date: Date;
  valid_until: Date | null;
  status: string;
  quote_type_name: string | null;
  /** DECIMAL columns arrive from mysql2 as strings. */
  amount: string | null;
  currency: string;
  /** The contact the quote was raised for, so the cell can link through. */
  contact_id: string | null;
  contact_name: string | null;
  customer_id: string;
  customer_name: string;
  created_by_name: string | null;
  created_by_email: string | null;
  created_at: Date;
  /** The legacy CRM's quote id, NULL until the legacy quotes are imported. */
  vtiger: number | null;
  /** Administrator-defined values, keyed by field key (only when a custom column is shown). */
  custom?: CustomFieldValues;
};

/**
 * One choice in a table's picklist filter. `LookupOption` plus a quote count: the
 * customers table counts customers behind each value, the quotes table quotes.
 */
export type QuoteFilterOption = {
  id: string;
  name: string;
  colour: string | null;
  quote_count: number;
};

/**
 * A quote an administrator has been asked to delete (`quotes.delete_requested_at`).
 * It is hidden from every other screen until the request is approved or denied.
 */
export type QuoteDeletionRow = {
  id: string;
  quote_no: string | null;
  quote_name: string;
  quote_date: Date;
  status: string;
  /** DECIMAL columns arrive from mysql2 as strings. */
  amount: string | null;
  currency: string;
  customer_id: string;
  customer_name: string;
  contact_name: string | null;
  /** When the mark was made — the review list is ordered by it. */
  delete_requested_at: Date | null;
  delete_requested_by_name: string | null;
};

/**
 * A quote that has been deleted for good, read from `quote_deletion_log`
 * (`action = 'DELETED'`) — the quote itself is gone, so only this record remains.
 */
export type PurgedQuoteRow = {
  id: string;
  quote_no: string | null;
  quote_name: string | null;
  customer_name: string | null;
  actor_name: string | null;
  /** How many `quote_items` rows the delete destroyed. */
  items: number;
  created_at: Date;
};

/**
 * One row of the mirrored product catalogue (`products`, see
 * `scripts/sql/004_quote_catalogue.sql`). Mirrors Vtiger's `vtiger_products` with
 * the `vtiger_productcf` custom fields folded in — the names are the app's.
 */
export type ProductRow = {
  id: string;
  product_no: string | null;
  name: string;
  part_number: string | null;
  category: string | null;
  manufacturer: string | null;
  /** Vtiger's `Type` (a multi-select, values separated by `|##|`). */
  product_type: string | null;
  container: string | null;
  container_type: string | null;
  transport: string | null;
  charge: string | null;
  rebate: string | null;
  ewc_codes: string | null;
  scheduled_frequency: string | null;
  usage_unit: string | null;
  unit_price: string;
  purchase_cost: string | null;
  commission_rate: string;
  qty_per_unit: string;
  qty_in_stock: string;
  reorder_level: number;
  tax_class: string | null;
  website: string | null;
  description: string | null;
  /** Vtiger's `discontinued` read as this instance means it: 1 = active. */
  is_active: number;
  sales_start_date: Date | null;
  sales_end_date: Date | null;
  source: string;
  vtiger_product_id: number | null;
  created_by: string | null;
  created_at: Date;
  modified_by: string | null;
  modified_at: Date;
};

/** One row of the mirrored service catalogue (`services`). See `ProductRow`. */
export type ServiceRow = {
  id: string;
  service_no: string | null;
  name: string;
  category: string | null;
  service_type: string | null;
  /** Vtiger's `Unit` — not the same field as `usage_unit`. */
  unit: string | null;
  usage_unit: string | null;
  container: string | null;
  container_type: string | null;
  transport: string | null;
  charge: string | null;
  rebate: string | null;
  scheduled_collection: string | null;
  disposal_charge_per_tonne: string | null;
  agreed_weight: string | null;
  rental_per_day: string | null;
  extra_lifts: string | null;
  trans_and_service_charges: string | null;
  doc_charge: string | null;
  ea_note_charge: string | null;
  wasted_journey_charge: string | null;
  quantity: string | null;
  quantities: string | null;
  delivery_date: Date | null;
  qty_per_unit: string;
  unit_price: string;
  purchase_cost: string | null;
  commission_rate: string;
  tax_class: string | null;
  website: string | null;
  description: string | null;
  is_active: number;
  sales_start_date: Date | null;
  sales_end_date: Date | null;
  source: string;
  vtiger_service_id: number | null;
  created_by: string | null;
  created_at: Date;
  modified_by: string | null;
  modified_at: Date;
};

/**
 * One line of a quote (`quote_items`). `item_type` says which catalogue table the
 * line points at — a free-text line has neither id and carries its own name.
 */
export type QuoteItemRow = {
  id: string;
  quote_id: string;
  line_no: number;
  item_type: string;
  product_id: string | null;
  service_id: string | null;
  item_name: string | null;
  description: string | null;
  comment: string | null;
  quantity: string;
  unit_price: string;
  discount_percent: string | null;
  discount_amount: string | null;
  line_total: string | null;
  vtiger_lineitem_id: number | null;
  created_at: Date;
  modified_at: Date;
};


/** One choice in the quote builder's quote-type picker. */
export type QuoteTypeOption = {
  id: string;
  code: string;
  name: string;
  /**
   * Already resolved: the registry first, the type's own `layout` JSON second (see
   * `lib/quote-layout.ts`), so the form can swap its line-item table without a
   * round trip.
   */
  layout: QuoteLayout;
};

/** A contact a quote can be addressed to (`Attention:`, `Hello …`). */
export type QuoteContactOption = {
  id: string;
  name: string;
  first_name: string | null;
  email: string | null;
};

/** What the create form fills in the moment a customer is picked. */
export type QuoteCustomerContext = {
  customer: ContactOption;
  /** Prefill for the printed "Site address": the customer's default address parts. */
  siteAddress: string;
  contacts: QuoteContactOption[];
  /** The contact the quote opens on (the first one), or null when there are none. */
  defaultContactId: string | null;
};

/** One catalogue item (`products` ∪ `services`) as the line editor's picker shows it. */
export type CatalogueItemOption = {
  id: string;
  kind: 'PRODUCT' | 'SERVICE';
  name: string;
  /** `products.product_no` / `services.service_no`. */
  reference: string | null;
  unit: string | null;
  /** The free-text money-ish fields a money cell may prefill from. */
  charge: string | null;
  rebate: string | null;
  transport: string | null;
  disposal_charge_per_tonne: string | null;
  trans_and_service_charges: string | null;
};

/** One line of a saved quote, as the print view renders it. */
export type QuoteDocumentLine = {
  line_no: number;
  /** The printed item name. */
  itemName: string;
  description: string;
  /** The layout's TEXT cells, by column key. */
  texts: Record<string, string>;
  /** The layout's MONEY cells, by column key. */
  money: Record<string, QuoteMoneyCell>;
};

/**
 * A whole quote document in one read: the header, the text areas, the customer and
 * contact it was raised for, who wrote it, and every line with its cells.
 */
export type QuoteDocument = {
  id: string;
  quote_no: string | null;
  quote_name: string;
  /** The heading over the table; falls back to the layout's when NULL. */
  document_heading: string | null;
  /** The opening line; falls back to `Hello <first name>,`. */
  greeting: string | null;
  main_body: string | null;
  notes: string | null;
  terms_conditions: string | null;
  /** The columns the money sits in, as recorded at save (`Cost / Transport`). */
  price_heading: string | null;
  /** The printed "Site address". */
  site_address: string | null;
  quote_date: Date;
  valid_until: Date | null;
  status: string;
  amount: string | null;
  currency: string;
  /** NULL for a quote raised without a type — the fallback layout is used. */
  quote_type: { id: string; code: string | null; name: string | null; layout: unknown } | null;
  customer: { id: string; name: string; account_no: string };
  contact: { id: string; name: string; first_name: string | null; email: string | null } | null;
  owner: { name: string | null; email: string | null } | null;
  created_at: Date;
  lines: QuoteDocumentLine[];
  /**
   * The mark-for-delete stamp. Only the record page uses it: it decides whether the
   * quote is announced as waiting for an administrator's decision (and whether the
   * Edit button is offered at all).
   */
  delete_requested_at: Date | null;
  delete_requested_by_name: string | null;
};

/**
 * Everything the edit form opens with: the stored header, the quote's own type (so a
 * type switched off after the fact still opens with the columns it printed) and the
 * lines, read back through the layout exactly as the create form would have sent them.
 */
export type QuoteEditData = {
  id: string;
  quote_no: string | null;
  customerId: string;
  customerName: string;
  customerAccountNo: string;
  /** Who raised the quote; NULL on a legacy row that has no creator recorded. */
  owner: { name: string | null; email: string | null } | null;
  type: QuoteTypeOption | null;
  contactId: string | null;
  quoteName: string;
  documentHeading: string | null;
  greeting: string | null;
  mainBody: string | null;
  notes: string | null;
  termsConditions: string | null;
  siteAddress: string | null;
  /** `yyyy-mm-dd`, ready for a date input. */
  quoteDate: string;
  /** `yyyy-mm-dd`, or empty when the quote never expires. */
  validUntil: string;
  status: string;
  /** The stored amount as typed; empty when the quote carries none. */
  amount: string;
  lines: QuoteLineValues[];
};

/**
 * One account on `/settings/access`: what it may see today, and the two halves of a
 * narrowed view (the customers assigned to it, and those assigned to its groups).
 *
 * `visible_customers` is computed live from the same predicate the tables use, so the
 * screen can promise exactly the number of customers that account would find — not an
 * estimate from a stored tally that could drift.
 */
export type AccessRow = {
  id: string;
  name: string;
  email: string;
  is_admin: number;
  can_view_all_customers: number;
  /** How many active customers this account would see right now. */
  visible_customers: number;
  /** Customers assigned to this account personally. */
  own_customers: number;
  /** Named groups it belongs to, and how many assignments those groups carry. */
  group_names: string[];
  group_customers: number;
  /**
   * The newest change recorded in `user_access_changes` for this account, or `null` when
   * the switch has never been changed from `/settings/access`. On a narrowed account a
   * `null` here is the tell that the flag was set outside this screen — the restriction
   * is real, but nothing says who made it or when.
   */
  last_changed_at: Date | null;
  last_changed_by: string | null;
  last_change_scope: 'all' | 'restricted' | null;
};

/** One administrator's change of an account's scope, newest first. */
export type AccessChangeRow = {
  id: string;
  user_name: string;
  actor_name: string | null;
  previous_scope: 'all' | 'restricted';
  next_scope: 'all' | 'restricted';
  changed_at: Date;
};

/**
 * One event on the calendar, as the grid, the day list and its dialog all read it.
 *
 * `starts_on` is `YYYY-MM-DD` and `start_time` is `HH:MM` — both formatted in SQL, so
 * nothing on the way to the browser passes through a `Date` and a timezone (see
 * `lib/calendar-days.ts`). The customer and contact are optional: an event need not be about
 * one.
 *
 * An event is **private**: this row reaches the reader because they wrote it, because they are
 * an administrator, or because its author shared it with them (`shared_with`). That decision is
 * made in the query (`lib/data/calendar.ts`), not here — this type only carries the answer.
 */
export type CalendarEventItem = {
  id: string;
  title: string;
  notes: string | null;
  /** The day it sits on, `YYYY-MM-DD`. */
  starts_on: string;
  /** The hour it starts, `HH:MM`, or `null` for "sometime that day". */
  start_time: string | null;
  status: 'scheduled' | 'done';
  completed_at: Date | null;
  customer_id: string | null;
  customer_name: string | null;
  customer_account_no: string | null;
  contact_id: string | null;
  contact_name: string | null;
  created_by: string | null;
  created_by_name: string | null;
  /** The leads ticked for this event, ascending (30, 14, 2, 1). */
  reminder_leads: number[];
  /**
   * The colleagues this event has been shared with, by name.
   *
   * The author is never in here — being the author already means seeing it — and neither is
   * anybody whose account has since been deleted.
   */
  shared_with: CalendarSharee[];
  /**
   * Whether the reader may change this event: the author, or an administrator.
   *
   * Computed once by the query that read the row, and read by both the dialog (which buttons to
   * draw) and the write paths (which refuse). The dialog is a convenience — the data layer
   * re-checks, because a Server Action is reachable by direct POST.
   */
  can_edit: boolean;
  created_at: Date;
};

/** One colleague an event may be shared with, or already is. */
export type CalendarSharee = { id: string; name: string };


/** One contact of a customer, for the event form's `Attention:` picker. */
export type CalendarContactOption = { id: string; name: string };

/**
 * One reminder a person owes an answer to, as `/api/calendar/reminders` reports it.
 *
 * `lead_days` is the tightest lead that has come due rather than acknowledged, which is why
 * a laptop that has been off for a week gets one line per event and not four.
 */
export type CalendarReminder = {
  eventId: string;
  title: string;
  startsOn: string;
  startTime: string | null;
  /** Whole days from today to the event, never negative — a past event never fires. */
  daysUntil: number;
  leadDays: number;
  customerId: string | null;
  customerName: string | null;
  customerAccountNo: string | null;
  contactName: string | null;
  /**
   * True when this person is the one who added the appointment today.
   *
   * It is still counted, because the sidebar badge has to be honest about what is outstanding
   * and an appointment written at nine o'clock is genuinely there. The dialog is what leaves it
   * alone until tomorrow: writing an appointment is not a reason to be interrupted by it. A
   * `created_by` that has since been emptied is never anybody's.
   */
  createdToday: boolean;
};

/** What the poll answers with: the modal and the sidebar badge read the same numbers. */
export type CalendarReminderFeed = {
  /** The server's day, `YYYY-MM-DD`. The browser never decides what "today" is. */
  today: string;
  /**
   * Every outstanding reminder, including one this person added today — the badge is read as
   * "what is still owed an answer", so the dialog's own quiet spell must not shrink it.
   */
  dueCount: number;
  reminders: CalendarReminder[];
};

/**
 * One document the person owes an answer to, as `/api/documents/alerts` reports it.
 *
 * `expiresAt` travels as `YYYY-MM-DDTHH:mm` — the shape `lib/document-expiry.ts` reads and the
 * one the browser compares against its own clock — because a document's expiry carries an hour
 * and an ISO string would shift it by the machine's UTC offset.
 */
export type DocumentExpiryAlert = {
  documentId: string;
  /** The title, or the uploaded file's name when nobody gave it one. Never empty. */
  title: string;
  originalName: string | null;
  documentType: string | null;
  customerId: string;
  customerName: string;
  customerAccountNo: string | null;
  /** The expiry, as `YYYY-MM-DDTHH:mm` in the office's own time. */
  expiresAt: string;
};

/**
 * What the expiry poll answers with: the modal and the sidebar badge read the same numbers.
 *
 * `total` is counted, not measured from `alerts`: the rows are capped so a person with two
 * hundred lapsed certificates is not sent two hundred lines, while the badge beside **Documents**
 * still says how many there really are.
 */
export type DocumentExpiryFeed = {
  /** The server's day, `YYYY-MM-DD`. The browser never decides what today is. */
  today: string;
  /** Everything inside the window that is still owed an answer, capped or not. */
  total: number;
  alerts: DocumentExpiryAlert[];
};


