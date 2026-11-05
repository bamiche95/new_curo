This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Curo CRM application

JWT-authenticated Next.js 16 dashboard built on the migrated Vtiger data
(`curo_next_db`: `customers`, `contacts`, `communications`, `quotes`, `products`, `services`, `users`).

### First-time setup

```bash
npm install
# Copy .env.example to .env and fill in the DB credentials + JWT_SECRET
npm run db:migrate-auth                       # adds the auth columns to `users`
npm run db:seed-password -- --email you@example.com --password "Str0ng!Pass"
npm run dev
```

Generate a signing secret with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

### Authentication

- `users.password_hash` stores a bcrypt (cost 12) hash. A `NULL` hash means
  "no password set" and that account cannot sign in.
- A successful login signs an HS256 JWT (`jose`) and stores it in the
  `curo_session` cookie: `HttpOnly`, `SameSite=Lax`, `Secure` in production,
  7 day TTL (`SESSION_TTL_DAYS`).
- `proxy.ts` — Next.js 16's replacement for `middleware.ts` — performs the
  optimistic check: unauthenticated page requests are redirected to
  `/login?next=…`, and `/api/*` returns `401` JSON.
- `lib/auth/dal.ts` is the authoritative check. Pages, Server Actions and Route
  Handlers re-verify the token against the database, including
  `users.token_version`, so a password change or administrator reset instantly
  invalidates previously issued tokens.
- Brute force protection: 5 failed attempts lock an account for 15 minutes
  (`failed_attempts` / `locked_until`).

### Transport bridge (RECMAN)

A live CRM customer is paired with a RECMAN transport customer through
`transport_app.crm_customer_links` (`company_id = 1`). The CRM only stores the
pairing state (`transport_customer_id`, `transport_sync_status`,
`transport_sync_error`, `transport_synced_at`); it never writes into the
transport schema.

1. Apply the CRM migration: `npm run db:migrate-transport-bridge`.
2. Apply the transport migration from `D:\transport-app`:
   `node scratch/run_crm_bridge_migration.js`.
3. Set `TRANSPORT_API_URL` and `TRANSPORT_BRIDGE_SECRET` in this app's `.env`.
   The transport app needs the same secret as `TRANSPORT_BRIDGE_SECRET` plus
   `CRM_BRIDGE_URL`.
4. Run transport on `:3000` and the CRM on `:3001` during local development.

A customer is provisioned automatically when its status is marked
`syncs_to_transport` (the `Customer` status is seeded with that flag). Exact
name + normalised postcode links an existing transport customer; name-only or
duplicate matches produce `needs_review` with ranked candidates on the
customer's **Jobs** tab. Transport failures leave the CRM save intact and show
a retry on that tab.

Job requests are raised from the Jobs tab, stored in `transport_app.job_requests`
with the CRM-generated `request_id` as the idempotency key, and approved or
rejected by an administrator on the transport app's `/job-requests` page.
Approval creates the real `jobs` row and records the request's
`transport_job_id`.

### Customer data table

`/customers` is a flexible, server-driven data table built on **TanStack Table v9** (headless, so the
markup and styling stay Tailwind):

- **Columns are data, not markup.** Add or remove an entry in `CUSTOMER_COLUMNS`
  (`lib/customer-query.ts`) with a label, a filter kind (`text`, `select`, `number`) and — to make the cell
  editable in place — an `edit` block (`kind`, `required`/`nullable`, `maxLength`, `options`); the table,
  its header filters, the column picker and the inline editors all follow. The SQL side lives in
  `lib/data/customers.ts` (`SORT_SQL`, `TEXT_FILTER_SQL`, `ADDRESS_FILTER_SQL`, `NUMERIC_FILTER_SQL`).
- **Filtering, sorting and paging run in MySQL**, driven entirely by the URL, so every view is
  shareable and survives a refresh. Values within one column are OR'd, columns are AND'd. With no
  sort of your own the table opens **A→Z on Account** (`DEFAULT_SORT` in `lib/customer-query.ts`).
- **Filters live in a second header row**, directly under the column labels, inside one `next/form`
  GET form (native fields, client-side navigation on submit). Text columns take chips (type + Enter
  adds a value, × removes one), Status/Industry a multi-checkbox dropdown, Comms/Vtiger # a Min–Max
  range. **Search** applies the whole row (Enter in a text field adds a chip); **Clear** drops every
  filter while keeping your sort, columns, page size and active view. Both header rows stay pinned
  while the table body scrolls.
- **Whole-row click-through**: the Account cell carries an absolute overlay link, so the whole row
  navigates to the customer while remaining a single real link (keyboard, right-click, new tab).
- **Owner, from Vtiger**: `assigned_to` / `assigned_group_id` mirror `vtiger_crmentity.smownerid`, which is
  *either* a person or a group — hence one "Assigned to" cell that shows the name, a `group` tag, or `—`,
  a People/Groups picklist, and an "Unassigned" filter. Groups live in `assignment_groups` (imported from
  `vtiger_groups`; Vtiger's "Delete"/"Archived Contacts" style groups land `is_active = 0`, so they stay
  out of the pickers while their customers keep the real owner) and membership in
  `assignment_group_members`, derived from Vtiger's `vtiger_group2role` + `vtiger_user2role` as a
  best-effort snapshot (`source = 'VTIGER'`, maintained by hand afterwards — only Loop, Delete and
  RML SUPPLIES have roles to derive from). Backfilled by `npm run db:backfill-vtiger -- --assignment`,
  which only fills customers that have no owner yet, so an in-app reassignment survives a re-run.
- **Inline editing**: hover a cell and a pencil appears (also on keyboard focus, and always on touch
  devices). Text columns (`name`, `account_no`, `email`, `phone`, `town`, `county`, `postcode`) open a
  field; the picklists (`status`, `industry`) open a dropdown of the active lookups. Enter or ✓ saves,
  Escape or ✕ cancels, and clicking away saves only when something changed. The server re-validates
  against the column registry (`edit` in `lib/customer-query.ts`) — required fields, lengths, email
  shape, live lookup ids and the unique account number — and writes the change plus its
  `customer_activity` audit row in one transaction, so every edit shows up in the customer page's
  activity trail. `town`/`county`/`postcode` update the customer's default address and are stamped
  `source = 'MANUAL'`, which keeps a `npm run db:backfill-vtiger` re-run from overwriting them.
  `Comms` (a computed count) and `Vtiger #` (the legacy CRM's unique account id) stay read-only.
- **Archive & permanent delete**: every row carries a checkbox, and the **Archive** button next to the
  filters stays disabled until something is selected (select-all covers the current page). Archiving is a
  **soft delete** any signed-in user can do: the customer leaves the table, the dashboard, the picklists
  and its own page, nothing is destroyed, and the change is recorded in `customer_deletion_log`
  (`ARCHIVED`) with the child counts. Administrators get an **Archived** nav link to `/customers/archived` —
  and, for the quote queue, a **To be deleted** link to `/quotes/to-be-deleted` —
  where they can restore a customer or delete it permanently — the only irreversible step, which cascades
  into contacts, addresses, quotes, documents, communications and the activity trail and writes a `PURGED`
  log row (counts + actor) that outlives the customer.
- **Who is an administrator** is `users.is_admin`, copied from Vtiger's `vtiger_users.is_admin`
  (`'on'`/`'off'`) by `npm run db:backfill-vtiger -- --admins` — 6 users today. The flag gates the
  Archived page and `/quotes/to-be-deleted` (and everything those two screens do, including deleting a
  quote outright); everything else stays open to any signed-in user.
- **Creating and editing**: `New customer` in the table toolbar opens `/customers/new`, and every
  record has an `Edit customer` button leading to `/customers/[id]/edit`. Both use the same form —
  account name (the only required field), email, phone, status, industry, owner and a primary-address
  block. There is **no account-number field**: numbers are internal bookkeeping (the legacy
  `account_no` column stays valid), so the next free one is allocated automatically. Address line is
  required as soon as any other address field is filled (the column is `NOT NULL`), the first save
  creates the customer's default address (`source = 'MANUAL'`), and every change is written to the
  activity trail — `CREATED` on create, one row per changed field on edit, with lookup ids resolved to
  names.
- **Customer record page** (`/customers/[id]`): a horizontal tab strip — **Details · Contacts ·
  Quotes · Jobs · Updates · Comments · Documents** — driven by `?tab=…`, so every tab is a shareable
  deep link and only the active tab's data is fetched. **Details** shows every customer field
  (including the address lines) with the same inline pencil as the table, plus the addresses list;
  **Updates** is the audit trail and **Comments** the communication timeline, which carries the composer:
  write an update, type `@` (or press *Tag person or contact*) and pick from the **People** (colleagues) and
  **Contacts** (this customer's) list — the tag becomes an `@Name` token plus a removable chip, and is stored in
  `communication_mentions` (one row per tagged target, indexed for later queries) rather than only in the text.
  Tags are re-validated server-side (a contact must belong to that customer, a colleague must exist), the
  comment, its tags and a `COMMENT_ADDED` audit row land in one transaction, and a saved comment is confirmed by
  appearing at the top of the timeline. The person who **wrote** a comment — and only they — can delete it: the
  row and its tags go, and the trail keeps a `COMMENT_DELETED` entry with a snippet of what was removed and who
  it had tagged. Contacts are edited on their own record (`/contacts/[id]`); the **Quotes** tab raises a new quote
  with the account already selected, each row opens the quote's record (`/quotes/[id]`) with a **Print** link
  straight to the document — and every row carries a
  checkbox so a selection can be deleted — outright by an administrator, or *marked for deletion* by anyone else
  (see [Deleting quotes](#deleting-quotes)) — while **Documents** is the customer's file library: upload,
  preview in place, download, edit and mark for deletion (see [Documents](#documents)), and **Jobs** is a
  placeholder until that module exists.
- **Saved views** live in `user_saved_views` — columns, filters, sort and page size per user. A view
  flagged `is_default` loads automatically when `/customers` is opened with no state of your own.
  Views are private to their owner and names are unique per user + entity. Sorting stays yours: while
  a view is open the URL pins `sort`/`dir`, so clicking a header always beats the view's stored sort.
  The sidebar lists only the views you saved, under a pinned **All customers** row that is the built-in
  table — no filters, default columns and sort — and the table's fallback whenever no view applies.
  **+ New** opens a name form and saves what is on screen as an additional view, so a second view can be
  created without leaving — or overwriting — the one that is open; the pencil edits the open view and
  holds **Make default** and **Delete**. With no views at all, or after the open view is deleted, the
  table renders those built-in defaults rather than an empty screen; an empty `view=` asks for the same
  plain table even when a default view exists.

| URL parameter | Meaning |
| --- | --- |
| `f.<column>=<value>` (repeatable) | text `LIKE %value%` or a lookup id; repeat the key to OR values |
| `n.<column>.min` / `n.<column>.max` | numeric range (e.g. `n.communications.min=5`) |
| `sort` / `dir` | sort column and direction (always written while a view is open) |
| `cols` | comma-separated visible columns, in order |
| `size` / `page` | page size (10/25/50/100) and page number |
| `view` | saved view id to apply; an empty `view=` forces the plain table even when a default view exists (the **All customers** row and Clear both write it) |

### Contacts data table

`/contacts` is the same registry-driven table as `/customers` — `lib/table-query.ts` holds the shared machinery
(registry types, URL ⇄ state, saved-view expansion) and `lib/contact-query.ts` holds the contacts registry — so it
filters, sorts and pages in MySQL and keeps every bit of its state in the URL:

- **Columns are data.** `CONTACT_COLUMNS` (`lib/contact-query.ts`) drives the table, its header filters and the
  column picker; the matching SQL lives in `lib/data/contacts.ts` (`SORT_SQL`, `TEXT_FILTER_SQL`,
  `NUMERIC_FILTER_SQL`). Visible by default: **Contact** (first + last, and the row's link), **Account** — the
  customer the contact is attached to, linking through to `/customers/[id]` — **Email** and **Phone**; First name,
  Last name, Account # and Vtiger # are one click away. Nothing is inline-editable (a contact is changed on its
  form), so no column carries an `edit` block.
- **The URL contract is identical** to `/customers`: `f.<column>=<value>`, `n.<column>.min|max`, `sort`, `dir`,
  `cols`, `size`, `page` — minus `view`, because this table has no saved views.
- A contact of an **archived customer** is hidden with its customer: the query joins `customers` and requires
  `deleted_at IS NULL`, exactly like the customers table.
- `/contacts/new` and `/contacts/[id]/edit` share `components/contact-form.tsx`. A contact must belong to a
  customer and there are ~4,700 of them, so the attach field is a debounced search combobox
  (`components/customer-picker.tsx` → `searchCustomersAction`, matching name or account number 20 at a time) that
  submits a plain hidden `customerId` and re-checks it server-side. `?customer=<id>` pre-attaches an account, which
  is how the customer's Contacts tab links here.
- `/contacts/[id]` shows the contact and, first thing, **the customer it is attached to**.
- **A checkbox column with a bulk delete.** Selecting rows (or *select all on this page*) and pressing **Delete**
  asks for a `window.confirm` naming the count first; the action refuses a selection over 500 ids and re-checks every
  id server-side, so a stale selection cannot remove the wrong row. Each removal is recorded on its owner's trail,
  exactly like the single delete on the edit page, and the selection clears itself because the row set changed.
- **Contact changes are recorded on the customer's trail**, not one of their own: `customer_activity` rows with
  `entity_type = 'CONTACT'` and the contact's id — `CONTACT_CREATED`, one `CONTACT_UPDATED` per changed field
  (old → new value), `CONTACT_MOVED` on *both* customers when a contact is re-attached, and `CONTACT_DELETED` when
  it is removed (its comment tags cascade away through `communication_mentions`). They show on that customer's
  Updates tab — the change and its trail row are always written in one transaction.
- **Quote changes are recorded the same way, but kept apart in the detail.** A save writes `QUOTE_UPDATED` — one
  summary row, plus a row per changed header field, tagged `entity_type = 'QUOTE'` with the quote's id — and
  `QUOTE_MOVED` on *both* customers when a quote is re-pointed at another account. A customer's Updates tab leaves
  the field-level rows out (`TRAIL_VISIBLE` in `lib/data/customers.ts`), because they are the quote's own history, so
  a save shows up there once and the detail lives on the quote. See [Editing a quote](#editing-a-quote).

### Quotes data table

`/quotes` is the third registry-driven table — same shared machinery (`lib/table-query.ts`), its own registry in
`lib/quote-query.ts` and its SQL in `lib/data/quotes.ts` — and nothing on it is inline-editable: a quote is raised
on its own screen (`/quotes/new`) and changed on its own form (`/quotes/[id]/edit`), not from this table. Every row
carries a checkbox, and the button beside the column picker acts on the selection: administrators delete outright,
everyone else *marks for deletion* (see [Deleting quotes](#deleting-quotes)). The whole row opens the quote's record
(`/quotes/[id]`) — the same `after:absolute after:inset-0` overlay the customers and contacts tables use — and the
Customer and Contact cells are second real links through to those records.

- **Columns are data.** Visible by default: **Quote No** (a chip), **Quote name**, **Contact** (linking through to
  `/contacts/[id]`), **Customer** (linking to `/customers/[id]`), **Quote type**, **Status**, **Amount**,
  **Created by**, **Created by (email)** and **Created at**; Quote date, Valid until and Vtiger # are one click away
  in the column picker.
- **Quote numbers are `RM####`, starting at RM3000**, and they sort as numbers rather than text: `SORT_SQL.quote_no`
  reads the digits out of the value (`REGEXP_SUBSTR`), so `RM2` comes before `RM3000` and a legacy `QUO1` lands at 1.
  The header shows the number the next quote will get (`number_sequences`), and the sequence is only ever raised —
  never lowered — so a number cannot be handed out twice.
- **The status list is shared.** `QUOTE_STATUSES` (`lib/quote-query.ts`) holds the app's own statuses plus the three
  the legacy CRM used — `CREATED`, `REVIEWED`, `DELIVERED` — which is what an imported quote would carry. The
  header filter and the status pill (`QUOTE_TONES`, re-exported by `components/customer-detail/section.tsx`) both
  come from that one list, and a status found in the data that the list does not know about is appended to the
  filter rather than hidden.
- **Quote type** is a lookup filter fed by `quote_types` (with a count per type, `No type` for an unset one), and
  the picklists are loaded per request by `getQuoteLookupOptions()` alongside the rows.
- Quotes of an **archived customer** are hidden with their customer (`deleted_at IS NULL`), exactly like contacts.
- Quotes **marked for deletion** are hidden too — `delete_requested_at IS NULL` is the filter, applied to the
  table, its type and status filter counts, the customer's Quotes tab and its tab count, the dashboard's *Open
  quotes* counter and the printable document. See [Deleting quotes](#deleting-quotes).
- **Dates filter as ISO text**: `created_at`, `quote_date` and `valid_until` are matched through `DATE_FORMAT`, so
  `2026-09` finds everything from September 2026.

### Deleting quotes

Nobody but an administrator can destroy a quote, and nothing is deleted on the spot. Every quote row (`/quotes`,
or the customer's **Quotes** tab) carries a checkbox, and the button beside the column picker acts on the
selection:

- **Anyone signed in** may *mark* quotes for deletion. The quote is stamped with `delete_requested_at` /
  `delete_requested_by` and leaves every screen — the table, its type and status filter counts, the customer's
  Quotes tab and its tab count, the dashboard's *Open quotes* counter and its own printable document
  (`/quotes/<id>/print` returns 404). Nothing is destroyed, and the request is written to `quote_deletion_log`
  as `REQUESTED`.
- **Administrators** delete outright from the same button instead — the irreversible step, straight from the
  table or the customer's tab.
- `/quotes/to-be-deleted` is **administrators only** (`verifyAdminPage()` 404s everyone else, and it is linked
  from the nav beside **Archived**). It lists every marked quote oldest request first, with who asked and when,
  and offers **Delete permanently** — `DELETE FROM quotes`, which cascades into `quote_items` and which also drops
  a `QUOTE_DELETED` row on the customer's activity trail, mirroring a contact's delete — or **Refuse**, the
  reversible one, which clears the two columns so the quote reappears everywhere, logged as `REQUEST_DENIED`. An
  administrator previews a marked quote's document from there through `?preview=1`, which `getQuoteDocument`
  only honours for an administrator. The page also lists the most recent permanent deletions, read from
  `quote_deletion_log` (which carries no foreign keys, so the record outlives the quote and the actor).
- **The hidden rule is exactly one predicate**: `quotes.delete_requested_at IS NULL`. Bulks are capped at 500 ids
  (`MAX_BATCH`), every argument is treated as an untrusted POST body, and the role check is re-done in the data
  layer — the page's 404 cannot stop a direct POST.

### Documents

Every customer has a **Documents** tab (`/customers/[id]?tab=documents`), and every document has a record page of
its own. A document is one row in `documents` plus one file on the server; only the row is ever queried, and the
file is only ever read through this app.

- **Upload** — *Add document* on the tab opens a modal: the file, a title, an optional description and an expiry.
  Up to **25 MB**, and only the types in `lib/document-file.ts`: PDF, Word, Excel, PowerPoint, OpenDocument, RTF,
  CSV, plain text, PNG, JPEG, GIF and WebP. The extension decides the stored MIME type (a browser's guess is
  routinely empty on Windows), the size is checked again after the bytes are read, and the form refuses an
  oversized file before it sends it, so the reader gets a sentence rather than a framework error.
- **The two numbers in `next.config.ts` that an upload has to pass** — both are **26 MB**, one megabyte above the
  25 MB rule, for two different reasons:
  - `experimental.serverActions.bodySizeLimit` replaces Next's 1 MB default for action bodies. It counts the
    **raw** multipart body — boundaries, part headers, the text fields — so setting it to exactly 25 MB would
    refuse a 25 MB file before `lib/document-actions.ts` could answer. Without it, every upload fails with
    `Body exceeded 1 MB limit` and a 413.
  - `experimental.proxyClientMaxBodySize` replaces the 10 MB default. Because `proxy.ts` matches every non-static
    path, Next tees the request body for the proxy and for the route and **truncates both copies** at this size —
    an upload above it reaches the action as a cut-off multipart body and fails as a parse error. It is the Next 16
    name for what used to be `middlewareClientMaxBodySize`.
  Both are read at build time: after changing either, `npm run build` and restart, then check what the server
  actually loaded with
  `node -e "console.log(require('./.next/required-server-files.json').config.experimental)"` — it should print
  `bodySizeLimit: '26mb'` and `proxyClientMaxBodySize: 27262976`. If the app runs behind IIS, also confirm
  `system.webServer/security/requestFiltering/maxAllowedContentLength` is at least 26 MB (the default 30 MB is
  fine) and, for a proxy in front, that its own limit (`client_max_body_size` for nginx) is not lower.
- **Where the files live** — `<app root>/private/customer-documents/<customer_id>/<uuid>.<ext>`, i.e. beside
  `app/` and `node_modules/`, in a folder that is git-ignored and that Next never serves. `DOCUMENT_STORAGE_ROOT`
  overrides the root for the one deployment that starts the app from somewhere else. The file name on disk is a
  uuid, so two `invoice.pdf` uploads cannot collide, and the name the reader typed stays in `original_name`.
- **Reading a file** — `/api/documents/[id]/file` is the only way in: it re-checks the session and the customer's
  scope (the same `customerScopeOf`, so a file cannot be reached sideways from a hidden customer) and is the one
  place a storage key becomes a path — a key that is not `<uuid>/<uuid>.<ext>`, or that resolves outside the root,
  is refused. `Content-Disposition` is `inline` only for PDF, images and plain text; everything else is an
  attachment, and every response carries `nosniff` plus `Content-Security-Policy: default-src 'none'; sandbox`, so
  a file whose bytes disagree with its extension cannot run anything on this origin. `?download=1` forces the
  attachment, `?preview=1` shows an administrator a document that is marked for deletion.
- **Previews** — clicking a document's title on the tab opens it in a dialog (PDF or image in place, a download
  link for anything else); the record page shows the whole file, its facts and its description, and is where it
  is edited.
- **Expiry, to the hour** — `document_expiry_date` is a `DATETIME` (it was a `DATE`), so a certificate that runs
  out at 16:00 is a different thing from one that runs out at 09:00. The form uses a `datetime-local` field and a
  *Does not expire* checkbox (`NULL`); the value is stored and compared as **local wall-clock time** — nothing here
  calls `toISOString()`, which would shift it by the machine's offset twice. The pill counts in days and hours
  ("in 2 days 4 hrs", "3 hrs ago"), and the dashboard's two counters use `NOW()` rather than `CURDATE()`.
- **Deleting a document** — the quotes' three stages, with one deliberate difference: the customer's
  **Documents** tab only ever **marks** a document for deletion (`delete_requested_at` /
  `delete_requested_by`) — for administrators too, so the button reads *Mark for delete* for everyone. A
  document and its file are destroyed in exactly one place, `/documents/to-be-deleted`, where an administrator
  either **deletes permanently** (the row and the file) or **refuses**, which clears the flag and brings it
  back. That way nothing can disappear without a `REQUESTED` row behind it, and every irreversible step is
  taken on the screen that shows the request. All three stages are written to `document_deletion_log`, which
  carries no foreign keys so a `DELETED` row outlives the document, its customer and the person who asked. A
  marked document is hidden by the one predicate `documents.delete_requested_at IS NULL`: the tab, the tab
  badge and the dashboard counters all apply it, and `/documents/<id>` 404s except for an administrator
  previewing it. The quotes tab is the exception — there an administrator's **Delete** removes a quote
  outright, because `deleteQuotes()` has no mark filter ([Deleting quotes](#deleting-quotes)).
- **Purging a customer takes the files too** — `purgeCustomers()` deletes the rows inside its transaction (the
  documents cascade with the customer) and only then, once the commit has happened, removes the customer's whole
  folder with one `rm -r`. Deleting inside the transaction would destroy the bytes of a purge that then rolled
  back; a folder that was never there is not an error.


### The quote builder

`/quotes/new` raises a quote, and `/quotes/<id>/print` prints it. Both are driven by one registry,
**`lib/quote-layout.ts`**, because the legacy quotes used one template to print three different documents:

| Quote type (`quote_types.code`) | The table it prints | The wording it starts from |
| --- | --- | --- |
| `WASTE_QUOTES` | Bin size · Cost · Transport | `General Waste Quotation`, the common Terms & Conditions |
| `HAZARDOUS_QUOTE` | Price PMT · Transport | `Hazardous Waste Quotation`, the common terms **plus** the EPA-1990 drum clause |
| `METAL_QUOTE` | Bin size · Transport · Revenue PMT | `Scrap Metals Quotation`, the common Terms & Conditions |

Every layout also prints two fixed leading columns — the catalogue **item** and a free **description**. The legacy
PDFs left those heading cells empty; the printed table falls back to a column's label when its layout gives it no
heading (`quoteColumnHeading`), so they print `Item` and `Description`. A type whose code the registry does not know
falls back to its name (`hazard`, `metal`/`scrap`, `waste`), then to a generic layout, so a newly seeded type still
produces a usable quote; a stored `quote_types.layout` JSON is checked between the two, ready for a per-type override
without a deploy.

- **The wording is a default, not a fixture.** The heading, the opening line, the introduction, the note under the
  table and the Terms & Conditions are all textareas in the form, each with a *Reset to template* link, and the
  defaults are the verbatim text of the real quotes (RM2135, RM2137, RM2141, RM2147) recovered from their PDFs.
  Whatever is in the form when you save is **snapshotted onto the quote** (`document_heading`, `greeting`,
  `site_address`, `main_body`, `notes`, `terms_conditions`), so editing a template later never rewrites a document
  that has already gone out — and a quote always reprints as it was sent.
- **Money cells are amount + qualifier, not arithmetic.** The legacy lines never stored a price (only a phrase such
  as `£189.00 per tonne disposal (min 3T)`), so each money column is two free-text inputs and the line's
  `quantity`/`unit_price` stay at their defaults. `quotes.amount` is the one number: what you type in the Amount
  box, or — left blank — the sum of the money cells (a button beside the box offers the same figure).
  `price_heading` records the columns the money sits in (`Cost / Transport`) and `source` is `APP`.
- **A line's item comes from the catalogue or from the keyboard.** The item picker searches `products` and
  `services` together (`searchCatalogue`, 20 rows at a time, debounced — nothing is shipped into the page), and a
  pick pre-fills any money column the layout maps to a field of that item (`charge`, `disposal_charge_per_tonne`,
  `transport`, `rebate`, …). Text that matches nothing is kept as a free line, which is how the legacy quotes wrote
  one-off rows such as `Environmental Note`. Only money columns prefill; the text cells are hand-written.
- **The cells are stored as JSON** on `quote_items.columns` (`{"texts":{…},"money":{…}}`), and the write path
  normalises the submitted rows against the layout — unknown columns dropped, every value trimmed and clipped to
  its column's width — so a hand-crafted POST cannot store a column the layout does not define.
- **The number is allocated inside the save.** `RM####` comes from `number_sequences` read `FOR UPDATE` in the same
  transaction as the quote and its lines, so two saves can never share one. `created_by`/`modified_by` are the
  signed-in user and a `QUOTE_CREATED` row goes onto the customer's activity trail — which is what makes the new
  quote appear on that customer's Updates tab. Quote, lines and trail land in one transaction, and any signed-in
  user may raise a quote: quoting is everyday work, and the legacy CRM did not restrict it either.
- **The site address** is prefilled from the customer's own address (the default row's `city, county, postcode`,
  missing parts skipped rather than printed as a blank `, .`) and is stored on the quote, because the legacy
  documents printed it while keeping no copy of their own.
- **The print route is chrome-free.** `/quotes/<id>/print` lives in its own `(print)` route group, so it gets none
  of the app shell's top bar, sidebar or padding. A thin toolbar (Quote details, All quotes, Customer, New
  quote, Print)
  hides itself with `print:hidden`, the letterhead comes from two assets extracted from a legacy PDF
  (`public/quote/logo.png`, `public/quote/accreditations.png`; the one-off extractor is
  `scripts/extract-quote-logo.mjs`), and `@media print` in `app/globals.css` sets A4 with 12 mm margins while the
  document's own footer repeats at the foot of every printed page. The line table is coloured — a green header band
  (`#087f5b`, white text) over alternate `#f2faf6` rows — and `.quote-document` asks for
  `print-color-adjust: exact`, because a browser drops backgrounds when printing unless it is told not to.
  A reader who switches *Background graphics* off in their own print dialog still gets a plain table: no CSS can
  override that choice. Printing or saving as a PDF uses the browser's dialog — there is no server-side renderer.
- **`/quotes/new?customer=<id>`** — the link on a customer's Quotes tab — resolves the account up front, so the
  picker, its contacts and the site address are already filled in. Saving lands on the printable document
  (`?created=1` only adds a "saved" line to the toolbar).
- **The legacy quotes stay unimported** and no legacy line is recreated: a quote written here carries no
  `vtiger_quote_id`. A quote can be re-opened and saved (see [Editing a quote](#editing-a-quote)), but its
  `quote_no` is never rewritten: a document that has gone out keeps the number the customer is holding.

### Editing a quote

`/quotes/[id]` is a quote's record and `/quotes/[id]/edit` re-opens it in the builder. The record reads the same
document the print route renders (`getQuoteDocument`), so the two can never disagree about what a quote says, and it
splits into two tabs, driven by `?tab=…` exactly like the customer record:

- **Overview** — who the quote is for, the lines it prints (rendered with the same `quoteCellText` the document
  uses, in the type's own columns), the wording it was sent with, and the link to the printable document. A text
  block stored empty shows the template the document would print in its place, because that is what `print` does.
- **Updates** — the quote's own history (`getQuoteActivity`), newest first: when it was raised, every save since and
  every field those saves changed.

The header carries the ways out of the record — **Edit quote**, **Print**, and the account it belongs to — and
`?updated=1` (what a save redirects with) confirms the save and points at the Updates tab.

- **The edit form is the create form.** `components/quote-form.tsx` takes a `mode`; on `edit` it is dispatched to
  `updateQuoteAction`, opens on the values the quote already stores — including its line items, read back through the
  type's layout by `getQuoteForEdit` — and lands back on the record. A quote whose type has since been switched off
  still opens on the columns it printed, because the quote's own type is offered alongside the active ones.
- **One validator for both writes.** `createQuote` and `updateQuote` both go through `resolveQuoteWrite` — the
  customer exists and is not archived, the contact is on it, the type is active, the dates make sense, the lines are
  the layout's lines, the text areas fall back to their templates — and `insertQuoteLines` writes the rows for both.
  A hand-made POST can therefore write nothing a create would have refused.
- **The number is the one thing a save never touches.** `quote_no` is the document's identity. The whole save is one
  transaction: it locks the row, writes the header, replaces the lines (`DELETE` + one multi-row `INSERT` — a stored
  line has no identity of its own, which is how the legacy quotes kept them: as the text they printed) and writes the
  trail.
- **The trail says what changed, and who.** The row is read (and locked) before anything is written, so the diff is
  exact: one `QUOTE_UPDATED` row per changed header field — contact and type recorded by **name**, not by id, because
  a trail line reading `contact_id: 8f2c… → 3ab1…` would tell nobody anything — a row when the lines changed, and one
  summary row (`RM3001 updated by Sam`) that heads the quote's own trail. A quote re-pointed at another customer is a
  `QUOTE_MOVED` row on *both* accounts as well — its field changes are still recorded on the account it now belongs to.
- **A quote marked for deletion cannot be edited**: `getQuoteForEdit` reads it as missing and `updateQuote` refuses
  it. An administrator previewing one from `/quotes/to-be-deleted` (`?preview=1`) sees the record with the banner,
  but no Edit button.

### Reports

`/reports` builds a report out of the data the rest of the app holds: choose what a row is
(**Customers**, **Contacts**, **Quotes**, or **Users** — administrator only), **join up to three more
sources to it**, then the columns, the filters, the group by and the totals, and the report draws itself
underneath — **banded**, so each group's rows sit together with the group's value above them, or
**summarised** into one row per group as soon as it has a total. Nothing is stored on the server: **a
report is its own address**, so it can be bookmarked, pasted into a message, saved by name, printed or
downloaded, and all of those are the same report.

- **A report is one primary source plus up to three joined to it.** Customers can join their contacts and
  their quotes, a contact can join its customer and its quotes, a quote can join its customer and its
  contact — one hop, and only where a foreign key actually exists (a user is reached through
  `customer.owner`, `quote.created_by` and `quote.modified_by`, not by joining `users`). A joined source
  brings **all** of its columns with it, so a customer report can filter by a contact's email, group by a
  quote's type and total a quote's amount.
- **A joined source either keeps the report's rows or multiplies them.** *First row* joins the one row at
  the far end (`LEFT JOIN contacts ct ON ct.id = (SELECT x.id FROM contacts x WHERE x.customer_id = cu.id
  ORDER BY x.id ASC LIMIT 1)`, which the `idx_contacts_customer` index answers), so a customer report stays
  one line per customer. *Every row* is an `INNER JOIN`, so the report gains a line per related row — and a
  sum or an average then repeats the report's own value once per related row, which the builder says where
  the totals are chosen. A source that can only ever be one row (a quote's customer) has no such choice.
- **The fields are a registry, not a set of forms.** `lib/report-fields.ts` describes every column a report
  can use as a named SQL expression (`customer.town`, `quote.amount`, `contact.quote_count`) and every kind
  of row it can be built from as a *module* (its table, alias, fields, joins and default sources). The
  builder only offers what the registry holds, and `lib/report-sql.ts` only emits expressions it looks up by
  key — a field key from a URL is a map lookup, never a fragment of SQL, and every value is bound. Teaching
  a report a new column is one line in the registry; teaching it a new source is one module plus the links
  that reach it.
- **A field is available while its source is in the report.** Removing a source removes its columns,
  groups, filters and totals (the builder drops them as it removes the source, and the parser drops them
  again if a hand-edited URL keeps them) — a column of a table that is not in the `FROM` cannot be a
  column, and no key survives to become one.
- **Columns are typed, and the type decides the rest.** Text offers *contains / is / starts with / empty*,
  numbers and money offer ranges and *between*, dates offer the presets (*today*, *this week*,
  *last month*, *in the last 30 days*), a lookup offers its own choices (statuses, industries, owners,
  quote types) and a boolean column gives *is yes / is no*. Changing the field also re-checks the operator:
  a lookup is asked *is any of*, never *contains*, and an operator that no longer fits is replaced rather
  than applied and silently dropped by the parser.
- **Counting never duplicates rows.** A customer's contacts, comments, quotes and addresses are correlated
  sub-selects rather than joins, so a customer with four addresses is still one row — which is also why the
  address columns read from the customer's default address.
- **Grouping bands the report; a total collapses it.** `Group by` picks one of the report's own columns and
  the rows are drawn **band by band**: every row stays, the rows that share the group's value sit together
  with that value printed once above them, and the sort below applies inside each band. Add a **total** and
  the same group *collapses* instead — one row per group, with its measures beside it — which is the two
  shapes the SQL is built for (there is no third: a group is what orders the rows, a measure is what makes
  them one). A group is always one of the columns, so a link that groups by a column it does not list has
  that column added rather than dropped.
- **A summary runs in two levels** — `SELECT … FROM (SELECT …) GROUP BY …` — because MySQL's
  `ONLY_FULL_GROUP_BY` (on, as it is by default in MySQL 8) refuses to aggregate a sub-select that names
  the row being grouped. The inner level produces the per-row values and the outer one aggregates them, so
  *customers by town with the total quoted* works whatever a measure's column is made of.
- **A banded report is not a summary of itself.** The rows, the count and the paging are exactly those of
  the same report without a group; only the `ORDER BY` differs (the group columns first, then the reader's
  own sort, then the identity of the row itself), so a banded report can be read row by row *and* counted.
  The table leaves the group's column out of the body and prints its value in the band header instead, and
  a band that continues onto the next page states its header again — a page has to read on its own. A
  grouped report may name up to four group columns; a link that carries more keeps the first four.
- **Filters match all of them, or any one of them.** `Match all` is `AND` (the default); `Match any` is
  `OR` over the filters the reader wrote, while the archived/deleted exclusions stay `AND`ed — they are what
  the report *is*, not something it asks for. Nested *and/or* groups are the next step, not this one.
- **Archived rows stay out**, exactly as they do everywhere else (`customers.deleted_at`,
  `quotes.delete_requested_at`); each module names the toggle that lifts it, and a toggle is only offered
  while the module it belongs to is part of the report.
- **Saved reports are per user** (`user_saved_reports`, added by `npm run db:migrate-reports`), one of them
  starred as the landing report. A saved report fills in whatever the URL leaves out and the URL always
  wins where it speaks — the same rule the saved views on `/customers` follow — and a report is deleted or
  starred from exactly where it is being read. A saved report is versioned (`version: 2` adds the joined
  sources and the filter logic), and one saved before that still opens exactly as it did, because a config
  that names no sources means the source's own defaults.
- **CSV** comes from `GET /api/reports/export`: RFC 4180, CRLF line endings, a byte order mark (so Excel
  reads the accents correctly) and a `Content-Disposition` file name. It renders **every** matching row up
  to `MAX_EXPORT_ROWS` (50,000) and the printable page says so when a report is longer than that.
- **PDF is the browser's own** Print → *Save as PDF*. `/reports/print` sits in the `(print)` route group
  with no header, menu or padding, so the page a reader prints is the report alone — the document the
  screen shows, with the filters written out, and *any one of these matches* said out loud when that is
  what they do, so the printout explains itself.
- **A `Users` report is administrator-only**, like `/settings/users`, and no password material is reachable
  from a report: `password_hash`, `token_version` and `failed_attempts` are absent from the registry, and a
  locked account is reported as *Locked out* rather than as a counter.

A report's address looks like this:

```
/reports?base=quotes
        &join=customers:first,contacts:first
        &c=quote.quote_no&c=quote.amount
        &f=quote.status:any_of:DRAFT|SENT
        &f=quote.quote_date:last_days:90&logic=any
        &group=quote.status&agg=rows:count&agg=quote.amount:sum
        &sort=quote.amount:sum&dir=desc&size=50
```

`base` is the report's own source (`entity` is what every link written before it said, and is still read),
`join` is a joined source as `<source>:<first|rows>` — `join=none` is how a link says it wants none, because
"no joins named" has to keep meaning "the source's defaults" — `f` is one filter —
`<field>:<operator>[:<value>]`, where a two-value operator separates its values with `|` (so a datetime keeps
the colon in its time) — `logic=any` makes the filters an `OR`, `c` is a column, `group` a group key (a
report *with* an `agg` is a summary, the same keys *without* one band the rows), `agg` a measure
(`<field>:<count|sum|avg|min|max>`, or `rows:count` for how many rows are in each group), and
`archived=1` / `marked=1` are the row toggles. Anything the parser cannot vouch for — an unknown field, a
field whose source is not in the report, a source that cannot be joined to this one (or a fourth one, or a
repeat), an operator that does not suit the column's type, a half-filled *between*, a measure over a text
column — is dropped rather than guessed at, so a hand-edited URL can only ever ask for less than the app
would show. A `group` key that is not in `c` is folded into it, so a link that groups without listing the
column still bands (or summarises) exactly the groups it asked for.

The same report *banded* rather than summarised is the same address with no `agg` at all — every row, its
status printed once above its rows:

```
/reports?base=quotes
        &join=customers:first,contacts:first
        &c=quote.quote_no&c=quote.amount&c=quote.status
        &group=quote.status&sort=quote.amount&dir=desc&size=50
```

### Navigation

Every protected screen renders inside one shell — `components/app-shell.tsx`, a Client Component the
`(dashboard)` layout wraps the page in (the page itself stays a Server Component, passed through as
`children`). The shell is exactly one viewport tall and never scrolls itself: the top bar is pinned,
the sidebar sits under it, and only the content area scrolls. Pages that need their own panes (the
customer table with its views sidebar, the quote builder) fill the area and scroll internally
instead, and the chrome-free `(print)` layout gets none of it.

- The **top bar** carries the brand, the three lists opened most often — **Customers**, **Contacts**
  and **Quotes** — and, on the right, the signed-in user and sign out.
- The **sidebar** is the navigation menu for everything else: **Dashboard**, **Reports**,
  **Settings** and **Account**, plus the divider-headed, administrator-only **To be deleted**,
  **Documents to delete** and **Archived** links. A toggle in the top bar folds it to an icon rail on
  desktop; below `md` it becomes an off-canvas drawer (with a backdrop, closed by Escape or a link)
  opened from the hamburger.
- The current page is marked `aria-current="page"` on its link wherever that link appears, in both
  the top bar and the sidebar — the path is the single source of truth, so no link carries its own
  active flag.

### Dashboard

`/dashboard` is one Server Component reading `lib/data/dashboard.ts`; nothing on it is a Client
Component, and there is no chart library in the dependency list.

- The four **counters** across the top carry a tint each (`Customers` green, `Contacts` blue,
  `Communications` amber, `Last 30 days` rose) — `.crm-stat-card--<tone>` in `app/globals.css`,
  which swaps each tint for a deep equivalent in dark mode.
- **Customers by status** is a donut drawn as plain SVG: the ring's radius is chosen so its
  circumference is 100, which turns each arc's `stroke-dasharray` into its own percentage. Each arc
  carries a `<title>`, so hovering names it, and the ring is `aria-hidden` — the legend beside it is
  the accessible copy of the same figures, and each row links to the customers table filtered to
  that status. A status switched off is counted in neither breakdown, so the ring closes over those
  customers as *Other status* rather than leaving a silent gap.
- **Top industries** is a horizontal bar chart (a bar per row, sized against the largest), because
  industry names are long enough that a bar chart reads better than a pie. Its rows are links to
  `/customers?industry=<id>`, so it is still clickable without JavaScript.
- The watchlist and the recent communications list below them are unchanged. Its two document counters count
  from `NOW()` at hour precision, so a certificate lapses when it actually does rather than at midnight, and they
  skip documents marked for deletion — see [Documents](#documents).

### Screens

| Route | Description |
| --- | --- |
| `/login` | Email + password sign-in (Server Action; works without JavaScript) |
| `/dashboard` | Tinted counters (customers, contacts, communications, the last 30 days), a donut of customers by status and a bar chart of the top industries — both plain SVG, no chart library — a compliance/pipeline watchlist, and the 10 most recent communications. See [Dashboard](#dashboard) |
| `/customers` | Flexible data table (TanStack Table v9): per-column filters, sortable headers, whole-row click-through, column picker, bulk archive and per-user saved views |
| `/customers/new` | Create a customer (shared form; the account number is allocated automatically) |
| `/customers/[id]` | Customer record with tabs — Details (inline-editable), Contacts (linking to each contact), Quotes, Jobs, Updates, Comments, Documents (upload, preview, download, mark for deletion) |
| `/customers/[id]/edit` | Edit the customer and its primary address with the same form |
| `/customers/archived` | **Administrators only**: review archived customers, restore them or delete them permanently |
| `/contacts` | Contacts table (same registry as `/customers`): per-column filters, sortable headers, whole-row click-through, column picker and a checkbox column with bulk delete — every row shows the customer it is attached to |
| `/contacts/new` | Create a contact and attach it to a customer (`?customer=<id>` pre-attaches one) |
| `/contacts/[id]` | Contact record: its details and the customer it is attached to |
| `/contacts/[id]/edit` | Edit the contact (including re-attaching it) or delete it |
| `/quotes` | Quotes table (same registry as `/customers` and `/contacts`): per-column filters, sortable headers, column picker, the quote number as an `RM####` chip, the customer it belongs to and the contact it was raised for, a **New quote** button, and a checkbox column with **Delete** (administrators) / **Mark for delete** (everyone else) — see [Deleting quotes](#deleting-quotes) |
| `/quotes/new` | The quote builder: customer + contact pickers, the quote type (which decides the table's columns and the wording), an editable line-item table with a catalogue search per row, and every text block editable with a *Reset to template* link (`?customer=<id>` opens it resolved) |
| `/quotes/[id]` | A quote's record: the header (quote number, status, and the ways out — Edit, Print, Customer) over two tabs — **Overview** (who it is for, the lines it prints, the wording it was sent with, the link to the document) and **Updates** (its own edit history) — driven by `?tab=…`. `?updated=1` confirms a save; `?preview=1` lets an administrator look at a quote marked for deletion |
| `/quotes/[id]/edit` | Edit the quote with the same builder the create screen uses, opened on the stored row and its line items; saving keeps the `quote_no`, writes what changed to the quote's own Updates tab, and lands back on the record |
| `/quotes/[id]/print` | The quote as a printable document, in its own chrome-free `(print)` layout — the reprint of exactly what was sent, with print/save-as-PDF through the browser. A quote marked for deletion 404s except for an administrator previewing it from `/quotes/to-be-deleted` (`?preview=1`) |
| `/quotes/to-be-deleted` | **Administrators only**: review the quotes marked for deletion — delete them permanently or refuse the request — and see the most recent permanent deletions |
| `/documents/[id]` | One document's record: the file itself (PDF and images in place, otherwise a download), its facts (uploaded name, size, type, who filed it, expiry to the hour) and its description, with Edit and Download. `?updated=1` confirms a save; `?preview=1` lets an administrator look at a document marked for deletion |
| `/documents/[id]/edit` | Edit the document's title, description and expiry. The file itself cannot be replaced — a different file is a different document |
| `/documents/to-be-deleted` | **Administrators only**: review the documents marked for deletion — delete them permanently (row and file) or refuse the request — and see the most recent permanent deletions |
| `/settings` | Settings hub: a styled card per area of reference data — Industries, **Customer statuses** and **Users** (administrators only) are live, **Customer access** (administrators only) sits with them, and Quote types, Quote catalogue and Assignment groups are badged **Coming soon** until their pages exist |
| `/settings/industries` | The industry picklist: sort order, active flag, and how many live customers hold each value. Anyone can add one; only an administrator can change, switch off or remove one |
| `/settings/customer-statuses` | The customer status picklist: code, name, the badge colour, sort order and how many live customers hold each value. Anyone can add one (colour included); only an administrator can change, switch off or remove one |
| `/settings/users` | **Administrators only**: the accounts that can sign in, with add / edit / delete in modals, temporary passwords, the admin flag, lockouts and who last signed in |
| `/settings/access` | **Administrators only**: one switch per account between **All customers** and **Own + groups**, what that account would see today (its own, its groups' and the unassigned customers), its groups, and the trail of changes — see [Customer access](#customer-access) |
| `/account/password` | Change your own password (forced prompt after an admin reset) |
| `/reports` | The report builder: what a row is, which columns, which filters, grouping and totals, saved reports, CSV download and a link to the printable page — see [Reports](#reports) |
| `/reports/print` | A report as a printable page, in the chrome-free `(print)` layout, with the filters written out and Print/save-as-PDF through the browser |
| `POST /api/auth/login` · `POST /api/auth/logout` · `GET /api/auth/me` | JSON endpoints |
| `GET /api/reports/export` | The report as a CSV download (`Content-Disposition: attachment`), every matching row up to 50,000 |
| `GET /api/documents/[id]/file` | A stored customer document — the only way to the bytes. Re-checks the session and the customer's scope, serves PDF/images/plain text inline and everything else as an attachment, with `nosniff` and `default-src 'none'; sandbox`. `?download=1` forces the download; `?preview=1` is an administrator looking at a document marked for deletion |

Every route except `/login` and `POST /api/auth/login` requires a valid session.

### Settings

`/settings` is the hub for the reference data behind the picklists: one styled card per area, each counting its own
values live (`getSettingsOverview()`, one query of scalar subqueries). A card becomes a link once its page exists
and renders as a dashed, non-clickable card badged **Coming soon** until then, so the hub can never lead to a 404; an
area whose page is administrator-only is rendered for administrators alone, the same way the Archived nav link is.
Adding an area is one more entry in the `areas` array on the page.

`/settings/industries` is the first of those pages. It lists every industry — active or switched off, with how many
live customers hold each value — and every signed-in user may **add** one: the form lives in a modal over the list,
and a non-administrator's entry is always active and appended to the end, because the data layer *ignores* the sort
order and the active flag for them rather than merely hiding the fields. Changing, reordering, switching off or
removing an industry is administrator-only — `verifyAdminPage()` 404s the edit screen and `lib/data/industries.ts`
re-checks `isAdmin` for direct POSTs, since a 404 cannot stop one. Deleting never touches a customer
(`customers.industry_id` is `ON DELETE SET NULL`): the confirmation modal says how many customers will be left with
no industry, and switching an industry off is the reversible alternative — it leaves the picklist while the customers
already using it keep its name.

`/settings/customer-statuses` is the same shape, for the status picklist: the list shows each status's code, name, the
colour its badge uses, its position, whether it is switched off, and how many live customers hold it. Everyone signed
in may add a status — code, name and colour; the sort order and the active flag are ignored for non-administrators
exactly as on the industries screen, so their entry is appended and switched on — while changing, recolouring,
reordering, switching off or removing one is administrator-only, re-checked in `lib/data/statuses.ts`. The colour is
optional hex (`#f59e0b`), previewed live in the form against the same badge the customers table uses, and blank means
the badge's default grey. Deleting a status never touches a customer
(`customers.customer_id_status_id` is `ON DELETE SET NULL`): the confirmation says how many will be left with no
status, and switching one off is the reversible alternative.

`/settings/users` is **administrators only** (`verifyAdminPage()` 404s everyone else), and it is the one screen that
needs no separate page per action: the list shows each account's role, its state — *Locked out* after five failed
attempts, *No password* (`password_hash` NULL cannot sign in), *Must change password* — and when it last signed in,
with **New user**, **Edit** and **Delete** all opening modals over the list. Two things an administrator does here
are deliberately indirect, so nobody locks themselves out: the account you are signed in with cannot be deleted (its
Delete button is disabled and `deleteUser` refuses the id anyway), and the **last** administrator can be neither
demoted nor deleted. A password typed here is always a *temporary* one — it is stored with
`must_change_password = 1` so the account is asked to choose its own at the next sign-in — and issuing it clears any
lockout and bumps `token_version`, which signs that account out everywhere. Leaving the password blank on the create
form is allowed on purpose: the account exists, cannot sign in, and can be given a password later. Deleting a user
never deletes a customer (`customers.assigned_to` is `ON DELETE SET NULL`) and never strips the text out of the audit
trail (the actor links are nulled): only their saved views, comment tags and group memberships cascade away — the
confirmation lists exactly that, from the same counts the row already carries.

### Customer access

The CRM is **open by default**: every signed-in account sees every customer, contact and quote, whoever owns or
created it. That default is a real stored value — `users.can_view_all_customers = 1`, the value every account starts
with, added by `npm run db:migrate-visibility` (`scripts/sql/009_customer_visibility.sql`). The migration changes no
row: it is an opt-out, so an untouched database behaves exactly as it did before.

`/settings/access` is the one screen that narrows an account, and it is **administrators only**: `verifyAdminPage()`
404s everyone else, and the Server Action behind the switch re-checks `isAdmin`, because a 404 cannot stop a POST.
Each account gets one switch — **All customers** or **Own + groups** — beside what it would see *today* ("N of M"),
counted with the predicate the tables actually use (`restrictedCustomerSql`, so the number cannot drift from the
list), plus how many of those N are its own, how many arrive through its assignment groups and which groups those
are. An account with nothing in view says so. Administrators are refused rather than offered a switch that would do
nothing: their scope is always "all", whatever the column says. Every change is written to `user_access_changes` in
the same transaction as the update, so it can never go on record without happening or happen without a record, and
the page lists the most recent ones.

A restriction nobody can see is indistinguishable from lost data, so the four lists it shortens — customers, contacts,
quotes and the dashboard — open with a banner saying how many of the M customers the account can see, and their empty
states repeat it: no rows there can mean a scope, not a deletion. Each row on `/settings/access` shows its account's
**Last changed** from `user_access_changes`; a narrowed row that reads *Set outside this screen* was changed in the
database instead. That is why the flag is only ever changed there — raw SQL narrows an account without leaving a record
anyone can find.

"Own + groups" means `assigned_to = me` **or** a customer assigned to one of my `assignment_group_members` groups
**or** an unassigned customer (`assigned_to` and `assigned_group_id` both NULL) — nobody else owns those, which is
what "assigned to another individual or group" excludes. A customer a restricted account creates is assigned to
them by default, so it stays in view.

**One module, not a habit.** `lib/customer-scope.ts` is the only place the switch becomes SQL: `customerScopeOf(user)`
returns `null` for anyone who sees everything, so an unrestricted statement is byte-for-byte what it was before this
feature existed — no join, no predicate, no parameters — and `{ sql, params }` otherwise. The customers table and its
chips, the owner/status pickers, the detail page, the dashboard, contacts, quotes (lists, records, print pages), the
CSV export and the report builder all fold that clause into the query they already had, so no two surfaces can
disagree about what a person sees. Reports force their 1:1 `customers` join whenever a scope is present, so the
clause always has an alias to hang from; an unscoped report assembles exactly the SQL it assembled before. Contacts
and quotes follow their customer, so a hidden customer cannot be reached sideways: a deep link, a quote URL or a
print page 404s rather than showing a record it should not.

**Reads and writes.** Write paths call `customerAccessError(user, id)` before touching a row, so a scoped account
cannot edit, comment on, archive or quote a customer outside its scope even when a Server Action names the id
directly. The scope is read from the `users` row on each request (`getCurrentUser()`, not the JWT), so a change
applies on that account's next page load — no sign-out, no token to wait out. It is invisible to the account
itself: the customers table still shows a count of *its* rows, and nothing in the UI says a restriction exists.

### Customer data model

| Table | Purpose |
| --- | --- |
| `customer_id_statuses` | Lookup of customer statuses (17 values, seeded from the Vtiger picklist) |
| `industries` | Lookup of industries (42 values) |
| `quote_types` | Lookup for `quotes.quote_type_id` (Waste Quotes, Hazardous Quote, Metal Quote — seeded by `npm run db:seed-lookups`, plus a `layout` JSON the registry can be overridden with) |
| `quotes` | Quotes per customer (`quote_no` **unique** and `RM####` from RM3000, `contact_id`, `status`, `amount`, `valid_until`, `created_by`/`modified_by`, the document's text areas `document_heading`, `greeting`, `site_address`, `main_body`, `notes`, `terms_conditions`, the legacy header fields `price_heading`, `waste_type`, `communication`, `tax`, `source`, and the mark-for-delete pair `delete_requested_at` / `delete_requested_by` — NULL on a live quote) |
| `products` | The product catalogue, mirrored from Vtiger (184 rows): part number, container/type, EWC codes, charge, rebate, scheduled frequency, unit and purchase prices, `is_active`, `source` = `VTIGER`/`MANUAL` |
| `services` | The service catalogue, mirrored from Vtiger (78 rows): unit, scheduled collection, disposal charge per tonne, agreed weight, rental/extra-lift/trans/DOC/EA-note charges, quantities, delivery date |
| `quote_items` | One line per quote (`line_no`, `item_type` = `PRODUCT`/`SERVICE`/`FREE`, `product_id` *or* `service_id`, `item_name`, `description`, the layout's cells in `columns` JSON, quantity, unit price, discounts, `line_total`) — empty until a quote is raised here, see below |
| `number_sequences` | The business numbers the app allocates: one row per series (`name`, `prefix`, `next_value`) — `quote_no` is seeded at `RM` + 3000 |
| `customer_addresses` | Addresses per customer (`BILLING` / `DELIVERY` / `SITE`, `is_default`, `county`, `source` = `VTIGER`/`MANUAL`) |
| `documents` | Documents per customer — the metadata the Documents tab shows in `title` / `description`, the private storage key in `document_path` (`<customer_id>/<uuid>.<ext>`) with `original_name` beside it, `storage_type` = `FILE` (path) or `URL` (legacy link), `mime_type` / `file_size` / `document_type` (= the extension, `PDF`, `DOCX`), `document_expiry_date` as a **DATETIME** (NULL = never expires) and the mark-for-delete pair `delete_requested_at` / `delete_requested_by` — see [Documents](#documents) |
| `customer_activity` | Audit trail: action, entity, field name, old/new value, actor, description |
| `communication_mentions` | Tags on a comment: `contact_id` (a contact of the customer) **or** `user_id` (a colleague), never both — written only by `addCustomerComment`, because MySQL refuses a `CHECK` on a column carrying a foreign-key action and both targets cascade |
| `assignment_groups` | Customer owner groups from Vtiger (`vtiger_group_id`; `is_active = 0` for "Delete" style groups) |
| `assignment_group_members` | Which users belong to a group (`source` = `VTIGER`/`MANUAL`) |
| `customer_deletion_log` | Archive / restore / permanent-delete trail (`ARCHIVED`, `RESTORED`, `PURGED`) with the child counts — no FKs, so it outlives the customer and the actor |
| `quote_deletion_log` | Quote mark / refusal / permanent-delete trail (`REQUESTED`, `REQUEST_DENIED`, `DELETED`) with a snapshot of the quote, its customer and its line count — no FKs, so a `DELETED` row outlives the quote and the actor |
| `document_deletion_log` | Document mark / refusal / permanent-delete trail (`REQUESTED`, `REQUEST_DENIED`, `DELETED`) with a snapshot of the document's title, uploaded name, type and size plus its customer — no FKs, so a `DELETED` row outlives the document, the file and the actor |
| `user_access_changes` | Customer-visibility trail: who changed whose scope, from `all` to `restricted` or back, and when. Written in the same transaction as the `users` update and never edited; the account name is joined live, the actor name is snapshotted — see [Customer access](#customer-access) |

`customers` gained two nullable columns so each customer holds **one status and one industry**:
`customer_id_status_id` → `customer_id_statuses` and `industry_id` → `industries`. Ownership is two more
nullable columns — `assigned_to` → `users` and `assigned_group_id` → `assignment_groups` — with the app
keeping at most one of them set, because Vtiger stores a person *or* a group in a single field.

Every table except the three lookups references `customers` — `ON DELETE CASCADE` for `customer_id`,
`ON DELETE SET NULL` for creator/actor references. Deleting a lookup never breaks a customer (set to
`NULL`), but prefer `is_active = 0` to retire a value.

Tags are stored as data rather than parsed back out of the comment text: the composer keeps the two in step
(deleting an `@Name` token drops its tag, so the hidden fields always match what the comment says), and the
Server Action re-checks that every tagged contact belongs to that customer and every tagged colleague exists
before anything is written.

Status, industry and addresses were backfilled from Vtiger by `npm run db:backfill-vtiger`:
4,650 of 4,656 customers now have a status — including **598 set to `Unknown`**, because their stored
Vtiger value no longer exists in the picklist (it renders as `????` there) — 3,515 have an industry,
and 4,304 addresses were imported (3,832 billing + 472 delivery, all `source = 'VTIGER'`).

Vtiger address parts map as: `bill_street → address`, `bill_pobox → address_line2` (it actually holds a
locality, e.g. "Oadby"), `bill_city → town`, `bill_state → county`, `bill_code → postcode`,
`bill_country → country`. Multi-line streets are flattened to comma-separated text.

Catching up with Vtiger after the initial import is `npm run db:sync-vtiger` — dry run by default, `--apply` to
write, `--rollback-out=<file>` to save the SQL that undoes the run. It matches on `vtiger_account_id` /
`vtiger_contact_id` / `vtiger_comment_id` / `vtiger_mention_id`, so it only INSERTs what is missing and never
rewrites an existing `id`: quotes, activity, transport links and comments written here stay attached. The
2026-10-26 run added 5 accounts, 28 contacts and 40 comments. Edited names/emails/phones are **reported, not
applied** unless `--overwrite-fields` is passed, because nothing records which side changed last — `customers`,
`contacts` and `communications` carry no `created_at`/`updated_at`. Two of the accounts arrived with an
`account_no` already in use (the app had handed `015072`/`015073` to customers created here), so they were
renumbered `015077`/`015078`; 3,422 contacts in Vtiger have no account at all and cannot be shown here; and the
seven `vtiger_modcomments` rows whose `modcommentsid` is `0` are skipped, because they can never be matched
again — importing them would append another copy on every run. `node migration_plan.js` is the original one-shot
importer: it now refuses to run without `--reset=YES`, because it truncates `customers`/`contacts`/`communications`
and gives every customer a new UUID.

The **quote catalogue** was mirrored from Vtiger by `npm run db:backfill-catalogue`: 184 products and 78 services
(the 10 rows Vtiger itself deleted are skipped), matched on `vtiger_product_id` / `vtiger_service_id` so a re-run
refreshes instead of duplicating — a row created in the app carries no Vtiger id and is never touched. Vtiger's
custom fields map by id: `cf_1220 → ewc_codes`, `cf_1222 → container_type`, `cf_1226 → scheduled_frequency`,
`cf_863 → container`, `cf_865 → transport`, `cf_975`/`cf_977 → charge`/`rebate`, `cf_1032 → product_type`, and on
services `cf_857`/`cf_1304 → container`/`container_type`, `cf_859 → transport`, `cf_981`/`cf_979 → charge`/`rebate`,
`cf_1228 → scheduled_collection`, `cf_1268 → disposal_charge_per_tonne`, `cf_1270 → agreed_weight`,
`cf_1272`/`cf_1274`/`cf_1276`/`cf_1278`/`cf_1280`/`cf_1282` the remaining charges, `cf_1230`/`cf_1234 →
quantity`/`quantities` and `cf_1232 → delivery_date`. Text is flattened to one line (Vtiger's `|##|` multi-select
separator is kept as it is) and the description now lives in `vtiger_crmentity`. `discontinued` is copied into
`is_active` **as it stands**: in this instance `1` means active — it is the flag on 4,688 of the 4,695 product lines
that were actually used — and products and services share one id space there (23424-23440 holds both), so nothing
may ever key off a bare id: a line import has to resolve products first, then services.

**The 2,168 legacy quotes and their 6,016 lines are NOT imported** (`quotes` and `quote_items` stay empty, and
`quotes.vtiger_quote_id` stays `NULL` so a later import can still be idempotent). Every line's `listprice` is
`0.00000000` and every product and service is priced at `0.00`, so an import would invent an itemised total that
never existed; the money a legacy quote was worth lives on its header (`vtiger_quotes.total` / `pre_tax_total`),
which is where a future import has to read it from. What the backfill does do is point the `quote_no` sequence at
`RM3000` — Vtiger's highest number is `RM2155`, and the 21 legacy values without an `RM` prefix and the one `QUO1`
are left untouched — after asserting that no stored number already reaches into that range.

Uploaded documents live in a git-ignored `private/customer-documents/<customer_id>/<uuid>.<ext>` folder beside
`app/` — never in `public/` — and are served only through `GET /api/documents/[id]/file`, which checks the session
and the customer's scope on every request. `npm run db:migrate-documents` creates the columns and the log that
feature needs; see [Documents](#documents) for the limits (25 MB, an allow-list of types) and for what a purge
does to the folder.

### Database scripts

| Command | Purpose |
| --- | --- |
| `npm run db:migrate-auth` | Idempotently add the auth columns to `users` |
| `npm run db:seed-password -- --email <address> --password <value> [--force]` | Set one user's password |
| `npm run db:seed-password -- --all --password <value>` | Set the same temporary password for every user |
| `node migration_plan.js --reset=YES` | Rebuild customers/contacts/communications from Vtiger. Refuses to run without the flag, because it truncates those tables and re-keys every customer (`users` and their passwords are preserved) |
| `npm run db:migrate-extras` | Idempotently create the customer extras tables + `customers` columns (reads `scripts/sql/002_customer_extras.sql`) |
| `npm run db:migrate-mentions` | Idempotently create `communication_mentions` — the contacts and colleagues tagged in a comment (reads `scripts/sql/003_communication_mentions.sql`) |
| `npm run db:seed-lookups` | Upsert the customer status, industry and quote-type lookups by `code` — never deletes, never re-enables a value you deactivated |
| `npm run db:migrate-catalogue` | Idempotently create the quote catalogue — `products`, `services`, `quote_items`, `number_sequences` — and the extra `quotes` columns, then seed the `quote_no` sequence at RM3000 (reads `scripts/sql/004_quote_catalogue.sql`) |
| `npm run db:migrate-quote-builder` | Idempotently add what the quote builder stores — `quote_types.layout`, `quote_items.columns` and `quotes.document_heading` / `greeting` / `site_address` (reads `scripts/sql/005_quote_builder.sql`) |
| `npm run db:migrate-quote-deletion` | Idempotently add quote deletion — `quotes.delete_requested_at` / `delete_requested_by` (with their index and foreign key) and `quote_deletion_log` (reads `scripts/sql/006_quote_deletion.sql`) |
| `npm run db:migrate-documents` | Idempotently add real document uploads — `documents.original_name` / `description`, `document_expiry_date` as a `DATETIME`, the mark-for-delete pair (with their index and foreign key) and `document_deletion_log` (reads `scripts/sql/013_documents.sql`) |
| `npm run db:migrate-reports` | Idempotently create `user_saved_reports` — the per-user saved reports the report builder keeps (reads `scripts/sql/007_saved_reports.sql`) |
| `npm run db:migrate-visibility` | Idempotently add customer visibility — `users.can_view_all_customers` (default 1, so nothing changes until an administrator narrows an account) and `user_access_changes` (reads `scripts/sql/009_customer_visibility.sql`). **Run it before deploying the code**: sign-in selects the new column |
| `npm run db:backfill-catalogue` | Mirror the product and service catalogue from Vtiger (`--products`, `--services`, `--dry-run`). Re-runnable: it refreshes on `vtiger_product_id` / `vtiger_service_id`. Quotes and their lines are deliberately **not** imported |
| `npm run db:backfill-vtiger` | Fill status/industry/addresses/assignment/admins from Vtiger (`--status`, `--industry`, `--addresses`, `--assignment`, `--admins`, `--dry-run`). Re-runnable, and the repair tool to run after `node migration_plan.js --reset=YES` recreates customers |
| `npm run db:sync-vtiger` | Copy **new** accounts, contacts, comments and mentions from Vtiger without touching what already exists (`--apply` to write, `--dry-run` is the default; `--overwrite-fields` to let Vtiger win on edited name/email/phone; `--archive-deleted` to soft-delete accounts Vtiger deleted; `--accounts`/`--contacts`/`--comments` to limit the sections; `--rollback-out=<file>` to save the undo SQL). Idempotent — re-run it freely |

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
