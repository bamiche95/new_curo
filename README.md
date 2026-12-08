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
4. Run transport on `:3000` and the CRM on `:3001` during local development
   (`npm run dev -- -p 3001`), because the two must not collide on one machine. On
   the deployed server the transport app is not on this box — it is
   `transport.recman.com` on its own IIS site — so the CRM there takes `:3000`;
   see *Deploying to the Windows server*.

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

### Duplicate customers

The Vtiger import left real duplicates behind, so `/customers/duplicates` ranks every account that
shares a signal with another, and the create form's name field checks Name, Email, Phone and Postcode
as they are typed. The rules live in one import-free module, `lib/customer-duplicates.ts`, used by the
page, the form, the submit guard and the check script — so what the screen shows and what the server
enforces cannot drift:

| Tier | What matched | Effect |
| --- | --- | --- |
| A | Same name, and the same postcode — or one side has none to compare | **Blocks** a create until the reader ticks "I've checked — this is a separate account" |
| B | Same postcode plus the same email or phone, under different names | Warns only — often a shared site or switchboard (Amari Copper Alloys vs Amari High Integrity) |
| C | Same name, both postcodes present and different | Warns only — a branch or a genuine second account |
| D | Only the email matches | Warns only |
| E | Only the phone matches | Warns only |

Names are compared with legal suffixes (`Ltd`, `Limited`, `plc`, `LLP`, `Co`, `Company`), accents, case,
punctuation and `&` → `and` ignored; postcodes with punctuation dropped and `O` read as `0`; phones by
their digits, and only once nine of them survive. Groups are built with union-find, so a chain of
accounts is one group and no customer is listed twice. Nothing merges two accounts, but a copy can be
deleted: the table ticks **accounts, not groups**, and the delete is the same soft one `/customers`
offers — the copy leaves every list, lookup and picklist, `customer_deletion_log` records it, and an
administrator can restore it from `/customers/archived`. A group only exists while two of its accounts
do, so archiving the copy is what clears the row, and the confirm says so when the tick covers a whole
group. Every account opens in a new tab with `from=`, so the group is still there on the way back.

An account's row also names the **person — or the group, tagged `group` — it is assigned to**, joined
exactly as `/customers` joins it (`assignee.name` / `ag.name`), with `—` for an unassigned account: the
copy about to be deleted is usually not the one the reader owns, and whose it is decides who should be
asked. The cell is `components/assignee-cell.tsx`, the same one the customers table renders, so the two
screens can never describe one owner two ways.

`npm run db:check-duplicates` prints the same counts from the command line (`--all` for every tier,
`--tier=B`, `--json` for machines) and exits 1 while any Tier A group exists. The screen is scoped like
every other list (`customerScopeOf`), so a narrowed account is only told about duplicates among the
customers it can open.

Deliberate limits: there is no fuzzy name distance, so `Boyler`/`Bolyer` only surface through a shared
email or phone; contact-level duplicates (two contacts using the same address) are out of scope; and
nothing here merges two accounts — that is still a manual job.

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

Every customer has a **Documents** tab (`/customers/[id]?tab=documents`), every document has a record page of
its own, and `/documents` lists them all. A document is one row in `documents` plus one file on the server; only
the row is ever queried, and the file is only ever read through this app.

- **The index** — `/documents` is the same registry-driven table as `/customers` and `/quotes`
  (`lib/document-query.ts`): per-column filters, sortable headers, a column picker and paging, all driven by the
  URL, newest upload first. Each row carries the customer the file is filed under, so the list answers "whose
  paperwork is this" without opening anything. Clicking anywhere on a row opens the preview dialog, the *Record*
  link under the title goes to `/documents/<id>`, and the customer links through to the account with a `from=`
  way back. The **Type** filter offers the chips actually stored — `document_type` is the file's extension,
  upper-cased at upload, and has no lookup table behind it — and the two rules the tab obeys hold here too: an
  archived customer takes its files with it, and a document marked for deletion is hidden until the request is
  decided (`listDocuments()`, `getDocumentTypeOptions()`).
- **Upload** — *Add document* on the tab (or *Upload document* on the index) opens a modal: the file, a title, an
  optional description and an expiry. Up to **25 MB**, and only the types in `lib/document-file.ts`: PDF, Word,
  Excel, PowerPoint, OpenDocument, RTF, CSV, plain text, PNG, JPEG, GIF and WebP. The extension decides the stored
  MIME type (a browser's guess is routinely empty on Windows), the size is checked again after the bytes are read,
  and the form refuses an oversized file before it sends it, so the reader gets a sentence rather than a framework
  error. Uploaded from the index, the form asks which customer the file belongs to (`pickCustomer`), because a
  document always belongs to somebody.
- **Dropping a file** — the upload form's file field, the customer's **Documents** tab and the whole `/documents`
  page accept a dropped file (`components/document/document-drop.tsx`). The drop is written into the form's own
  `<input type="file">` through a `DataTransfer`, so what submits is a plain `file` field and the action's contract
  is unchanged. On the tab and the index the drop opens the upload dialog with the file already chosen and the
  title started from the file's name (`public-liability-certificate.pdf` arrives as "public liability
  certificate"). A file drag that misses the target is swallowed rather than navigating the tab to the file, which
  would lose a half-typed form.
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
- **The expiry reminder** — a document whose expiry is inside **30 days** either side of now interrupts
  whichever screen the person is on (`components/document/document-expiry-alerts.tsx`), with
  **Acknowledge** ("never mention this expiry again") and **Snooze** ("ask me tomorrow") on each row and on
  all of them at once, and the same poll draws the number beside **Documents** in the sidebar. Nothing is
  scheduled and nothing is stored ahead of time: `GET /api/documents/alerts` recomputes the list from
  `documents` on every request (`lib/document-alerts.ts`), the way the calendar's reminders do, so a laptop
  that has been shut for a week is told what is true now rather than replayed a backlog. Only the *answers*
  are stored, in `document_expiry_acks` (`npm run db:migrate-document-expiry-acks`) — one row per person per
  document, carrying the expiry it was given against, so **moving a document's expiry re-arms the reminder
  by itself** with no cleanup job and no second source of truth. A snooze never writes `acknowledged_at`, so
  it cannot resurrect an answer already given; a document marked for deletion, or filed under a customer the
  reader cannot see, is never raised; and closing the modal means "not now", remembered for the browser
  session only — hiding is not an answer. `EXPIRY_SOON_DAYS` in `lib/document-expiry.ts` is the one number
  behind the pill's amber tone, the dashboard counters, the reminder and the **Expiring documents** report.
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

### Custom fields

`/settings/custom-fields` (administrators only) adds fields to **customers**, **contacts** and
**quotes** without a code change or a deploy. A field appears on the matching create/edit form
and on the record page as soon as it is saved, and - ticked "Offer as a column" - in that
table's column picker, filters and sorts, and in the report builder, the CSV download and the
printable report. Nothing is cached between requests: the forms, tables and reports read the
definitions when they render.

Each field belongs to exactly one entity and has a **key** and a **label**. The key
(`waste_stream`) is what forms, saved views and report links use, and cannot change once the
field exists; the label (`Waste stream`) is what people read and can be renamed at any time.
Fields are grouped on the form and the record card by their optional **section**.

| Type | Stored as | Notes |
| --- | --- | --- |
| Short text, long text, email, phone, web address | `value_text` | The three typed ones validate their shape on the server; the maximum length is configurable |
| Whole number, decimal | `value_number` | Optional lowest/highest value, enforced on save. Both filter as a min/max range |
| Date | `value_date` | A real `DATE` column, so it sorts and filters as a date rather than as text |
| Yes / no | `value_bool` | Always stores yes or no, so a filter can find "No" as well as "Yes" |
| Picklist | `value_text` (option id) | Choices are rows in `custom_field_options`; renaming one keeps every record that holds it |
| Picklist (several) | `value_text` (JSON array of ids) | Joined by name wherever it is shown, in the picker's own order |

Behaviour worth knowing:

- **Clearing a value deletes the row.** "Not set" has one representation, so `is_empty` and the
  "Not set" filter choice mean what they say. The checkbox is the exception: it always stores
  yes or no.
- **Deleting a choice retires it**, it does not delete it: records keep reading its name, and
  the picker simply stops offering it.
- **Switching a field off** keeps every value and removes the field from the forms, tables and
  reports. **Deleting a field** removes it and every value recorded against it, for good.
- **A field's type cannot change once it holds values** - create a new field instead, which is
  the safe direction.
- The server re-validates every submitted value against the active definitions, on the same
  transaction that saves the record. Unknown `cf_*` inputs (a deleted field's leftovers) and
  values for switched-off fields are ignored, never written.
- Custom values are written inside the record's own transaction, and every save is recorded on
  the record's Updates trail (customer and quote trails, and the owning customer's trail for a
  contact) as one row per changed field.
- Deleting a customer takes its contacts' and quotes' custom values with it. The value table has
  no foreign key to the records it describes - its `entity_id` is polymorphic - so every delete
  path (`purgeCustomers`, contact delete, `deleteQuotes`) removes them explicitly, in the same
  transaction.

Set it up once per database:

```
npm run db:migrate-custom-fields
```

The migration is idempotent and touches no existing row: it creates `custom_fields`,
`custom_field_options` and `custom_field_values`. It is safe to run on a live database, and safe
to run again.

Known limits:

- Tables show custom columns but do not edit them in place; the value is written on the form,
  which is where the field's own rules (required, length, range, choices) can be enforced.
- A new field is never forced into a saved view or a saved report: a view keeps exactly the
  columns it stored, and a report starts with the columns it chose. The plain table shows a
  field marked "Offer as a column"; clear that tick to keep it off the table.
- A picklist cannot pre-select a default for new records (its choices do not exist yet while
  the field is being defined); the other types can.
- The 73 custom fields in the legacy Vtiger database are not imported.

### Reports

`/reports` builds a report out of the data the rest of the app holds: choose what a row is
(**Customers**, **Contacts**, **Quotes**, **Documents**, or **Users** — administrator only), **join up to
three more sources to it**, then the columns, the filters, the group by and the totals, and the report
draws itself underneath — **banded**, so each group's rows sit together with the group's value above them,
or **summarised** into one row per group as soon as it has a total. Nothing is stored on the server: **a
report is its own address**, so it can be bookmarked, pasted into a message, saved by name, printed or
downloaded, and all of those are the same report.

- **A report is one primary source plus up to three joined to it.** Customers can join their contacts, their
  quotes and their documents, a contact can join its customer and its quotes, a quote can join its customer
  and its contact, and a document can join its customer — one hop, and only where a foreign key actually
  exists (a user is reached through `customer.owner`, `quote.created_by` and `quote.modified_by`, not by
  joining `users`). A joined source brings **all** of its columns with it, so a customer report can filter by
  a contact's email, group by a quote's type and total a quote's amount.
- **A document's expiry is the column a documents report is about.** The module carries its title (or the
  file's name when nobody gave it one), file name, type, description, size, expiry, *expired* as a yes/no,
  who uploaded it and when — and the forward-looking operators `in the next N days` / `in the last N days`,
  which together describe exactly the window the blocking reminder watches. The **Expiring documents**
  preset above the builder is that report (`lib/report-presets.ts`), built by the same
  `queryHref(restrictReportState(…))` pair the page uses, so the dialog's **View report** and the preset link
  cannot describe different reports.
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
  *last month*, *in the last 30 days*, *in the next 30 days*), a lookup offers its own choices (statuses,
  industries, owners, quote types) and a boolean column gives *is yes / is no*. Changing the field also
  re-checks the operator: a lookup is asked *is any of*, never *contains*, and an operator that no longer
  fits is replaced rather than applied and silently dropped by the parser.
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

### Calendar

`/calendar` is your calendar, a month at a time, and the one feature in the CRM that interrupts you.

- The **page** is a Server Component (`app/(dashboard)/calendar/page.tsx`) and stays one: the month
  (`?month=2026-03`, defaulting to the server's own) and the chosen day (`?day=2026-03-14`) are in the
  URL, so a day can be linked to — which is exactly what a reminder does — and reloading keeps it in
  view. The grid always draws **six weeks**, Monday first, because a grid that changes height as months
  change makes the page jump; the faded days either side belong to the neighbouring months and carry
  their events too. `CalendarView` is the one Client Component: it owns the dialogs and navigates when a
  cell is clicked, and takes a plain list of events from the query.
- An **event** is a title, a day, an optional time, optional notes, and optionally a customer and one of
  that customer's contacts. The date is a `DATE` and the time a `TIME`, both formatted to `YYYY-MM-DD` and
  `HH:MM` in SQL, so nothing on the way to the browser passes through a `Date` and a timezone — the same
  rule a document's expiry follows. An event need not be about a customer at all.
- An event is **private to whoever wrote it**. Exactly three people see one: its author, an
  administrator, and the colleagues the author ticked under **Share with** on the form
  (`calendar_event_shares`, one row per person, the author deliberately never in it). There is no other
  way in — the old rule, which showed an event to whoever could see its customer, is gone, because it
  put everybody's appointments on everybody's screen. Only the author or an administrator may edit,
  finish or delete an event; a colleague it was shared with reads it and answers its reminder, and the
  dialog offers them no buttons at all.
- The **reminders** are the point. Every event carries up to four leads — **30, 14, 2 and 1 days
  before** — all ticked by default and each one switchable off. When a lead comes due, everybody it is
  shared with gets a **blocking modal** on the next page they open: one row per appointment, with
  **Acknowledge** (never mention it again) and **Snooze** (ask tomorrow), plus **Acknowledge all** /
  **Snooze all** when there is more than one. Closing it with the ✕ or Escape is "not now" — that is
  remembered for the browsing session only, so the next visit is not blocked again but tomorrow is.
- Reminders are **narrower than reading**: they go to the author and the people the event is shared
  with, and never to an administrator who merely *may* read every calendar. Opening somebody else's
  event is reading it; being interrupted about it, and writing an answer of your own against it, is not.
- What fires is **one row per event**: `calendar-reminders.ts` picks the *tightest* lead that has come
  due rather than one row per lead, so a laptop that has been shut for a week gets one reminder about an
  appointment, not four. Answering writes a row per lead for that person (`calendar_reminder_responses`),
  which is what makes Acknowledge mean "I have dealt with this appointment" rather than "I have dealt
  with the 30-day one" — and the 14-day, 2-day and 1-day reminders never come back afterwards. Those
  answers belong to the person, not to the share: un-sharing an event and sharing it again a week later
  does not arrive already acknowledged.
- The rule needs **no scheduler**: a lead is outstanding while
  `acknowledged_at IS NULL AND (snoozed_until IS NULL OR snoozed_until < CURDATE())`, so a lapsed snooze
  brings the reminder back by itself. `CURDATE()` is the floor and the clock: an appointment whose day has
  passed never fires, no backlog is replayed after a weekend, and a browser signing in from another
  timezone cannot make one arrive a day early.
- Whoever **created** an event today is not reminded of it today: writing an appointment is not a reason
  to be interrupted by a modal about it. Marking an event **done** silences it, and a deleted event takes
  its reminders, its share list, and everybody's answers, with it.
- One poll feeds both the modal and the sidebar. `components/calendar/event-reminders.tsx` asks
  `GET /api/calendar/reminders` on mount, on every navigation, on focus, and every five minutes —
  day-grained data does not need a socket — and hands the same number to the shell, which draws it beside
  **Calendar** and on the folded rail's icon corner. `401` stops the poll; there is nothing to catch up on
  afterwards, because the answer is computed from rows every time it is asked for.
- The two questions are answered by **two predicates, in one place** (`lib/data/calendar.ts`):
  `calendarVisibleSql()` is what the grid, the day list and the dialog read (an administrator's is
  `1 = 1`), and `calendarPersonalSql()` is the narrower one the reminder feed reads. They are written
  once so the badge beside **Calendar** can never disagree with what is on the page.
- Every change writes a line on the customer's **Updates** trail (`EVENT_ADDED`, `EVENT_UPDATED`,
  `EVENT_COMPLETED` / `EVENT_REOPENED`, `EVENT_DELETED`) in the same transaction as the change, so an
  appointment about an account is part of that record's history as well as the calendar's.


Every protected screen renders inside one shell — `components/app-shell.tsx`, a Client Component the
`(dashboard)` layout wraps the page in (the page itself stays a Server Component, passed through as
`children`). The shell is exactly one viewport tall and never scrolls itself: the sidebar runs the
full height of the left edge, the content column beside it pins its top bar, and only the content
area scrolls. Pages that need their own panes (the customer table with its views sidebar, the quote
builder) fill the area and scroll internally instead, and the chrome-free `(print)` layout gets none
of it.

- The **sidebar** is the navigation menu and the shell's one warm surface: the brand at the top,
  then a **Workspace** group with the lists opened most often — **Customers**, **Contacts**,
  **Quotes**, **Documents** and **Calendar** — then **Dashboard**, **Mail**, **Reports**, **Settings** and
  **Account**, plus the
  divider-headed, administrator-only **To be deleted**, **Documents to delete** and **Archived**
  links, and **Log out** at its foot. A toggle in its brand row folds it to an icon rail on
  desktop, with the matching expand control at the foot of the rail; below `md` it becomes an
  off-canvas drawer (with a backdrop, closed by Escape or a link) opened from the hamburger. **Mail**
  carries the unread count of the Inbox on its row and **Calendar** the number of reminders due — the
  numbers their own pollers report, redrawn beside the label and, on the folded rail, on the icon's
  corner. At zero they draw nothing at all, and past 99 they read `99+`.
- The **top bar** is a quiet strip over the white canvas: customer search — which submits the
  `f.name` column filter to `/customers`, and collapses to an icon below `sm` — the mail-alerts bell
  and the signed-in user's initials avatar, which links to **Account** and carries the full name and
  email as its tooltip.
- The current page is marked `aria-current="page"` on its sidebar link — the path is the single
  source of truth, so no link carries its own active flag. The active row is a raised, warm pill
  with a small amber marker.
- The chrome has its own palette: the `--shell-*` tokens in `app/globals.css` give it a white canvas,
  a cream sidebar and an amber accent (focus rings included), while the pages inside keep the green
  `--accent` they were designed around.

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
  customers as *Other status* rather than leaving a silent gap. The legend shows the first four rows
  and folds the rest behind **View more**.
- **Top industries** is a horizontal bar chart (a bar per row, sized against the largest), because
  industry names are long enough that a bar chart reads better than a pie. Its rows are links to
  `/customers?industry=<id>`, so it is still clickable without JavaScript. Four bars show by
  default; the rest wait behind the same **View more**.
- Both lists keep the cards level however many statuses or industries exist: the fold is a native
  `<details>`/`<summary>` (`components/dashboard/chart-view-more.tsx`), not client state — it is
  keyboard-operable, needs no hydration, and every row stays in the HTML. The label counts what is
  hidden and becomes **Show less** when opened; bars are scaled against the tallest of *all*
  industries, so unfolding never re-scales the ones already on screen.
- The watchlist and the recent communications list below them are unchanged. Its two document counters count
  from `NOW()` at hour precision, so a certificate lapses when it actually does rather than at midnight, and they
  skip documents marked for deletion — see [Documents](#documents).

### Record pages

A customer, a contact and a quote share one header, one card and one tab strip, so the three
records read as parts of the same application rather than three pages that happen to sit beside
each other:

- **The header** is `RecordHeader` (`components/record-page/record-header.tsx`): a bronze-ringed
  avatar (initials, or a document mark on a quote), an eyebrow naming the record and its number, the
  name, the badges that describe its state, the actions on the right, and a strip of labelled facts
  (email, phone, account, dates). A quote puts its **total** in that corner as the headline figure,
  and lists its dates, type, owner and customer as the facts underneath it.
- **The sections** are `RecordCard` (`components/record-page/record-card.tsx`) — the warm surface,
  the hairline border and a heading row that can carry a count and one action. `SectionCard`, which
  every tab already rendered into, delegates to it, so Emails, Quotes, Jobs, Updates, Campaigns,
  Comments and Documents picked up the new card without their own markup changing.
- **The tabs** are the shared `RecordTabs`: a cream track with the current tab raised out of it as a
  white pill. The `href`s and `aria-current` are untouched, so every tab is still a shareable deep
  link, the strip still works without JavaScript, and the active tab is announced the same way.
- **The palette** is the shell's warm one rather than the page green — cream surfaces (`#f8f3ec`
  page tint, `#fffdf9` cards), bronze for actions (`#9f6029` to `#85501f`), for links (`#8d622c`) and
  for the active tab. The rules live under `/* Record pages */` in `app/globals.css`, scoped by a
  `.crm-record` wrapper, so the tables, forms and dialogs inside the shell keep the green accent
  until they are restyled in turn. The pairs were checked at 4.5:1 or better: the primary button's
  lightest gradient stop is 4.9:1, links 5.4:1, the active tab 9.2:1.
- **The banners** above a record — Saved, Sent, Marked for deletion, Archived — are tinted cards with
  an icon, the word in bold, the explanation and a link, rather than a `!` in a circle. The archived
  customer's banner says where to review it; the marked quote's says what it is waiting for.
- The status, industry and quote-number chips in `components/badges.tsx` carry the same warm tints,
  which is why the tables, the mail list and the dashboard inherit them too.

### Mail

`/mail` is the mailbox as the CRM mirrors it: the folders down the left, the messages of the open folder
in the middle, and the message somebody opened on the right. Every pane's state is in the URL —
`?mailbox=`, `?folder=`, `?q=`, `?page=`, `?message=` — so each one is a link, the browser's Back button
goes where it looks like it goes, and nothing needs client state.

- The **rail** lists the folders from `mail_folders` in the order a mail client uses, with the unread
  count the mirror holds — the sync sets it from the server's flags, and opening a message or marking
  it unread again moves it. That order comes from `special_use` — inbox, drafts, sent, archive, junk,
  trash, flagged, then everything else by path — and never from the name, because Exchange calls the bin
  "Deleted Items" and a translated mailbox calls it something else again. A nested folder (`INBOX/Jake`)
  is indented under its parent rather than sorted to the bottom of the list. A folder the sync has not
  reached yet shows a warning dot and names the command that would fill it, instead of looking empty.
- The **list** is one page of forty envelopes from `mail_messages`: sender, subject, the snippet the
  sync stored, and the attachment / flag / draft markers, newest first (`internal_at`, then `uid` so two
  rows cannot swap places between pages). Search covers subject, sender and snippet, with `%` and `_`
  escaped. It never reads a body: those two columns are `mediumtext`. A partly mirrored folder shows
  *"300 of 871 mirrored"* rather than a count that looks complete.
- **Opening a message** marks it read. `lib/mail-read.ts` sends one `STORE` of `\Seen` for that UID
  and then records it in the mirror, so the dot on the row and the count on the folder are right in
  the same response; the same module clears the flag when the reading pane's **Mark as unread** is
  pressed. Both go to the server first, because the sync re-upserts `is_seen` from the server's own
  flags — a mirror-only write would be reverted by the next run. Composing a reply is not an open
  and does not touch the flag, and neither does the render that answers a Mark-as-unread press.
- **The body** is the other thing an open costs: `lib/exchange/mail-body.ts` downloads it with
  `BODY.PEEK[]`, which fetches a message without setting a flag of its own, splits it with
  `bodyFromSource()` in the sync's own MIME walk (same charset, transfer-encoding and buffer-only
  boundary as the snippet), and stores both halves with `body_fetched_at`. Every later open is a
  query. The HTML is rendered in a `sandbox=""` frame — no scripts, no navigation out of the frame,
  no access to this origin — and a message that carries only an attachment says so rather than
  rendering its bytes as text.
- **Attachments** are listed from `mail_attachments` (name, size, inline or not), and each one downloads
  through `/api/mail/attachments/<id>`: the mirror stores a part's name and IMAP path, never its bytes, so
  that route reads the one part off the server with `client.download(uid, part_id, { uid: true })`. An
  inline picture is drawn in the frame instead — its `cid:` reference is rewritten to the same route
  (signed, because a `sandbox=""` frame sends no cookie).
- The **mirror** is filled by `npm run mail:sync`, and kept fresh by the listener and by the page itself —
  see [Keeping the mirror fresh](#keeping-the-mirror-fresh). A mailbox belongs to the account whose address
  it carries, is `shared`, or is owned by the signed-in user; an unowned private mailbox is left to
  administrators until it is handed to somebody.

#### On a phone

The same three panes are stacked rather than side by side, and each one takes the screen when it is the
one being used. Nothing is a second layout and no link differs — the URL still says everything:

- The **rail** folds into a drawer behind a **Folders** button above the list, sliding in from the left
  over a backdrop, the way the app's own navigation does. Choosing a folder, pressing **Sync now**, the
  Back button or Escape closes it, because the rail's choices *are* navigations: the drawer
  (`components/mail/mail-folder-drawer.tsx`) is an open flag keyed to the query string it was opened on,
  so a new one shuts it without an effect. The rail inside still renders on the server.
- **An open message takes the phone**: the list folds away (`hiddenOnPhone` in `mail-message-list.tsx`)
  instead of being scrolled past again below the body, and the reader's toolbar carries **Back** — the
  href the row was visited from, so the folder, the search and the page are where they were left.
- **Compose** is a floating button in the bottom-right corner as well as the link in the list's header,
  and the window it opens covers the screen (`max-lg:fixed` on `compose-form.tsx`) rather than sitting in
  a pane: half a window above a keyboard is not a place to write an email. The list keeps clear of the
  button with `pb-20`, which is dropped again above `lg`.

Above `lg` none of that is drawn: the drawer's wrapper is `display: contents` there, so the rail is once
again a direct item of the row and the desktop screen is exactly what it was.

#### Deleting, and putting it back

Hovering a message row shows a bin; the reading pane shows the same action as a labelled button. Delete
is **an IMAP `MOVE` to the mailbox's `\Trash` folder** and nothing else — this application never sends
`STORE \Deleted` or `EXPUNGE`, so emptying the folder stays Outlook's decision and a retention policy
that runs on the server keeps working exactly as before.

- With **UIDPLUS** (which this server advertises) `messageMove()` answers with the UID the message was
  given in Deleted Items, so the existing `mail_messages` row is *moved* with it: `folder_id` and `uid`
  are rewritten, and `deleted_at` / `deleted_from_folder_id` / `deleted_by` record the deletion. The row
  keeps its id, so its attachment rows and any body already downloaded come along — restoring is one
  more `MOVE`, not a re-download. A server without UIDPLUS is asked `SEARCH HEADER Message-ID` in the
  destination instead; if even that fails the row is dropped and the next sync re-reads the message from
  its new folder, which is slow but never wrong.
- **Restore** is the mirror of Delete: `MOVE` back to `deleted_from_folder_id`, the UID the server hands
  out in that folder, and the three columns cleared. The message lands where Outlook would have put it —
  in the folder it came from, at the end of it.
- The **hold is 14 days** (`TRASH_HOLD_DAYS` in `lib/mail-retention.ts`). `npm run mail:sync` drops a
  pointer older than that, and also any pointer whose message has left Deleted Items — emptied in
  Outlook, purged by a retention policy, or already restored by hand. Dropping a pointer only costs the
  ability to restore from here; the message is untouched. Fourteen is deliberately shorter than
  Exchange's thirty-day default, so the CRM always forgets first and can never be the reason a message
  became unrecoverable.
- Deleted Items is **listed but not copied**: the rail shows the folder because deleted mail has to have
  somewhere to go, and the mirror only ever holds the rows this feature put there. Its five thousand
  other messages stay in Outlook, and the folder header says so. `--with-trash` copies them anyway.

#### Writing mail

The reading pane's header carries **Reply**, **Reply to all** and **Forward** under Delete, and the list
header carries **New**: each one opens a compose window in the right-hand pane, seeded from the message the
URL names (`?compose=reply&message=<id>`). Nothing is written until Send is pressed, so all four are plain
links. Below `lg` the window covers the screen instead of a pane, and the floating **Compose** button is
the same link for a thumb.

A send lands **back in the folder the window was opened from**, not on the copy in Sent Items — the folder,
the search and the page it was written from, with the notice above the list. The copy is still what the
notice talks about, and it is where the message really is, but the list a person returns to is the one
they were reading: on a phone the window covered it, and on a desktop it is the pane to their left. A
window opened with no folder at all falls back to the sent folder, and then to the mailbox's inbox.

Sending is three steps in two protocols, and the order is the design (`lib/mail-send.ts`):

1. **Compose once.** `lib/exchange/mail-mime.ts` builds one MIME buffer with nodemailer's `MailComposer`.
   The *same* buffer then goes to SMTP and to the IMAP `APPEND` — build it twice and the copy in Sent Items
   would carry a different `Message-ID` from the message that was delivered. `Bcc` is deliberately **not**
   a composer option: it would be written into the message, and that message is the copy filed in Sent
   Items, so every blind recipient would be readable there. Blind copies travel in the SMTP envelope only.
2. **Deliver** over SMTP (`lib/exchange/smtp-client.ts`), on the settings already stored on the mailbox row
   — no schema change: the same password, `smtp_host`/`smtp_port`/`smtp_secure`, STARTTLS with
   `requireTLS` so a password is never offered to an unencrypted socket. The port is **2525**, not the
   usual 587: from this server's address the mail VIP hands 587 to `CUROCRM.recman.local`, which refuses
   STARTTLS, while 2525 upgrades and carries a self-signed certificate — hence `verify_tls = 0` on the row.
   Those defaults live in `lib/exchange/mail-ports.ts`, which the add-mailbox form reads, so a new mailbox
   opens on the working combination. A failure here is a failure: the window keeps the draft and says why.
3. **File the copy** over IMAP, because Exchange files nothing for a submitted message. The buffer is
   `APPEND`ed to `\Sent` with `\Seen`, fetched back by UID, and stored through `toMirroredMessage()` — the
   same mapper the sync uses — so the row, its attachment part ids and its `body_*` columns describe the
   server's own answer rather than an assumption. Exchange re-stamps the `Message-ID` on submission, which
   is exactly why the copy is read back instead of trusted. Every failure after step 2 is a **note beside a
   successful send** ("sent, but no copy in Sent Items"), never a failed send, because the message is
   already gone and a retry would deliver it twice.

What the window offers:

- **Reply / Reply to all** quote the original (`On <date>, <name> wrote:` and a `<blockquote>`, inline
  styles only), address the sender, exclude the mailbox's own address from every field, keep a subject that
  already says `Re:`, and set `In-Reply-To` + `References` from the mirror's `message_id` and `thread_key`
  so the answer lands in the same conversation in Outlook.
- **Forward** keeps the header block, prefixes `Fw:`, starts a new thread (no `In-Reply-To`), and offers the
  original files as ticked checkboxes — each is read off the server at send time, and only if the part
  really belongs to the message being forwarded.
- **Cc / Bcc** open behind one toggle. **Attachments** are read into the action: 10 MB each, 25 MB in
  total, `next.config.ts` carrying the 26 MB action limit that has to be above them.
- **Pasted pictures** (a screenshot, the toolbar's *Insert picture*) go into the editor as `data:` URLs, so
  they display while composing. At send time `extractInlineImages()` lifts each one out into a real MIME
  part with a `Content-ID` and points the `<img>` at `cid:` — the only form a mail client is guaranteed to
  draw, and the form the reading pane already resolves back to `/api/mail/attachments/<id>`.
- **The mailbox's signature** is already in the body when the window opens, in every mode. It is not a
  field beside the message: the send action forwards whatever the editor holds, so a signature that is
  not in the body is not in the message, and one deleted from the window is not sent either. That is why
  it sits *above* the attribution line and the quote — the order Outlook produces. It lives on the
  mailbox row (`exchange_mailboxes.signature_html`, `npm run db:migrate-mail-signature`), is written on
  **Settings → Mailboxes**, and is pasted from Outlook in the HTML view rather than typed: the editor's
  paste cleaner drops every `style` and `class` it did not write, which is exactly what a signature is
  made of. Its pictures are `data:` URLs put in by *Insert picture* — a logo fetched from a web server is
  a broken image in every inbox that blocks remote content — and the same `extractInlineImages()` step
  turns each one into a real part at send time, so a four-picture signature costs four of the twenty
  parts, not its deliverability. The three lines that belong to a person are written as `{{name}}`,
  `{{job_title}}` and `{{email}}` and resolved for whoever is writing when the window opens
  (`lib/mail-signature`): one company block serves every account, `{{name}}` is their first name and
  surname as **Settings → Users** spells them (`users.first_name` + `users.last_name`,
  `npm run db:migrate-user-names`), `{{email}}` is the mailbox the mail
  leaves from — which is what the `mailto:` beside it has to reach — and a sender with no job title
  (`users.job_title`, `npm run db:migrate-user-job-title`, set on **Settings → Users**) leaves that line
  out instead of leaving a blank one.
- **An untouched window still refuses to send.** `sendMailAction` compares the body's text against the
  signature resolved for the same sender the compose window resolved it for (`isSignatureOnly`, whitespace
  collapsed because the browser re-serialises the table on the way back), so a window nobody typed in is
  refused for having nothing to say — while a message with a line of its own above the signature goes out
  with both.

Nothing is saved as a draft yet: closing the window, or a failed send followed by a reload, loses what was
typed. A draft would be an `APPEND` to `\Drafts` with `\Draft`, which is the one piece of this feature that
is still missing.

#### Keeping the mirror fresh

A mirror is only as useful as its last run, so there are four ways to run one and **one implementation
behind all four** (`syncMailbox()` in `lib/exchange/mail-sync-runner.ts`):

| How | What it copies |
| --- | --- |
| `npm run mail:listen` (IMAP `IDLE`) | INBOX and Sent Items within seconds of the server saying the folder changed; **every folder that holds mail** on the sweep (`--interval`, default five minutes) |
| Opening `/mail` | the folder on screen, if it has not been synced for `MAIL_VIEW_SYNC_SECONDS` (default 60) |
| **Sync now** in the rail | INBOX + Sent + Drafts + the folder on screen, reconciled |
| `POST /api/mail/sync` | every active IMAP mailbox with `sync_enabled = 1`, **every folder that holds mail** (Deleted Items excluded), reconciled |

- **Sync on view** is why the page can be trusted without a terminal. It happens before the list is
  queried, so the rows on screen are what the server holds now. It is one folder, no reconciliation, at
  most 200 messages (`APP_SYNC_LIMIT`), and no log output — the numbers land in `mail_folders` where the
  rail reads them. A mailbox with no folders at all gets a full sync instead, because "run the script" is
  not an answer a screen should have to give. A failed run is recorded on the folder and the mailbox and
  shown; the page still renders everything the mirror already had.
- **Sync now** is a plain `<form>` whose action is `syncMailAction`, so it works before hydration and needs
  no JavaScript. It covers Sent and Drafts on purpose: a message just sent, or a draft being written in
  Outlook, then appears in the rail without waiting for the schedule.
- **The schedule** is `app/api/mail/sync/route.ts`, guarded by a bearer token:

  ```powershell
  # .env
  MAIL_SYNC_TOKEN=<a long random string>   # node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"

  # every fifteen minutes, in Task Scheduler (or a .bat it runs) — the listener in the next
  # section is what makes mail arrive in seconds; this is the net under it:
  curl -sS -X POST -H "Authorization: Bearer <the same token>" http://127.0.0.1:3000/api/mail/sync
  ```

  With no `MAIL_SYNC_TOKEN` the route answers **503** ("not switched on") rather than 401, and a wrong
  token answers **401** — compared with `timingSafeEqual`, exactly like the Brevo webhook. It walks every
  mailbox even when an earlier one failed, answers `200` with `{ ok, mailboxes, failed, fetched, inserted,
  results }`, and records each failure on that mailbox's row: a scheduler that retried on any non-2xx
  would hammer a broken credential every minute.

  `MAIL_VIEW_SYNC_SECONDS=0` makes every page view sync; anything above is a throttle, because each render
  of the list is otherwise one IMAP session.

- **Campaign statistics are pulled, not pushed.** Brevo reports opens, clicks and bounces by posting
  to `/api/webhooks/brevo`, and this CRM cannot be reached from the internet: `crm.recman.com` answers
  `NXDOMAIN` outside the office, so every delivery Brevo attempts fails, forever. The direction is
  therefore reversed — `POST /api/email/reconcile` asks Brevo for each recent campaign's report and
  stores it. `npm run db:migrate-campaign-stats` creates the table it is stored in.

  ```powershell
  # .env — optional; empty falls back to MAIL_SYNC_TOKEN so one job can do both
  EMAIL_STATS_SYNC_TOKEN=<a long random string>

  # the same fifteen-minute schedule that runs the mail sync
  curl -sS -X POST -H "Authorization: Bearer <token>" http://127.0.0.1:3000/api/email/reconcile
  ```

  A run costs **one** Brevo request per campaign whose report has not moved since last time (a hash of
  the report short-circuits it), and queues one export per non-empty subset when it has. Exports are
  asynchronous on Brevo's side, so the run that asks is usually not the run that downloads — the next
  one collects them, which is why a newly sent campaign's per-recipient detail can lag by one cycle.
  `npm run email:reconcile` does a single pull by hand and prints what it found; **Refresh from
  Brevo** on a campaign page runs the same code and waits a few seconds for the exports. Nothing
  between Brevo and this CRM is reachable from outside, so no webhook has to be registered — and the
  button that would register one refuses, explaining why rather than leaving a webhook that fails
  every delivery.

  **On RCM-APP01 nothing runs this yet**, so statistics only move when somebody presses the button or
  runs the command. The job is one line when it is wanted — `scripts/lib/load-env.mjs` resolves `.env`
  from the script's own folder, so no `cd` is needed and the token never appears in the task's command
  line (which Task Manager and the event log both show):

  ```powershell
  schtasks /Create /F /TN 'CuroEmailReconcile' /SC MINUTE /MO 15 /RU SYSTEM /RL HIGHEST `
    /TR '"C:\Program Files\nodejs\node.exe" "C:\inetpub\wwwroot\new_curo\scripts\email-reconcile.mjs"'

  schtasks /Run /TN 'CuroEmailReconcile'          # prove it once, by hand
  ```

  Fifteen minutes matches Brevo's own reporting lag; a fifth of that only spends requests. The command
  exits non-zero when the pull fails, so *Last Run Result* goes red instead of the numbers going quietly
  stale. `CuroMailTick` is not a home for it: one is a mail sweep, the other talks to Brevo, and a slow
  export download must not hold the mail mirror back. If you schedule the route with `curl` rather than
  the script, send a body (`-d ''`): a POST with no `Content-Length` is answered **411** by IIS before the
  app ever sees it, while the script's `fetch` sets the header itself and the loopback address has no IIS
  in front of it at all.
- **A template is the words, with no audience attached.** `/campaigns/templates` keeps reusable
  subject, preheader, body and plain text in `email_campaign_templates` (`npm run
  db:migrate-campaign-templates`), deliberately **not** a campaign row with an empty report: the
  campaign list, the send steps and the webhook all read every row of `email_campaigns` as a mailing
  that is going somewhere, so a template lives in its own table and cannot be sent by accident. The
  composer lists them as an optional starting point; picking one **copies** subject, preheader, body
  and plain text over what is in those fields (the campaign name is left alone), which is the whole
  reason a campaign keeps the words it actually left with — revising or deleting a template never
  rewrites a mail that has already gone out, and no campaign row holds a template id. **Save as
  template**, above the composer's buttons, is the same idea in reverse: it seeds a template from the
  body on screen and writes the template alone, leaving the campaign being composed unsaved. Templates
  are shared, not personal — every signed-in user reads them, because everyone who writes a campaign
  picks from them, while only an administrator may add, edit or remove one (`requireAuthor` in
  `lib/data/campaign-templates.ts`, re-checked there rather than trusted from the hidden buttons,
  since a Server Action is a public endpoint). A name is unique and compared case-insensitively —
  "Spring offer" and "spring offer" are one name — because the picker identifies a template by it, and
  a clash comes back as a form error on the name field rather than a crash. The limits are the
  campaign's own (150-character name, 200-character subject and preheader, a 300 kB body), so the two
  forms cannot disagree, and the send still adds the letterhead's footer and the unsubscribe link, so
  neither belongs in a template.
- **Every campaign is sent on the company's letterhead.** `lib/email/render.ts` wraps whatever the author
  wrote in the envelope a business letter needs — the logo, the company's two greens as a rule across the
  top of the card, and under the body the registered name, the address it trades from, the telephone
  number, the website and the company and VAT numbers. `lib/email/brand.ts` holds those facts, so the
  letterhead and the footer cannot disagree with each other; the composer previews with the same code the
  send pipeline uses, so what an author sees is what a recipient gets. The logo is **embedded** as a base64
  data URI (`lib/email/brand-logo.ts`, generated from `public/logo.png` by `npm run email:embed-logo`)
  rather than linked: `crm.recman.com` does not resolve outside the office, so a URL would be a broken
  image in every inbox — the mailbox signature has carried its logo the same way since it was written.
  That file is the horizontal 1024 × 305 lock-up supplied for the letterhead; the print view keeps the
  stacked `public/quote/logo.png` it was extracted with. The script crops the transparent margin the
  artwork sits in (1009 × 201 of ink at offset 7, 52), draws the mark at twice the size the `<img>`
  prints — a 400 × 80 bitmap for a 200 × 40 mark, so a retina screen has pixels to spend — and
  quantises it to 256 colours, which on a two-green logo is invisible (mean error a tenth of a colour
  level, worst channel 4) and lands the picture at 19.5 KB of base64 instead of 37. That size is the
  point: the bytes ride in every campaign's `htmlContent`, and Gmail clips a message whose HTML passes
  about 102 KB. To change the logo: replace that PNG, run the script, commit the regenerated module —
  the ink is measured from the file's alpha channel, so nothing has to be measured by hand.
- **The unsubscribe link is Brevo's, not ours.** Every campaign footer carries Brevo's
  `{{ unsubscribe }}` merge tag (`lib/email/render.ts`) rather than a URL this app builds: Brevo
  substitutes it per recipient, hosts the page itself, and records the click against the contact —
  which is the only place an unsubscribe *can* be recorded when nothing outside the office network
  can reach this CRM. The deployed campaign that got this wrong is the reason the rule is written
  down here: it shipped `https://crm.recman.com/unsubscribe?e={{ contact.EMAIL }}` from a build
  older than the merge-tag change, Brevo never substituted the tag, and the footer link went
  nowhere. `npm run email:check-footer` reads the newest sent campaign back from Brevo and prints
  every unsubscribe href with a ✅ / ⚠️ / ❌ verdict (`--id <n>` for a specific one); run it after a
  one-recipient send and after any change to the footer. A sent campaign cannot be edited, so a
  wrong link means: deploy, then send again.
- **An unsubscribe arrives with the statistics.** The click lands in Brevo's recipient export, and
  the pull described above folds it into `email_marketing_subscriptions` (`status='unsubscribed'`,
  `source='webhook'`) on its next run; from then on the composer counts the address as skipped.
  That is bounded by the same 30-day window the pull walks (`--days`, up to 365): a click on an
  older campaign is not copied here — Brevo's own blacklist still stops the address, so the cost is
  a list that disagrees with Brevo, never a second mailing.
- **Send test** is the one message that does not get the merge tag, because it is transactional and
  has nothing to resolve it: it links to this app's `/unsubscribe` page — and when `APP_URL` does
  not resolve from the internet (the same `publicOriginProblem` check the webhook button makes) the
  footer carries no link at all and says so, rather than a link nobody can open.
- **The schedule copies every folder**, where a screen copies the one it is showing. That is the whole
  reason it exists: a folder only refreshes on a page view, and nobody opens Archive, so Archive would
  only ever be as current as the last time somebody looked. Deleted Items is still left alone — the
  folder is listed, not copied — so a scheduled run cannot import thousands of messages somebody deleted
  in Outlook. It inherits the same `APP_SYNC_LIMIT` ceiling of 200 messages per folder per run: a mailbox
  a quarter of an hour behind catches up in the one run, a brand-new 2 000-message Inbox fills over about
  eleven, and `npm run mail:sync -- --all-folders` is how to prime a fresh mirror without waiting for the
  timer.

#### The listener (`npm run mail:listen`)

Everything above *pulls*: a page view or a timer asks the server what it has. `scripts/mail-listen.mjs` is
the one thing that is *pushed*, and it is what turns "five minutes" into "three seconds". It can run two
ways: as a resident process (the optional `CuroMailListen` NSSM service) or as the `--once` sweep under
Task Scheduler. RCM-APP01 runs the sweep — `CuroMailTick`, every five minutes — so on that server "seconds"
is "up to five minutes", and nothing holds an IMAP connection open overnight. Step 7 installs either.

- **One IMAP `IDLE` session per mailbox**, re-armed for ever: the client breaks and re-arms IDLE every four
  minutes (`maxIdleTime`), because a server may close a session that has idled for about half an hour —
  Exchange does — and that re-arm doubles as the heartbeat that notices a dead peer. `socketTimeout` is
  raised to fifteen minutes for the same reason: the app's 120 s would fire during IDLE, and imapflow
  answers a socket timeout with a recovery `NOOP` that *ends* IDLE, which nothing would restart.
- **A change triggers a run.** `exists` and `expunge` on INBOX set a flag; three seconds of quiet later the
  listener calls the same `syncMailbox()` as everything else, for INBOX **and Sent Items** (a message sent
  from Outlook belongs in the customer's timeline too), **reconciled** — the trigger may well have been
  *deletion* in Outlook, and reconciliation is what makes that row disappear here.
- **The sweep is the safety net.** Every `--interval` (default 300 s) a run copies *every* folder that
  holds mail, which is the only thing keeping Drafts, Junk and Archive current: IDLE only reports on the
  selected folder. It also self-heals, because a session that died without a word is followed by a sweep
  that reads the folders anyway.
- **Two sessions per mailbox**: one that idles (long-lived) and the one `syncMailbox()` opens per run
  (short-lived). Exchange allows 16 concurrent sessions per mailbox by default, so this is nowhere near a
  limit, and it is also why a run that fails cannot disturb the watch.
- **Failures back off instead of hammering.** A dropped session retries after 5 s, doubling to 5 minutes,
  with jitter so mailboxes do not return together. A *refused sign-in* waits fifteen minutes — a rotated
  password retried every few seconds is how an Exchange account gets locked out — and at most `--max-runs`
  syncs run at once across all mailboxes, so a network blip cannot turn into ten simultaneous sign-ins.

| Flag | Meaning |
| --- | --- |
| `--mailbox <email\|id>` | Watch one mailbox (repeatable). Default: every mailbox with `sync_enabled = 1` and `is_active = 1` |
| `--interval <seconds>` | The full sweep; `0` turns it off. Default 300 |
| `--debounce <seconds>` | How long to wait after an event before syncing. Default 3 |
| `--max-runs <n>` / `--stagger <seconds>` | Syncs in flight at once (default 2) / how far apart the mailboxes sign in at start-up (default 2) |
| `--once` | Sweep each mailbox once and exit — a smoke test that needs no service |
| `--verbose` | The runner's own narration, plus every IDLE re-arm |

**Two writers, one watermark.** The listener, the page and the scheduled task can sync the same folder at
the same moment, and none of them can see the others (the single-flight map in `lib/mail-sync.ts` is one
process). What that costs: a run that read nothing writes back the watermark it read at the start, so a
slower run can move it backwards and the next run re-reads a handful of envelopes that
`mail_messages_uid` already holds — a duplicate-read, never a duplicate row. What it cannot cost is a
message: the watermark only advances to `uidNext - 1` from a run that read to the end, and reconciliation
compares the server's UID list with the stored one, so two runs agree. That is why the scheduled task is
kept, slowed to fifteen minutes (step 8), rather than deleted: it is the net for the case the listener
cannot cover for itself — a listener that is not running. `GET_LOCK('curo:mail:<mailboxId>', 0)` is the
one-line upgrade if the logs ever show the re-reads mattering.

`logs\mail-listen.log` on the server is the history: one line per event (`📬 INBOX 2036 → 2037`), one per
run (`✅ fetched 1, inserted 1 in 1.3s`), one per reconnect, and one per announcement — `🔔
jay@recman.com: queued 1, sent 1` says a run brought in mail that somebody's browsers were told about
(see the next section). A run that inserts nothing announces nothing, because most sweeps do.

#### New mail, while the CRM is open

The bell in the top bar is the unread count of the Inbox, and a toast in the corner of the screen
announces each message that arrives while somebody has the CRM open. It is `lib/mail-alerts.ts` on the
server, `GET /api/mail/alerts` for the answer, and `components/mail/mail-alerts.tsx` for the bell, the
toasts and the panel behind them.

- **The bell counts the Inbox**, over every mailbox the person may open — the same number the rail shows
  on that folder, from the same table. Nothing to configure: no env var, no per-person setting. The
  sidebar's **Mail** row draws that same answer, handed up from the bell rather than fetched a second
  time, so the bell and the row cannot disagree and the chrome costs one request. The badge moves at
  poll speed: read a message in the CRM and it drops on the next poll or navigation, not on the click.
- **It polls, every forty-five seconds**, plus immediately on every navigation, on `focus` and when the
  tab comes back into view. `/api/mail/alerts` answers `{ cursor, baseline, unreadTotal, messages }` and
  is `no-store`. There is no `EventSource` and no websocket, because the process that actually knows
  about new mail is `mail-listen.mjs` and this one cannot hear it: the freshest a browser can honestly
  be is as fresh as the last poll. Forty-five seconds is under the minute a person counts as "now" and
  far above the three seconds the listener takes to notice a message — as long as the listener is
  running. A bell with no listener is a bell that is up to fifteen minutes late, from the task.
- **A cursor, not a "read" flag.** `localStorage['curo.mail.alerts.cursor']` holds the instant of the last
  answer, per browser. A cursor that is missing, in the future or more than half an hour old is sent as
  no cursor at all, and the server answers `baseline: true` with no messages: coming back in the morning
  must not replay the night's mail as twenty toasts, and the first poll after signing in must not
  announce the whole inbox. Two tabs on one PC share that cursor, so a message is announced in whichever
  tab asked first rather than in both — the count on both is right either way.
- **What counts as new**: Inbox (`special_use = 'inbox'`), not a draft, not something this CRM moved to
  Deleted Items, still unread, and not a copy of something the mailbox owner sent themselves. A message
  that arrived *and was read in Outlook* between two polls is not announced — it is not waiting for
  anybody.
- **Nothing is announced twice.** The query reaches two minutes back past the cursor, so a sync that
  stamps `internal_at` just before the poll that preceded it cannot lose a message, and the ids already
  announced are remembered in `sessionStorage` so a reload does not repeat them.
- **The toast** is `role="status"`, `aria-live="polite"`, three at a time for eight seconds each; hovering
  pauses it and leaving restarts the clock. It names the mailbox and the sender, links straight to the
  message, and the fourth and later collapse into *"and 3 more in Mail"*. Opening `/mail` re-renders the
  page if the total moved, so the rail's counts and the dots on the rows match the toast without a manual
  reload — but never over an open compose window or while somebody is typing in a field. Both the stack and
  the bell's panel are `createPortal`ed into `<body>`: the bell lives inside `.crm-header`, and that rule's
  `backdrop-filter` makes the header the *containing block* for `position: fixed` descendants, which pinned
  a `fixed bottom-4 right-4` stack to the top of the sixty-pixel header. Any future `fixed` element inside
  the shell needs the same treatment, or it will be trapped the same way.
- **Desktop alerts are opt-in**, from the button in the bell's panel: `Enable desktop alerts` asks the
  browser once. Asked for on load, a permission prompt is refused and the refusal is remembered for the
  site, which is why there is no automatic prompt. What happens next is the next section — with a push
  subscription the browser is told directly, and without one (no service worker, no keys configured, or
  Android Chrome) a message that arrives while the tab is in the background still raises an operating-
  system notification from the page itself, tagged with the message id so it cannot appear twice. A
  visible tab gets the toast instead, never both.
- **It is per browser profile, not per person.** A permission belongs to the profile on that PC: a shared
  machine notifies whoever is signed in to that browser, and an Incognito window or a roaming profile that
  resets on logoff has to be asked again. The bell and the toasts are the part that works everywhere,
  because they need no permission at all.
- **Android Chrome needs the push half**: it refuses `new Notification` from a page altogether, so
  without a service worker and a subscription the bell and the toast work and nothing buzzes — which is
  exactly what the next section adds.
- **What this is not**: it does not deliver while the CRM is closed. That is what the next section is
  for, and nothing above would change: this is the part that decides *whether* there is anything new.

#### New mail, while the CRM is closed (Web Push)

The bell covers a tab that is open. This half covers the one that is not — the browser shut, the phone
in a pocket — which needs a **service worker** and the browser's own **push service**, because there is
no socket from a server to a closed browser. It is `lib/mail-notify-core.ts` for the decisions,
`public/sw.js` for the notification, and four small routes under `/api/mail/push/`.

- **Two tables** (`016_mail_push.sql`, applied with `npm run db:migrate-mail-push`):
  `mail_push_subscriptions` — one row per **browser profile**, keyed on a SHA-256 of its endpoint —
  and `mail_notifications`, the outbox, one row per `(message, person)` with a unique key that makes
  two runs discovering the same message collapse instead of duplicating.
- **Who gets told**: the inverse of who may open the mailbox — `shared` is everybody, an owner or the
  person whose own address the mailbox carries is that person, an unowned mailbox is administrators',
  then narrowed to the people who actually have a browser subscribed. `lib/mail-notify-core.ts` and
  `listMirrorMailboxes` have to stay inverses: whoever can open the mailbox is who hears about its mail.
- **What gets told**: the Inbox only, unread, not a draft, not something the CRM deleted, not a copy of
  something the owner sent themselves, received within `MAIL_NOTIFY_WINDOW_MINUTES` (default 15) and not
  already in the outbox — the same rule the bell reads. At most ten messages per run, newest first: forty
  notifications at nine in the morning is not news, it is a wall.
- **Where it is triggered**: the listener, when a run inserts something (`🔔 jay@recman.com: queued 1,
  sent 1` in `logs\mail-listen.log`), and `POST /api/mail/sync` after its walk, in `after()` so the
  scheduler is not kept waiting on FCM. The flush drains the whole outbox, so the five-minute sweep is
  also the retry for anything the listener could not deliver. **On RCM-APP01 that trigger is
  `CuroMailTick`** — a Task Scheduler entry that runs `scripts\mail-listen-task.cmd` every five minutes
  (one sweep, then `mail-notify --flush-only`); see the end of step 7. Nothing else on that server calls
  `notifyNewMail`, so if the task is disabled, nothing is ever announced and `mail_notifications` stays
  empty for ever — which is exactly how the feature looks broken while every subscription is healthy.
- **A shared PC is the interesting case.** A subscription belongs to the browser profile, so the shell
  claims it on every page load: signed in with notifications allowed, the row is re-pointed at whoever
  is there now; signed in with them refused, the row is deleted. That is the whole mechanism by which the
  previous user stops getting their mail on somebody else's screen.
- **`/account/alerts`** lists the browsers this person has alerts on in, with the push service each one
  talks to, when it was last seen, and a **Turn off** button. The browser that gets turned off finds out
  on its next page load — the claim answers `known: false` and the page drops its own subscription — which
  is what makes "switch off the PC I left at the office" work.
- **The notification** is tagged with the message id, so two pushes about one message collapse; clicking
  it focuses the CRM (opening it if it is not running) and goes to the message. When a window *is* visible,
  the worker hands the alert to the page instead, which shows its own toast — nobody gets both.
- **Dead subscriptions are retired, not retried for ever**: a `404` or `410` from the push service sets
  `is_active = 0`, five consecutive other failures do the same, and a profile nobody has loaded for thirty
  days is switched off by the flush. A failed send is retried up to three times, then `failed_at` says it
  is finished with; the reason is in `mail_notifications.error`.
- **`sw.js` handles `push` and `notificationclick` and nothing else.** No `fetch` handler: this
  application is server-rendered, and a worker that answered navigations from a cache nobody remembers is
  the one bug that would be impossible to explain. `next.config.ts` serves the file `no-cache` with an
  explicit `application/javascript` content type, because a proxy that guesses `text/plain` makes the
  browser refuse to register it — silently.

**Setting it up** (once per deployment; the app must be served over **HTTPS** — `http://server:3000` will
not do, because browsers only grant a service worker on a secure origin):

```powershell
npm run mail:gen-vapid        # MAIL_VAPID_PUBLIC_KEY / MAIL_VAPID_PRIVATE_KEY / MAIL_PUSH_SUBJECT
#   paste the three lines into .env, then:
npm run db:migrate-mail-push  # creates the two tables and reports whether the keys are configured
```

then restart `NewCuro` so the new `.env` is read. If the optional `CuroMailListen` service is installed it
needs a restart too (new code); the `CuroMailTick` sweep picks new code up on its own next run. Then press
**Enable desktop alerts**
in the bell's panel on each browser that wants them.

- **The key pair is per deployment, and replacing it invalidates every subscription** — every browser has
  to turn alerts off and on again — so generate it once and keep it beside `EMAIL_SECRET_KEY`. Two
  deployments pointing at the same database (the server and a laptop) must share the same pair.
- **A subscription is bound to the origin.** Moving the app to another hostname, even https to https,
  makes every browser subscribe again. Change `APP_URL` and the keys together, and expect to ask people
  to re-enable.
- **The server must be able to reach the push services** — `fcm.googleapis.com` (Chrome, Edge, Android),
  `updates.push.services.mozilla.com` (Firefox) and Apple's push hosts — over 443. A proxy that blocks
  them does not break the CRM; it fills `mail_notifications.error` with the reason, which is where to look
  when the bell works and nothing buzzes. `MAIL_PUSH_ENABLED=0` turns sending off and keeps the keys.
- **`npm run mail:notify`** is the smoke test: it prints what it queued and sent for the mailboxes the
  listener watches, and `-- --flush-only` retries the outbox without touching the mirror.

### Screens

| Route | Description |
| --- | --- |
| `/login` | Email + password sign-in (Server Action; works without JavaScript) |
| `/dashboard` | Tinted counters (customers, contacts, communications, the last 30 days), a donut of customers by status and a bar chart of the top industries — both plain SVG, no chart library — a compliance/pipeline watchlist, and the 10 most recent communications. See [Dashboard](#dashboard) |
| `/mail` | The mailbox as the CRM mirrors it: a rail of folders with their unread counts, a searchable page of envelopes, and a reading pane whose body is downloaded the first time a message is opened. Opening a message marks it read on the server, and Mark as unread in the reading pane puts it back. Delete and Restore on every row (and in the reading pane) are `MOVE`s to and from Deleted Items, with a 14-day hold. On a phone the rail is a drawer, an open message takes the screen, and Compose is a floating button; Send returns to the folder the window was opened from. See [Mail](#mail) |
| `/customers` | Flexible data table (TanStack Table v9): per-column filters, sortable headers, whole-row click-through, column picker, bulk archive and per-user saved views |
| `/customers/new` | Create a customer (shared form; the account number is allocated automatically). The account name checks for duplicates as you type, and a same-name, same-postcode account cannot be created without ticking "I've checked — this is a separate account" — see [Duplicate customers](#duplicate-customers) |
| `/customers/[id]` | Customer record with tabs — Details (inline-editable), Contacts (linking to each contact), Quotes, Jobs, Updates, Comments, Documents (upload, preview, download, mark for deletion) |
| `/customers/[id]/edit` | Edit the customer and its primary address with the same form |
| `/customers/duplicates` | Review of suspected duplicate customers, tiered A–E and filterable by tier and free text, where a copy can be soft-deleted — see [Duplicate customers](#duplicate-customers) |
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
| `/documents` | Documents table (same registry-driven table as `/customers` and `/quotes`): per-column filters, sortable headers, column picker and paging over every live document, with its customer, type, size, uploader and expiry, newest upload first. A click on a row opens the file in a preview dialog, **Record** goes to the document's own page, and **Upload document** — or dropping a file anywhere on the page — opens the upload dialog, which asks for the customer. See [Documents](#documents) |
| `/documents/[id]` | One document's record: the file itself (PDF and images in place, otherwise a download), its facts (uploaded name, size, type, who filed it, expiry to the hour) and its description, with Edit and Download. `?updated=1` confirms a save; `?preview=1` lets an administrator look at a document marked for deletion |
| `/documents/[id]/edit` | Edit the document's title, description and expiry. The file itself cannot be replaced — a different file is a different document |
| `/documents/to-be-deleted` | **Administrators only**: review the documents marked for deletion — delete them permanently (row and file) or refuse the request — and see the most recent permanent deletions |
| `/calendar` | Your calendar: a month grid (`?month=`, `?day=`), the chosen day's events beside it, and add / edit / mark-done / delete in dialogs. An event is **private** — visible to its author, to administrators and to whoever the author ticks under **Share with** — and only the author or an administrator may change it. Each event may be attached to a customer and one of its contacts, and carries up to four reminders (30, 14, 2 and 1 days before) that block the screen until they are acknowledged or snoozed. See [Calendar](#calendar) |
| `/settings` | Settings hub: a styled card per area of reference data — Industries, **Customer statuses** and **Users** (administrators only) are live, **Customer access** (administrators only) sits with them, and Quote types, Quote catalogue and Assignment groups are badged **Coming soon** until their pages exist |
| `/settings/industries` | The industry picklist: sort order, active flag, and how many live customers hold each value. Anyone can add one; only an administrator can change, switch off or remove one |
| `/settings/customer-statuses` | The customer status picklist: code, name, the badge colour, sort order and how many live customers hold each value. Anyone can add one (colour included); only an administrator can change, switch off or remove one |
| `/settings/users` | **Administrators only**: the accounts that can sign in, with add / edit / delete in modals, temporary passwords, the admin flag, lockouts, who last signed in, the first name and surname their email signature prints, and the job title that sits under them |
| `/settings/access` | **Administrators only**: one switch per account between **All customers** and **Own + groups**, what that account would see today (its own, its groups' and the unassigned customers), its groups, and the trail of changes — see [Customer access](#customer-access) |
| `/settings/mailboxes` | **Administrators only**: the mailboxes the CRM reads over IMAP — credentials stored encrypted, an IMAP and an SMTP endpoint per account, a health check that lists the folders and names the Sent folder, and the last mirror run. See [Mail](#mail) |
| `/account/password` | Change your own password (forced prompt after an admin reset) |
| `/reports` | The report builder: what a row is, which columns, which filters, grouping and totals, saved reports, CSV download and a link to the printable page — see [Reports](#reports) |
| `/reports/print` | A report as a printable page, in the chrome-free `(print)` layout, with the filters written out and Print/save-as-PDF through the browser |
| `POST /api/auth/login` · `POST /api/auth/logout` · `GET /api/auth/me` | JSON endpoints |
| `GET /api/reports/export` | The report as a CSV download (`Content-Disposition: attachment`), every matching row up to 50,000 |
| `GET /api/documents/[id]/file` | A stored customer document — the only way to the bytes. Re-checks the session and the customer's scope, serves PDF/images/plain text inline and everything else as an attachment, with `nosniff` and `default-src 'none'; sandbox`. `?download=1` forces the download; `?preview=1` is an administrator looking at a document marked for deletion |
| `GET /api/calendar/reminders` | The reminders this person owes an answer to today: `{ today, dueCount, reminders }`, computed from rows on every request (`cache-control: no-store`, `401` when signed out). Narrower than the calendar itself — their own events and the ones shared with them, an administrator included — so the badge always matches what they can act on. The modal and the sidebar's **Calendar** badge both read this one answer — see [Calendar](#calendar) |
| `GET /api/documents/alerts` | The documents inside the expiry window this person still owes an answer about: `{ today, total, alerts }`, computed from rows on every request (`cache-control: no-store`, `401` when signed out). `total` is counted and `alerts` is capped at 20, so the badge is honest even when the modal cannot show everything. The expiry dialog and the sidebar's **Documents** badge both read this one answer — see [Documents](#documents) |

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
needs no separate page per action: the list gives each account's first name, surname and job title (what the
signature prints), its role, its state — *Locked out* after five failed attempts, *No password*
(`password_hash` NULL cannot sign in), *Must change password* — and when it last signed in,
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
| `npm run db:migrate-mail` | Idempotently prepare the mailbox mirror — `exchange_mailboxes.protocol` / `imap_*` / `smtp_*` / `sent_folder` / `owner_user_id` / `visibility` / `sync_*` and the `mail_folders`, `mail_messages`, `mail_attachments` tables (reads `scripts/sql/014_mail_sync.sql`). Existing mailboxes keep working: the new columns default to the EWS settings they already had |
| `npm run db:migrate-mail-trash` | Idempotently add the trash hold — `mail_messages.deleted_at` / `deleted_from_folder_id` / `deleted_by`, their index, and `mail_folders.synced_uid`, the watermark that stops a restored message (which arrives at the *top* of its folder) from telling the next sync everything underneath is done (reads `scripts/sql/015_mail_trash.sql`). Backfills the watermark for folders that predate it. **Run it before deploying the code** |
| `npm run db:migrate-mail-signature` | Idempotently add `exchange_mailboxes.signature_html` — the signature each mailbox's mail carries, one `mediumtext` column, `NULL` until one is written on Settings → Mailboxes (reads `scripts/sql/018_mail_signature.sql`). Nothing else reads or writes it, so a deployment without a signature behaves exactly as before |
| `npm run db:migrate-user-job-title` | Idempotently add `users.job_title` — the line the email signature prints under a name, one `varchar(120)` column, `NULL` until one is written on Settings → Users (reads `scripts/sql/019_user_job_title.sql`). **Run it before deploying the code**: sign-in selects the new column. A signature whose `{{job_title}}` has no value just leaves that line out |
| `npm run db:migrate-user-names` | Idempotently add `users.first_name` / `users.last_name` — the two halves of a person's name, `varchar(80)` each, and then split every stored `name` into them (reads `scripts/sql/020_user_names.sql`). `users.name` stays and is written as first + last on every save, so every screen that shows a person in one cell reads it unchanged, while the email signature's `{{name}}` prints the two parts. **Run it before deploying the code**: sign-in selects both columns. A surname is optional — an account with only a first name prints that alone |
| `npm run db:migrate-mail-addresses` | Idempotently create `customer_email_addresses` — every address a customer or one of its contacts has been reachable at, open (`valid_to IS NULL`) for the one they use now. It is what keeps mail from an address somebody has since changed reaching their Emails tab, and it is written by `updateCustomer` / `updateContact` in the same transaction as the edit (reads `scripts/sql/021_mail_address_history.sql`). Seeds an open row for every customer and contact that has an address today, and closes the ones the activity trail remembers. **Run it before deploying the code**: customer and contact saves, the sync and `mail:backfill-links` all read or write it |
| `npm run mail:check -- --host <server> --user <login>` | Prove one mailbox over IMAP without touching the database: prints the server's capabilities and sign-in mechanisms, every folder with its uidValidity/uidNext, and the folder a sent copy would be filed to. Password comes from `MAIL_CHECK_PASSWORD` (or `.env`) so it stays out of the shell history. `--port`, `--starttls` and `--no-verify-tls` are available |
| `npm run mail:sync` | Mirror a mailbox into `mail_folders` / `mail_messages` / `mail_attachments` — INBOX only unless `--all-folders` or `--folder <path>` (repeatable). Every mail folder is *listed* in the rail whether or not it is copied, and Calendar, Contacts, Tasks, Notes, Journal, Outbox and the Sync Issues tree are skipped entirely (`lib/exchange/folder-kind.ts`); Deleted Items is listed but not copied unless `--with-trash`. Reads from the stored watermark forwards, so it is re-runnable at any frequency; `--full` re-reads from UID 1, `--limit <n>` takes the oldest n, `--no-snippets` skips the 12 kB per message that produces the preview, and `--dry-run` connects and reads without writing. It also reconciles: a message deleted or moved in Outlook is forgotten here (IMAP has no "this left the folder" notification, only the current list of UIDs), and a trash pointer past its 14-day hold — or whose message has left Deleted Items — is dropped. `--no-reconcile` turns that off. The sync itself never changes a flag (`BODY.PEEK`), though it does record `is_seen` on every row it reads — opening a message is what sets `\Seen`, in `lib/mail-read.ts` — and a folder that fails keeps its watermark so the next run retries it |
| `npm run mail:backfill-links` | File the mail already in the mirror under the customer it belongs to, with the same three steps the sync applies as mail arrives: a live contact's address, then the account's own address, then an address a record has since replaced (`customer_email_addresses`, so run `db:migrate-mail-addresses` first). `--mailbox <address\|id>` limits it to one mailbox and `--dry-run` counts what it would do inside a transaction it rolls back. Only rows with no customer are touched, so it is safe to run again at any time — a message linked by hand or filed from a quote keeps its link |
| `npm run mail:check-linking` | Exercise the rule behind all of the above against the database: which customer a set of recipients belongs to, what an address edit writes to `customer_email_addresses` (old row closed, new row open, saving the same address again a no-op), and that an address a record has since replaced still resolves — plus every branch of the send path (`lib/data/mail-linking.ts`), including a named contact of a *different* customer being ignored and a message the sync already linked keeping its customer. It also runs the mirror's own statements (`lib/exchange/mail-mirror-sql.ts`) over fixtures and compares the answer with what `ownerForAddresses` says, so the sync and the send path cannot drift apart — including a tie between two history rows for one address, a batch of several ids, and a `To`/`Cc` list written with stray spaces, a tab and mixed case. It compiles that module with the repo's TypeScript compiler and stands in for its three imports, then drives it inside one transaction that is always rolled back: it writes its own mailbox, folder, customers and messages, so it needs no fixtures and leaves nothing behind. One line per check; exits non-zero on the first thing that disagrees |
| `npm run mail:listen` | Keep the mirror current *while mail arrives*: one IMAP `IDLE` session per mailbox, a run on every `exists` / `expunge` (INBOX + Sent Items, reconciled, after `--debounce` seconds), and a full sweep of every folder every `--interval` (default 300 s). `--once` sweeps each mailbox once and exits; `--mailbox`, `--max-runs`, `--stagger` and `--verbose` are covered in [The listener](#the-listener-npm-run-maillisten) |
| `npm run email:reconcile` | Pull campaign statistics from Brevo, once, by hand: `GET /emailCampaigns/{id}` for the report, then Brevo's recipient export for the per-recipient detail, folded in through the same code the webhook runs (so an unsubscribe written from the export lands in `email_marketing_subscriptions`). `--days <n>` widens the window it walks (default 30, at most 365 — that window is what bounds consent as well as numbers) and `--limit <n>` caps how many campaigns it takes |
| `npm run email:check-footer` | Ask Brevo whether a sent campaign's unsubscribe link works: decrypts the stored key with `EMAIL_SECRET_KEY`, reads the newest sent campaign (or `--id <n>`, and `--limit <n>` when no id is given) and prints every `unsubscribe` href in its stored `htmlContent` with a verdict — ✅ Brevo's own domain (the `{{ unsubscribe }}` merge tag resolved), ⚠️ some other host, ❌ the literal tag or this app's own `/unsubscribe` route on a host the internet cannot reach (a build older than the merge-tag change). Also prints the campaign's `header` / `footer` settings and the links Brevo tracked. Two GETs and one SELECT: read-only, exits non-zero when the link is broken |
| `npm run email:embed-logo` | Regenerate `lib/email/brand-logo.ts` from `public/logo.png`: the campaign letterhead's logo as a base64 data URI. The script crops the transparent margin off the master, draws the mark at twice the size the `<img>` prints (a 400 × 80 bitmap for a 200 × 40 mark) and quantises it to 256 colours, which lands it at 19.5 KB of base64 rather than 37. Run it — and commit the result — whenever that PNG changes. It has to be embedded rather than linked, because `crm.recman.com` does not resolve outside the office network, so a URL would be a broken image in every recipient's inbox |
| `npm run db:migrate-reports` | Idempotently create `user_saved_reports` — the per-user saved reports the report builder keeps (reads `scripts/sql/007_saved_reports.sql`) |
| `npm run db:migrate-custom-fields` | Idempotently create the administrator-defined field tables — `custom_fields`, `custom_field_options`, `custom_field_values` (reads `scripts/sql/017_custom_fields.sql`). Touches no existing row, so it is safe on a live database |
| `npm run db:migrate-customer-duplicates` | Idempotently add the two indexes the duplicate lookup reads — `customers.name` (deliberately **not** unique: the Vtiger import has real same-name accounts at different postcodes) and `customers.email` (reads `scripts/sql/022_customer_duplicate_index.sql`). No row is rewritten |
| `npm run db:migrate-campaign-templates` | Idempotently create `email_campaign_templates` — the reusable campaign subject, preheader, body and plain text, with no audience, no status and no report behind them (reads `scripts/sql/023_email_campaign_templates.sql`). Touches no existing row, and because a campaign stores its own copy of the words the table can be emptied without changing a single mailing. **Run it before deploying the code**: the composer and the templates screen select from it on render |
| `npm run db:migrate-calendar` | Idempotently create the calendar — `calendar_events` (one dated event, optionally attached to a customer and one of its contacts), `calendar_event_reminders` (the 30 / 14 / 2 / 1-day leads ticked for it) and `calendar_reminder_responses` (one person's acknowledge or snooze per event per lead) (reads `scripts/sql/024_calendar_events.sql`). Creates three tables and touches no existing row, so it is safe on a live database. **Run it before deploying the code**: `/calendar` and the reminder endpoint select from them on render |
| `npm run db:migrate-calendar-shares` | Idempotently create `calendar_event_shares` — the people an event's author has shared it with, one row per person, the author never in it (reads `scripts/sql/025_calendar_event_shares.sql`). Touches no existing row and creates no share, so running it changes nothing anybody can see — but **run it before deploying the code**: `/calendar` and the reminder endpoint select from it on render, and until it exists an event is visible to its author and to administrators alone |
| `npm run db:migrate-document-expiry-acks` | Idempotently create `document_expiry_acks` — one person's acknowledge or snooze against one document's expiry, keyed `(document_id, user_id)` and carrying the `expiry_at` it was given against, which is what re-arms the reminder when a document is renewed (reads `scripts/sql/026_document_expiry_acks.sql`). Touches no existing row and creates no answer, so nothing anybody sees changes — but **run it before deploying the code**: the alert endpoint and the dialog's answers select and write it, and until it exists every reminder is simply asked again |
| `npm run db:check-duplicates` | Print the suspected duplicate groups from the database with the same rules the screen and the form use: tier counts, then Tier A (`--all` for every tier, `--tier=B\|C\|D\|E`, `--json`). Exits 1 while any Tier A group exists, because that is what the create form blocks on — see [Duplicate customers](#duplicate-customers) |
| `npm run db:migrate-visibility` | Idempotently add customer visibility — `users.can_view_all_customers` (default 1, so nothing changes until an administrator narrows an account) and `user_access_changes` (reads `scripts/sql/009_customer_visibility.sql`). **Run it before deploying the code**: sign-in selects the new column |
| `npm run db:backfill-catalogue` | Mirror the product and service catalogue from Vtiger (`--products`, `--services`, `--dry-run`). Re-runnable: it refreshes on `vtiger_product_id` / `vtiger_service_id`. Quotes and their lines are deliberately **not** imported |
| `npm run db:backfill-vtiger` | Fill status/industry/addresses/assignment/admins from Vtiger (`--status`, `--industry`, `--addresses`, `--assignment`, `--admins`, `--dry-run`). Re-runnable, and the repair tool to run after `node migration_plan.js --reset=YES` recreates customers |
| `npm run db:sync-vtiger` | Copy **new** accounts, contacts, comments and mentions from Vtiger without touching what already exists (`--apply` to write, `--dry-run` is the default; `--overwrite-fields` to let Vtiger win on edited name/email/phone; `--archive-deleted` to soft-delete accounts Vtiger deleted; `--accounts`/`--contacts`/`--comments` to limit the sections; `--rollback-out=<file>` to save the undo SQL). Idempotent — re-run it freely |

## Deploying to the Windows server

The CRM runs on the Windows app server as **one [NSSM](https://nssm.cc/) service** — `NewCuro`, which
wraps `npm start`, hence `next start` — plus an IIS site that reverse-proxies `crm.recman.com` to it. Mail
is kept warm by `CuroMailTick`, a **Task Scheduler** sweep every five minutes; the resident IMAP `IDLE`
listener (`CuroMailListen`) is the optional alternative in step 7 and is *not* installed there. Nothing
here needs Vercel, and no part of the app depends on a request-scoped lifetime: the database pool, the
single-flight sync map and the document folder all belong to the one long-running process.

That is the whole shape of a deployment, and it is worth reading twice, because a rebuild only replaces the
middle of it:

| Piece | On RCM-APP01 |
| --- | --- |
| Source tree, `.env`, `node_modules`, `package.json` | `C:\inetpub\wwwroot\new_curo` — the site's physical path *and* the service's `AppDirectory`. The web root and the source tree are the same folder, which is why `web.config` hides `.env`, `.git` and `node_modules` from IIS |
| `.next/` | Built **here**, on the server, and served by `next start` on **port 3000** |
| Reverse proxy | IIS site *crm.recman.com ssl* (`*:443:crm.recman.com`), its `web.config` rewriting every request to `http://127.0.0.1:3000/{R:1}` after an HTTP→HTTPS redirect rule |
| Service | `NewCuro` (NSSM) → `C:\Program Files\nodejs\npm.cmd start`, `AppDirectory` the app folder, stdout/stderr to `logs\service.log` and `logs\service-error.log` |
| Scheduled job | `CuroMailTick` → `scripts\mail-listen-task.cmd`, every 5 minutes, as `SYSTEM` |
| Not installed | `CuroMailListen` (step 7), and the fifteen-minute `/api/mail/sync` task (step 8). `/api/email/reconcile` has no schedule either — run `npm run email:reconcile` by hand until one exists |

The commands below use the real path, `C:\inetpub\wwwroot\new_curo`, and port `3000`. Neither is
incidental: the site's `web.config` hard-codes `3000`, and `AppDirectory` is where `.env` and `private\`
are resolved from. If the proxy forwards somewhere else, change all three together — `web.config`,
`scripts\mail-sync-task.cmd` (`PORT=`) and the app's own port.

### 1. What has to be on the server

A build is not just `.next`. Each of these is load-bearing:

| Item | Why |
| --- | --- |
| `.next/` (built **here**, after `npm run build`) | The compiled app. Zip it *after* the build and leave out `.next\cache` and `.next\dev` — dev output is the bulk of the size and useless on a server. It is **not** a portable folder copy: the junctions in `.next\node_modules` point at the build machine, and step 2 exists to re-point them |
| `package.json`, `package-lock.json` | Next reads `package.json` at runtime; the lock is what makes `npm ci` reproducible |
| `node_modules/` | `next start` loads `react`, `mysql2`, `imapflow`, `nodemailer`… from here. Either copy the folder or run `npm ci --omit=dev` on a machine that can reach npm. If the server has no internet, copy it |
| `next.config.ts` | Read by `next start`, not only by the build. It carries `allowedOrigins` (without it every form action behind the proxy fails with *Invalid Server Actions request*) and the 26 MB body limit (without it uploads and composer attachments over 1 MB fail) |
| `.env` | Loaded from the app folder at startup. Nothing in this app uses `NEXT_PUBLIC_*`, so **an env change needs a service restart, not a rebuild** |
| `public/` | Logos and static assets — not part of `.next` |
| `private/customer-documents/` | Uploaded customer paperwork, on disk rather than in MySQL. Created on first upload, so it needs to exist (and be writable) where `DOCUMENT_STORAGE_ROOT` points — by default `<app>\private\customer-documents` |
| `scripts/`, `lib/`, `app/`, `components/`, `public/`, `proxy.ts`, `next.config.ts`, `package.json` … | Source — **not optional**, even though `next start` never reads a line of it. A rebuild on the server compiles whatever is in these folders, so a tree that was quietly left behind produces a build of the *old* code, and the deploy looks successful while it ships the bug you thought you fixed. `package.json` belongs on this line for the same reason: it carries the script aliases, and a stale copy answers `npm run email:check-footer` with *Missing script* |
| `scripts/mail-sync-task.cmd`, `mail-sync.headers` | The optional fifteen-minute sync (step 8). Not installed on RCM-APP01 — `CuroMailTick` already sweeps every five — and its `PORT=` must match the app |
| `scripts/mail-listen.mjs` | The IDLE listener (step 7). It is a script, not a build artifact: no `.next` involvement |
| `scripts/mail-listen-task.cmd` | The scheduled sweep that does the same job without a service (`CuroMailTick`, end of step 7). It is what announces new mail on RCM-APP01, so a deploy that forgets it leaves the bell and the mirror working and the desktop alerts silent |

`scripts/` matters for more than tidiness: `npm run db:migrate-*`, `npm run mail:check` and
`npm run mail:sync` run TypeScript from source through Node's type stripping, so they only work on
the server when `scripts/` and `lib/` are both there.

**Copying a build is not the same as updating a source tree, and the difference is invisible until the next
rebuild.** The two drift silently: `.next` is what serves traffic, so a new build dropped on top of an old
tree looks perfect — right up to the day somebody runs `npm run build` on the server and it compiles source
from months ago. That is not hypothetical; it is how a hard-coded `?e={{ contact.EMAIL }}` unsubscribe link
and three missing `npm run` aliases survived a deploy on RCM-APP01. After copying the tree, prove it is the
tree you built from before you call the deploy done:

```powershell
cd 'C:\inetpub\wwwroot\new_curo'

# a marker from the code you just shipped — no output means the tree is stale
Select-String -Path lib\email\render.ts -Pattern 'BREVO_UNSUBSCRIBE_TAG'

# the aliases the deployment is supposed to have
npm run                       # lists email:reconcile, email:check-footer, mail:repoint …
```

Both are cheap, and both read the copy on the server rather than the one on your laptop.

### 2. Repair the links in `.next`

`next build` does not inline everything. A few packages are externalised — `nodemailer` because
`next.config.ts` lists it, `pino` because Next's own default list contains it (`thread-stream` reaches
for `worker.js` through `__dirname`, so it cannot be bundled) — and the server chunks address them by a
build-local id:

```js
b.exports = a.x("pino-28069d5257187539", () => require("pino-28069d5257187539"))
let b = await a.y("nodemailer-9c35dd349a8aaa9f")
```

Those ids only resolve because the build wrote a **junction** at
`.next\node_modules\pino-28069d5257187539` pointing at an absolute path on the machine that ran
`next build`. A junction does not survive being copied, and an absolute target breaks when the folder
moves, so on the server the first request that loads the mail stack dies:

```
Error: Failed to load external module pino-28069d5257187539: Error: Cannot find module 'pino-28069d5257187539'
```

That is a `500` on `/api/mail/sync` (whence the schedule logs a status and nothing else), on `/mail`,
on `/settings/mailboxes`, and when an attachment is downloaded. `/login` still answers `200`, because
it never reaches that chunk — which is exactly what makes it read as a mail bug instead of a
portability one.

Run this **after copying the build, and after every rebuild**, before the service starts:

```powershell
cd 'C:\inetpub\wwwroot\new_curo'
npm run deploy:links
```

```
  new  nodemailer-9c35dd349a8aaa9f  ->  node_modules\nodemailer
  new  pino-28069d5257187539       ->  node_modules\pino

2 external(s): 2 created, 0 re-pointed, 0 already fine, 0 failed.
```

`new` on the first run is correct — the copy arrived without the links. Re-running is safe: junctions
are re-pointed in place, a real folder that already resolves is left alone, and nothing inside
`node_modules` is ever touched (`rmdir` on a junction removes the link, not the target). The ids are
read out of the build itself, so a `pino` upgrade that changes the hash needs no edit here.

Verify, then start the service:

```powershell
Test-Path '.next\node_modules\pino-*\package.json'          # True
Get-ChildItem '.next\node_modules' -Force | Select-Object Name, LinkType, Target
```

`LinkType` should read `Junction` and `Target` should sit under `C:\inetpub\wwwroot\new_curo\node_modules`.
A blank `LinkType`, or a `Target` still saying `D:\...`, is the bug this step fixes.

The durable fix, for when the copy becomes a pipeline rather than a hand-copy, is `output: 'standalone'`
in `next.config.ts`: it traces the dependencies into the build and drops the hash ids, at the price of a
`server.js` entry point and a manual `public`/`.next/static` copy. Not enabled yet.

### 3. Node.js

Install **Node.js 24 LTS**; the minimum is 22.18. Two things depend on it: `next.config.ts` is loaded
by the server at startup, and `scripts/*.mjs` import the `lib/**/*.ts` modules directly. On Node 20
that shows up as a config-load failure at `next start` and a `SyntaxError: Unexpected token 'export'`
from the mail scripts — never as a build error, so it only bites once you deploy.

### 4. `.env`

Copy `.env.example` to `.env` in the app folder and fill it in. In order of how badly a wrong value
hurts:

| Variable | Value |
| --- | --- |
| `EMAIL_SECRET_KEY` | ⚠️ **The same key the mailboxes were saved with.** Mailbox passwords, the Brevo key and the webhook token are all sealed with it (AES-256-GCM). A different key on the server means every mailbox reports *"The stored password could not be decrypted with EMAIL_SECRET_KEY"* and each one has to be retyped on `/settings/mailboxes` |
| `NEW_DB_HOST` / `_PORT` / `_USER` / `_PASSWORD` / `_NAME` | The MySQL the app uses. Outbound only — MySQL does not have to be on the app server |
| `APP_URL` | `https://crm.recman.com`. The public origin links are built from. Registering the Brevo webhook also resolves this name from the internet and refuses when it does not resolve — which is the case on the office network, so statistics are **pulled** from Brevo instead (`POST /api/email/reconcile`, `npm run email:reconcile`) |
| `JWT_SECRET` | Copy it from the old deployment, or every session is dropped at cut-over |
| `MAIL_SYNC_TOKEN` | A long random string; the schedule presents it as a bearer token. Empty means `/api/mail/sync` answers **503** and no schedule can run. `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` |
| `EMAIL_STATS_SYNC_TOKEN` | Optional. The bearer token for `POST /api/email/reconcile`, which pulls Brevo's campaign reports. Empty falls back to `MAIL_SYNC_TOKEN`, so one scheduled job can do both. Both empty means the route answers **503** |
| `MAIL_VIEW_SYNC_SECONDS` | Leave unset (60). `0` syncs on every page view, which is one IMAP session per render |
| `MAIL_VAPID_PUBLIC_KEY` / `MAIL_VAPID_PRIVATE_KEY` / `MAIL_PUSH_SUBJECT` | Desktop alerts. `npm run mail:gen-vapid` prints all three; the subject is a `mailto:` address Apple insists on. **A fresh pair per deployment** — replacing it later makes every browser re-subscribe — and the app must be served over HTTPS, or no browser will register the service worker. Unset means the bell and the toasts still work and desktop alerts stay off |
| `MAIL_PUSH_ENABLED` | Leave unset (on). `0` keeps the keys and stops sending, which is the switch to reach for when a push service is unreachable and `mail_notifications.error` is full of it |
| `MAIL_NOTIFY_WINDOW_MINUTES` | Leave unset (15). How far back a run may look for mail it has not announced; ten messages per run at most, newest first |
| `DOCUMENT_STORAGE_ROOT` | Leave unset while documents live in `<app>\private\customer-documents`. Set an absolute path to keep them on another volume or share; the service account then needs write access there |
| `TRANSPORT_API_URL` / `TRANSPORT_BRIDGE_SECRET` | `http://localhost:3000` when the transport bridge is on the same box, otherwise its real URL. The secret must match what that app expects |
| `SMTP_*`, `BREVO_*`, `MAIL_CHECK_PASSWORD` | Only the ones the features in use need; see `.env.example` |

Do **not** set `NODE_ENV`: `next start` sets it to `production`, which is what makes the session
cookie `Secure`. Opening the app over plain `http://server:3000` then looks like a sign-in that does
not stick — browse `https://crm.recman.com`.

### 5. Database

Run the migrations in `scripts/sql/` order — `001` … `026` — against the deployed database. All of
them are idempotent. `db:migrate-visibility`, `db:migrate-mail-trash`, `db:migrate-user-job-title`,
`db:migrate-user-names`, `db:migrate-mail-addresses`, `db:migrate-document-expiry-acks` and the two
calendar migrations **must** run before the new code, because sign-in selects the columns they add, a
customer or contact save writes the last one, and the reminder endpoints read from the tables they create:

```powershell
foreach ($s in 'db:migrate-auth','db:migrate-extras','db:migrate-mentions','db:migrate-catalogue',
               'db:migrate-quote-builder','db:migrate-quote-deletion','db:migrate-reports',
               'db:migrate-transport-bridge','db:migrate-visibility','db:migrate-campaigns',
               'db:migrate-campaign-stats','db:migrate-campaign-templates',
               'db:migrate-exchange','db:migrate-webhook-id',
               'db:migrate-documents','db:migrate-customer-duplicates',
               'db:migrate-document-expiry-acks','db:migrate-calendar','db:migrate-calendar-shares',
               'db:migrate-mail','db:migrate-mail-trash','db:migrate-mail-push',
               'db:migrate-mail-signature','db:migrate-mail-addresses','db:migrate-user-job-title',
               'db:migrate-user-names') {
  Write-Host "== $s"; npm run $s
}
npm run db:seed-lookups
```

`db:migrate-mail-push` is only needed for desktop alerts (`016_mail_push.sql`): without it the bell and
the in-app toasts work, and the push routes answer 500 the first time somebody presses **Enable desktop
alerts**. Its own summary says whether a VAPID key pair is configured, which is the other half of that
feature.
`db:migrate-mail-addresses` seeds `customer_email_addresses` from the addresses on record today and
from the ones `customer_activity` remembers, but the mail already in the mirror was filed before the
rule existed: run `npm run mail:backfill-links` once after it (it only touches rows with no customer,
so it is safe to repeat) and then `npm run mail:check-linking`, which proves the whole rule on this
database — three steps of address matching, an address edit closing the old row and opening the new
one, and the send path's own decisions — inside a transaction it rolls back.

`db:migrate-campaign-templates` creates `email_campaign_templates`, which New campaign, Edit campaign and
`/campaigns/templates` all select from while rendering, so those three pages fail on a missing table until
it has run. Nothing references a template from a campaign: a campaign stores its own copy of the subject,
preheader and body, so the table can be emptied, or a template edited, without changing a single mail that
has been composed or sent.

The mail mirror is not created by a migration: `exchange_mailboxes` rows carry the sealed IMAP
password and the `sync_enabled = 1` / `is_active = 1` pair the listener and the schedule both filter on. A
mailbox that exists only on the old database has to be added on `/settings/mailboxes` here.

### 6. The service (NSSM)

RCM-APP01 runs it as `NewCuro`. The shape to aim for is `node.exe` wrapping the `next` bin; the notes
after the block say where the live service differs, so that `nssm get` output does not contradict this page.

```powershell
$app  = 'C:\inetpub\wwwroot\new_curo'
$node = 'C:\Program Files\nodejs\node.exe'
$nssm = 'C:\tools\nssm\nssm.exe'      # copy nssm.exe here; it is not on PATH as a command

New-Item -ItemType Directory -Force "$app\logs" | Out-Null

# No -p: `next start` listens on 3000, which is the port web.config forwards to. A -p that
# disagrees with web.config is a 502 in front of a perfectly healthy service.
$next = '"' + $app + '\node_modules\next\dist\bin\next"'

& $nssm install NewCuro $node
& $nssm set NewCuro AppParameters       "$next start"
& $nssm set NewCuro AppDirectory        $app
& $nssm set NewCuro DisplayName         'New Curo CRM'
& $nssm set NewCuro Start               SERVICE_AUTO_START
& $nssm set NewCuro AppStdout           "$app\logs\service.log"
& $nssm set NewCuro AppStderr           "$app\logs\service-error.log"
& $nssm set NewCuro AppRotateFiles      1
& $nssm set NewCuro AppRotateOnline     1
& $nssm set NewCuro AppRotateBytes      10485760
& $nssm set NewCuro AppExit Default     Restart
& $nssm set NewCuro AppRestartDelay     5000
& $nssm set NewCuro AppStopMethodConsole 3000

& $nssm start NewCuro
& $nssm status NewCuro        # SERVICE_RUNNING
```

When the service already exists, `nssm set` is how it is changed, and `nssm get NewCuro AppParameters`
(`AppDirectory`, `AppStdout`, …) echoes what is stored — the same values `sc.exe qc NewCuro` shows through
the Service Control Manager. On RCM-APP01 those stored values are `Application =
C:\Program Files\nodejs\npm.cmd` with `AppParameters = start`: also valid, and it is what is running, but
read the first note before copying it.

Four details that are not obvious, and all four cost an evening if missed:

- **Point NSSM at `node.exe` and the `next` bin, never at `npm.cmd`.** With `npm.cmd` the tracked
  process is npm and the server is an untracked grandchild: stop leaves the port held by an orphan,
  the service then looks "running but broken", and `AppExit … Restart` never fires because npm's exit
  code is not the server's. RCM-APP01 is on `npm.cmd` today, so a restart there can leave the old
  process holding 3000 — if the port looks busy after a stop, that is why
  (`Get-CimInstance Win32_Process -Filter "Name='node.exe'"` and look for the one that is not the
  service's).
- **Quote the `next` bin inside `AppParameters`.** NSSM splits on spaces and honours `"..."`, so this
  costs nothing and survives a folder name with a space in it — the previous deployment lived in
  `…\wwwroot\new curo`, and unquoted it handed node `C:\inetpub\wwwroot\new`.
  `nssm get NewCuro AppParameters` should echo what you set, quotes included.
- **`AppDirectory` is load-bearing here.** `.env` is resolved from it, and
  `lib/document-storage.ts` writes `private/customer-documents` relative to `process.cwd()` — the
  wrong directory means "missing NEW_DB_*" or documents landing in `C:\Windows\System32`.
- **Bind stays on all interfaces** (the default), so a reverse proxy on another machine can reach it.
  Open the firewall only to the proxy's address; this port must never face the internet directly. On
  RCM-APP01 the proxy is IIS on the same box, so 3000 needs no firewall rule at all.

`LocalSystem` is enough for outbound MySQL, IMAP and SMTP. Use a domain account
(`nssm set NewCuro ObjectName "DOMAIN\svc_curo" "<password>"`) when MySQL grants are host+user
restricted or `DOCUMENT_STORAGE_ROOT` is a UNC path.

After editing `.env`, restart the service. A rebuild is only needed when code changes.

```powershell
Restart-Service NewCuro                                        # here
Get-Service -ComputerName RCM-APP01 NewCuro | Restart-Service  # from a workstation
```

`Restart-Service` has no `-ComputerName` of its own — the remote parameter lives on `Get-Service`, and
piping its object carries the machine name across.

### 7. The mail listener — the resident service, or the sweep

`NewCuro` serves the app. New mail reaches the sidebar in seconds only if something is *listening*, and
there are two ways to arrange that; RCM-APP01 chose the second, at the end of this step.

**Option A — the resident `CuroMailListen` service.** Same pattern as step 6 — node plus one script, never
`npm.cmd` — and it needs the same `.env` for the same reason: it decrypts the stored IMAP password itself,
with `EMAIL_SECRET_KEY`.

```powershell
$app    = 'C:\inetpub\wwwroot\new_curo'
$node   = 'C:\Program Files\nodejs\node.exe'
$nssm   = 'C:\tools\nssm\nssm.exe'
$listen = '"' + $app + '\scripts\mail-listen.mjs"'

& $nssm install CuroMailListen $node
& $nssm set CuroMailListen AppParameters       "$listen --interval 300"
& $nssm set CuroMailListen AppDirectory        $app
& $nssm set CuroMailListen DisplayName         'Curo Mail Listen (IMAP IDLE)'
& $nssm set CuroMailListen Start               SERVICE_AUTO_START
& $nssm set CuroMailListen AppStdout           "$app\logs\mail-listen.log"
& $nssm set CuroMailListen AppStderr           "$app\logs\mail-listen-error.log"
& $nssm set CuroMailListen AppRotateFiles      1
& $nssm set CuroMailListen AppRotateOnline     1
& $nssm set CuroMailListen AppRotateBytes      10485760
& $nssm set CuroMailListen AppExit Default     Restart
& $nssm set CuroMailListen AppRestartDelay     10000
& $nssm set CuroMailListen AppStopMethodConsole 3000

& $nssm start CuroMailListen
& $nssm status CuroMailListen       # SERVICE_RUNNING
```

Prove it by hand before trusting the service — `--once` needs no service, no token, and no console open:

```powershell
cd $app
node scripts\mail-listen.mjs --once        # one sweep per mailbox, then exit 0
Get-Content .\logs\mail-listen.log -Tail 20
```

What is worth knowing about this one:

- **`AppStopMethodConsole` is the graceful stop.** NSSM sends Ctrl+C, the script traps `SIGINT`/`SIGTERM`,
  logs each session out and exits `0`, so stopping the service does not leave Exchange holding two
  half-open sessions per mailbox for the timeout.
- **A restart is free but not silent.** The client re-auths, re-selects INBOX and does one sweep, so a
  restart costs one run per mailbox and no mail is missed. `AppRestartDelay` is 10 s rather than 5 s because
  a restart at boot usually happens before MySQL answers: the failed start then retries instead of
  crash-looping. `nssm set CuroMailListen DependOnService <the MySQL service name>` makes that explicit.
- **It reads typescript from source**, like the other scripts (Node's type stripping): `scripts\` and
  `lib\` must be on the server, and the Node major version must match the build machine's.
- **No build step belongs to it.** Unlike `NewCuro` it loads `lib\exchange\*.ts` itself, so a rebuild does
  not change it — but editing `scripts/mail-listen.mjs` or `lib/exchange/` does need
  `nssm restart CuroMailListen` (and `NewCuro` too, when the file is shared).
- **Log rotation is per service**, so `logs\mail-listen.log` stays small even though the app's log is
  rotated separately. Nothing here writes to stdout except those one-line events.

**Option B — the sweep, which is what RCM-APP01 runs.** If a long-lived service is not wanted,
`scripts\mail-listen-task.cmd` is the same job as a scheduled
sweep: one `mail-listen.mjs --once` (every folder that holds mail, then exit) followed by
`mail-notify.mjs --flush-only`, both appended to `logs\mail-listen.log`. Mail is announced within one
interval rather than within seconds, and nothing can wedge — no socket held open overnight, no service to
install, no `IDLE` session to reconnect after Exchange restarts. It rotates its own log at one megabyte and
passes the sweep's exit code through, so *Last Run Result* goes red when a mailbox could not be read.

```powershell
schtasks /Create /F /TN 'CuroMailTick' /SC MINUTE /MO 5 /RU SYSTEM /RL HIGHEST `
  /TR 'C:\inetpub\wwwroot\new_curo\scripts\mail-listen-task.cmd'

schtasks /Run /TN 'CuroMailTick'                     # prove it once, by hand
Get-Content "$app\logs\mail-listen.log" -Tail 20     # "swept fetched N, inserted N", then "flushed: ..."
```

This is the arrangement on **RCM-APP01**, under the task name `CuroMailTick`. Do not install it *and*
`CuroMailListen`: one sweep at a time per mailbox is the point, and two triggers would race each other for
the same folders.

### 8. The mail sync task (the safety net)

The listener in step 7 is what makes mail arrive in seconds. This task is what keeps the mirror converging
when the listener is not running — a stopped service, a password that was just changed in Outlook, a fresh
deployment nobody has watched yet — and it is a second, independent way to fill a brand-new mirror
(`npm run mail:sync -- --all-folders` on the server is the third). It is worth keeping, and it is worth
keeping slow.

`scripts/mail-sync-task.cmd` is the task. It posts to the token-guarded route, appends the JSON
answer to `logs\mail-sync.log`, and passes curl's exit code through, so Task Scheduler's *Last Run
Result* goes red when the token is wrong instead of the mirror going quietly stale. The token itself
lives in `mail-sync.headers` beside the app — one line, copied from `mail-sync.headers.example`,
saved as **UTF-8 without a BOM** (a BOM turns the header name into a token nobody can type):

```powershell
$app = 'C:\inetpub\wwwroot\new_curo'
'Authorization: Bearer <the MAIL_SYNC_TOKEN value>' |
  Set-Content -LiteralPath "$app\mail-sync.headers" -Encoding Ascii -NoNewline

# nothing but SYSTEM and Administrators may read it
icacls "$app\mail-sync.headers" /inheritance:r /grant:r 'SYSTEM:(R)' 'Administrators:(R)'
```

Then the task. Create it, then fix the three settings `schtasks` cannot express:

```powershell
# every fifteen minutes, not five: step 7 covers the seconds, this covers its failures
schtasks /Create /F /TN 'Curo Mail Sync' /SC MINUTE /MO 15 /RU SYSTEM /RL HIGHEST `
  /TR '"C:\inetpub\wwwroot\new_curo\scripts\mail-sync-task.cmd"'

schtasks /Run /TN 'Curo Mail Sync'      # prove it once, by hand
Get-Content "$app\logs\mail-sync.log" -Tail 20
```

In *Task Scheduler → Curo Mail Sync*:

- **Run whether user is logged on or not**, so the task survives a sign-out.
- **If the task is already running → Do not start a new instance.** Never two syncs at once.
- **Stop the task if it runs longer than 30 minutes**; tighten to 10 once the first run has filled the
  mirror.

Do not add a retry-on-failure trigger. The route answers `200` on purpose when a mailbox fails (the
failure is recorded on that mailbox's row and the walk continues), so a non-2xx means "wrong token or
app down" — neither of which a retry fixes.

Two notes on the alternatives:

- **The CLI instead of the route** (`node scripts\mail-sync.mjs --all-folders`) works while the web app
  is down, needs no token, and syncs every mailbox whether or not `sync_enabled` is set. It is a
  second process with its own view of the single-flight map, so it can interleave with a page-view
  sync.
- **Both at once is safe, and that is deliberate.** Two processes can advance the same watermark without
  losing a message — see *Two writers, one watermark* above: the worst case is re-reading an envelope the
  unique key already holds, never a gap. Fifteen minutes instead of five is what keeps that rare, since
  the listener's own sweep already copies every folder every five; a quarter of an hour is also short
  enough that a stopped listener is noticed on screen before anybody complains about it.

### 9. Network, and the first five minutes

Outbound from the app server: `mail.recman.com:143` (IMAP STARTTLS), `mail.recman.com:587` (SMTP),
MySQL, and the transport bridge. Prove the mail path on the server itself before blaming the app —
`mail:check` runs the same signing-in code the app does:

```powershell
Test-NetConnection mail.recman.com -Port 143
npm run mail:check -- --host mail.recman.com --user 'rcm\<login>' --starttls
```

Then, in this order:

1. `Get-Service NewCuro` → `Running`; `curl.exe -I http://127.0.0.1:3000/login` → `200`, and through the
   proxy `curl.exe -sk -I https://crm.recman.com/login` → `200`. A healthy service and a broken proxy is a
   `502` here, and it means `web.config` and the app disagree about the port.
2. `curl.exe -s -o NUL -w "%{http_code}" -X POST http://127.0.0.1:3000/api/mail/sync` → `401` (or
   `503` while `MAIL_SYNC_TOKEN` is empty), **never `500`**. That route imports `imapflow`, so it is the
   one probe that touches the externals without a session; a `500` with
   `Failed to load external module pino-…` in `logs\service-error.log` means step 2 was skipped.
3. The mail tick: `schtasks /Run /TN 'CuroMailTick'`, then `Get-Content logs\mail-listen.log -Tail 20` — a
   `swept fetched N, inserted N` line, then `---- … exit 0 ----`. (If you installed Option A instead:
   `nssm status CuroMailListen` → `SERVICE_RUNNING`, and `🔌 <mailbox>: watching INBOX (N message(s))`
   followed by one sweep. A `❌` line names the cause in the same words the settings screen uses.)
4. Sign in at `https://crm.recman.com` — proves the proxy and `allowedOrigins`.
5. `/settings/mailboxes` lists the mailbox and its password reads back (the `EMAIL_SECRET_KEY` test).
6. `/mail` renders the rail and says *Synced just now* (sync-on-view ran on the server).
7. Open Archive, press **Sync now** (the Server Action path).
8. Send a message to the mailbox from somewhere else and keep `/mail` open. With Option A the row appears
   within seconds; with `CuroMailTick` it appears at the next tick, which is the trade step 7 records.
   Either way `logs\mail-listen.log` shows `📬 INBOX n → n+1` then `✅ … inserted 1`, and deleting the
   message in Outlook shows `🗑️  … lost a message … reconciling` as it leaves the list. Mail that only
   appears after a reload, with Option A installed, means IDLE is not reaching the server — a proxy that
   cuts long-lived connections looks exactly like that.
9. If the optional fifteen-minute task of step 8 is installed, run `scripts\mail-sync-task.cmd` by hand:
   `logs\mail-sync.log` shows `folders`, `fetched` and `inserted`; a second run shows `fetched: 0`.
10. Open a message, download an attachment, delete a message and restore it.
11. Send a test mail and confirm it appears in Sent.
12. **The unsubscribe link**, which is the one thing a recipient sees and the one thing you cannot fix after
    the fact. Send a campaign to a single address, then read the HTML Brevo actually stored:

    ```powershell
    npm run email:check-footer -- --id <campaign id>
    ```

    It wants a `✅` and an href on a `*.sendibm*.com` / `brevo.com` host. A `❌` naming a literal
    `{{ contact.EMAIL }}` means the build that sent it predates the merge-tag change — the tag is
    substituted by Brevo at send time and can never be repaired in a campaign already sent. Then click the
    link from a phone on mobile data (not the office wifi), which is the only honest test of "the internet
    can reach this", and afterwards `npm run email:reconcile` should show that recipient as unsubscribed.
13. Reboot the server: `NewCuro` returns by itself (and `CuroMailListen`, if installed), and the next
    `CuroMailTick` run still succeeds.

A `Cannot find module '<package>-<hex>'` anywhere in that list — `pino-…` on `/mail`, `nodemailer-…`
when sending — is the copied build having lost its junctions: run step 2 on the server again, then
restart the service (step 6).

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
