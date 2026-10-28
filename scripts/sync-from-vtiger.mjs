/**
 * Mirrors records that were created or edited in the legacy Vtiger database into
 * `curo_next_db`, without ever destroying anything that lives here.
 *
 *   npm run db:sync-vtiger                          # dry run - prints the plan, writes nothing
 *   npm run db:sync-vtiger -- --apply               # insert accounts/contacts/comments that are new
 *   npm run db:sync-vtiger -- --apply --overwrite-fields
 *                                                   # ...and let Vtiger win on edited values
 *   npm run db:sync-vtiger -- --apply --overwrite-fields --archive-deleted
 *                                                   # ...and archive accounts deleted in Vtiger
 *   npm run db:sync-vtiger -- --contacts --comments  # limit to some sections
 *   npm run db:sync-vtiger -- --apply --rollback-out=undo.sql
 *                                                   # ...and write the SQL that undoes this run
 *
 * Safe to re-run at any time:
 *   - accounts/contacts are matched on `vtiger_account_id` / `vtiger_contact_id` and
 *     only INSERTed when missing - an existing row keeps its `id`, so quotes,
 *     addresses, activity, comments and transport links never move;
 *   - comments/mentions are matched on `vtiger_comment_id` / `vtiger_mention_id`,
 *     which are UNIQUE, so a re-run is idempotent;
 *   - `--overwrite-fields` is opt-in and never blanks a value: when Vtiger's field is
 *     empty the value stored here is kept. It touches only name/email/phone on
 *     customers, name/email/phone on contacts and the text of edited comments;
 *   - nothing is truncated, no UUID is rewritten, and ownership, status, industry,
 *     addresses and transport links are left to `npm run db:backfill-vtiger`.
 *
 * Run `npm run db:backfill-vtiger` afterwards so newly inserted accounts get their
 * status, industry, addresses and owner.
 */
import { writeFileSync } from 'node:fs';

import mysql from 'mysql2/promise';
import { v4 as uuidv4 } from 'uuid';

import { loadEnv, newDbConfig, vtigerDbConfig } from './lib/load-env.mjs';

const flags = new Set(process.argv.slice(2));
const dryRun = !flags.has('--apply');
const overwriteFields = flags.has('--overwrite-fields');
const archiveDeleted = flags.has('--archive-deleted');
const rollbackPath =
  process.argv.find((arg) => arg.startsWith('--rollback-out='))?.slice('--rollback-out='.length) || null;
const explicit = flags.has('--accounts') || flags.has('--contacts') || flags.has('--comments');
const wants = {
  accounts: !explicit || flags.has('--accounts'),
  contacts: !explicit || flags.has('--contacts'),
  comments: !explicit || flags.has('--comments'),
};
/** Everything this run writes, so `--rollback-out=` can hand back a file that undoes it. */
const undo = { communications: [], contacts: [], customers: [], restore: [], archive: [] };

const chunk = (items, size) => {
  const out = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
};

/** Single-line value: newlines become spaces, so multi-line phone numbers survive intact. */
const flat = (value) => {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  return text === '' ? null : text;
};

/** Case/whitespace-insensitive key, used to decide whether a value really changed. */
const key = (value) => String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** Whitespace-insensitive but case-sensitive, used for comment bodies. */
const squash = (value) => String(value ?? '').replace(/\r\n|\r|\n/g, ', ').replace(/\s+/g, ' ').trim();

const truncate = (value, max) => (value && value.length > max ? value.slice(0, max) : value);

loadEnv();

let app;
let vtiger;
try {
  app = await mysql.createConnection(newDbConfig());
  vtiger = await mysql.createConnection(vtigerDbConfig());
} catch (err) {
  console.error('❌ Could not connect to the databases:', err.message);
  process.exit(1);
}

/** Applies one column change to one customer/contact row. */
async function writeColumn(table, id, column, value) {
  if (dryRun) return 0;
  const [result] = await app.query(`UPDATE \`${table}\` SET \`${column}\` = ? WHERE id = ?`, [value, id]);
  return Number(result.changedRows ?? 0);
}

/** Records the statement that restores one overwritten column. */
function undoColumn(table, id, column, value) {
  const quoted = value === null || value === undefined ? 'NULL' : app.escape(String(value));
  undo.restore.push(`UPDATE \`${table}\` SET \`${column}\` = ${quoted} WHERE id = ${app.escape(id)};`);
}

/** Writes the statements that undo this run, children before parents. */
function writeRollback(path) {
  const quote = (value) => (value === null || value === undefined ? 'NULL' : app.escape(String(value)));
  const inList = (ids) => ids.map((id) => quote(id)).join(', ');
  const lines = [
    `-- Undo for the Vtiger sync applied at ${new Date().toISOString()}`,
    '-- Run against `curo_next_db`. Nothing here touches rows that were not written by that run.',
    '',
  ];

  if (undo.communications.length > 0) {
    lines.push(`DELETE FROM communications WHERE id IN (${inList(undo.communications)});`);
    lines.push('');
  }
  if (undo.contacts.length > 0) {
    lines.push(`DELETE FROM contacts WHERE id IN (${inList(undo.contacts.map((row) => row[0]))});`);
    lines.push(`-- ${undo.contacts.map((row) => row[1]).join(' | ')}`);
    lines.push('');
  }
  if (undo.customers.length > 0) {
    lines.push(`DELETE FROM customers WHERE id IN (${inList(undo.customers.map((row) => row[0]))});`);
    lines.push(`-- ${undo.customers.map((row) => row[1]).join(' | ')}`);
    lines.push('');
  }
  if (undo.restore.length > 0) lines.push(...undo.restore, '');
  if (undo.archive.length > 0) lines.push(...undo.archive, '');

  writeFileSync(path, `${lines.join('\n')}\n`, 'utf8');
  console.log(`  rollback written to ${path}`);
}

try {
  console.log(
    dryRun
      ? '🔎 DRY RUN - nothing will be written. Pass --apply to write.'
      : `✍️  APPLYING${overwriteFields ? ' (Vtiger wins on edited values)' : ' (insert missing records only)'}`
  );

  // ------------------------------------------------------------------ caches
  const [customerRows] = await app.query(
    'SELECT id, vtiger_account_id, account_no, name, email, phone FROM customers WHERE vtiger_account_id IS NOT NULL'
  );
  /** String(vtiger_account_id) -> { id, name, email, phone, account_no } */
  const customerByVtigerId = new Map(customerRows.map((row) => [String(row.vtiger_account_id), row]));

  const [allCustomers] = await app.query('SELECT id, account_no, name FROM customers');
  /** key(account_no) -> customer id, including accounts created in this app. */
  const accountNoOwner = new Map(
    allCustomers.filter((row) => row.account_no !== null).map((row) => [key(row.account_no), row.id])
  );
  /** key(name) -> the customer already using that name, used to flag look-alike accounts. */
  const nameOwner = new Map(allCustomers.map((row) => [key(row.name), row]));

  const [contactRows] = await app.query(
    `SELECT id, vtiger_contact_id, customer_id, first_name, last_name, email, phone
       FROM contacts
      WHERE vtiger_contact_id IS NOT NULL`
  );
  /** String(vtiger_contact_id) -> the contact row stored here. */
  const contactByVtigerId = new Map(contactRows.map((row) => [String(row.vtiger_contact_id), row]));

  const [[maxAccountNo]] = await app.query('SELECT MAX(CAST(account_no AS UNSIGNED)) AS max FROM customers');
  /** Mirrors `nextAccountNumber()` in lib/data/customers.ts ('015071' -> '015072'). */
  let nextAccountNumber = Number(maxAccountNo?.max ?? 0);

  const [userRows] = await app.query('SELECT id, vtiger_user_id FROM users WHERE vtiger_user_id IS NOT NULL');
  const userIdByVtigerId = new Map(userRows.map((row) => [String(row.vtiger_user_id), row.id]));

  console.log(`👥 ${customerByVtigerId.size} customers carry a Vtiger account id`);
  console.log(`📇 ${contactByVtigerId.size} contacts carry a Vtiger contact id`);
  console.log(
    `👤 ${userIdByVtigerId.size} users carry a Vtiger user id (comment authors that cannot be mapped are stored as null)`
  );

  // -------------------------------------------------------------- accounts
  if (wants.accounts) {
    const [sourceRows] = await vtiger.query(
      `SELECT a.accountid, a.account_no, a.accountname, a.email1, a.phone
         FROM vtiger_account a
         JOIN vtiger_crmentity e ON e.crmid = a.accountid
        WHERE e.deleted = 0`
    );

    const insertRows = [];
    const renumbered = [];
    const lookAlikes = [];
    const changes = [];
    let blankKept = 0;
    let alreadyHere = 0;

    // Numbers the new accounts already carry in Vtiger are reserved first, so a
    // substitution below cannot take a number another new account is keeping.
    const reserved = new Set(
      sourceRows
        .filter((row) => !customerByVtigerId.has(String(row.accountid)))
        .map((row) => flat(row.account_no))
        .filter((value) => value && !accountNoOwner.has(key(value)))
        .map((value) => key(value))
    );

    for (const row of sourceRows) {
      const vtigerId = String(row.accountid);
      const existing = customerByVtigerId.get(vtigerId);

      if (!existing) {
        const name = truncate(flat(row.accountname) ?? 'Unnamed Account', 255);
        const email = truncate(flat(row.email1), 255);
        const phone = truncate(flat(row.phone), 50);
        let accountNo = flat(row.account_no);

        if (accountNo && accountNoOwner.has(key(accountNo))) {
          // `account_no` is UNIQUE. Losing the customer is worse than losing the number, so
          // take the next free one from this app's own sequence and report the substitution.
          const taken = accountNo;
          do {
            nextAccountNumber += 1;
            accountNo = String(nextAccountNumber).padStart(6, '0');
          } while (accountNoOwner.has(key(accountNo)) || reserved.has(key(accountNo)));
          reserved.add(key(accountNo));
          renumbered.push({ accountid: row.accountid, name, from: taken, to: accountNo });
        }

        const id = uuidv4();
        insertRows.push([id, accountNo, name, email, phone, row.accountid]);
        if (accountNo) accountNoOwner.set(key(accountNo), id);
        const twin = nameOwner.get(key(name));
        if (twin) lookAlikes.push({ name, twin });
        // Register the planned row so contacts and comments can resolve it in this run.
        customerByVtigerId.set(vtigerId, { id, name, email, phone, account_no: accountNo });
        continue;
      }

      alreadyHere += 1;
      for (const [column, value] of [
        ['name', truncate(flat(row.accountname), 255)],
        ['email', truncate(flat(row.email1), 255)],
        ['phone', truncate(flat(row.phone), 50)],
      ]) {
        if (key(existing[column]) === key(value)) continue;
        if (!value) {
          blankKept += 1;
          continue;
        }
        changes.push({ id: existing.id, label: existing.name, column, from: existing[column], to: value });
      }
    }

    console.log('\n=== Accounts (vtiger_account) ===');
    console.log(`  ${sourceRows.length} live in Vtiger, ${alreadyHere} already here`);
    console.log(`  ${insertRows.length} new account(s) to INSERT${dryRun ? ' (planned)' : ''}`);

    let inserted = 0;
    for (const batch of chunk(insertRows, 500)) {
      if (dryRun) continue;
      const [result] = await app.query(
        `INSERT IGNORE INTO customers (id, account_no, name, email, phone, vtiger_account_id)
         VALUES ?`,
        [batch]
      );
      inserted += Number(result.affectedRows ?? 0);
    }
    if (!dryRun) {
      console.log(`  inserted: ${inserted}`);
      for (const row of insertRows) undo.customers.push([row[0], row[2]]);
    }

    for (const row of renumbered) {
      console.log(
        `  ⚠️  #${row.accountid} "${row.name}" - account_no ${row.from} is already in use here, inserted as ${row.to}`
      );
    }
    for (const dup of lookAlikes) {
      console.log(
        `  ⚠️  "${dup.name}" - "${dup.twin.name}" (#${dup.twin.account_no ?? 'no number'}) already exists here;` +
          ' Vtiger keeps them apart, so this adds a second record - merge them by hand if they are the same customer'
      );
    }

    console.log('\n=== Account fields (name / email / phone) ===');
    console.log(
      `  ${changes.length} differing value(s)${overwriteFields ? '' : ' - report only, pass --overwrite-fields to apply'}`
    );
    if (blankKept > 0) console.log(`  ${blankKept} blank in Vtiger - the value stored here is kept`);

    const byColumn = new Map();
    for (const change of changes) byColumn.set(change.column, (byColumn.get(change.column) ?? 0) + 1);
    for (const [column, count] of [...byColumn.entries()].sort((a, b) => b[1] - a[1])) {
      console.log(`  ${String(count).padStart(4)} x ${column}`);
    }
    for (const change of changes.slice(0, 10)) {
      console.log(`    · ${change.label}: ${change.column} "${change.from ?? '(empty)'}" → "${change.to}"`);
    }
    if (changes.length > 10) console.log(`    · … ${changes.length - 10} more`);

    if (overwriteFields) {
      let written = 0;
      for (const change of changes) {
        written += await writeColumn('customers', change.id, change.column, change.to);
        if (!dryRun) undoColumn('customers', change.id, change.column, change.from);
      }
      if (!dryRun) console.log(`  fields written: ${written}`);
    }
  }

  // -------------------------------------------------------------- contacts
  if (wants.contacts) {
    const [sourceRows] = await vtiger.query(
      `SELECT con.contactid, con.accountid, con.firstname, con.lastname, con.email, con.phone
         FROM vtiger_contactdetails con
         JOIN vtiger_crmentity e ON e.crmid = con.contactid
        WHERE e.deleted = 0 AND con.accountid IS NOT NULL AND con.accountid <> 0`
    );
    const [[unlinked]] = await vtiger.query(
      `SELECT COUNT(*) AS count
         FROM vtiger_contactdetails con
         JOIN vtiger_crmentity e ON e.crmid = con.contactid
        WHERE e.deleted = 0 AND (con.accountid IS NULL OR con.accountid = 0)`
    );

    const insertRows = [];
    const changes = [];
    let alreadyHere = 0;
    let noParent = 0;
    let blankKept = 0;

    for (const row of sourceRows) {
      const vtigerId = String(row.contactid);
      const existing = contactByVtigerId.get(vtigerId);

      if (!existing) {
        // Every row here is linked to an account, but that account may not be in this app
        // (e.g. when `--contacts` runs without `--accounts`).
        const parent = customerByVtigerId.get(String(row.accountid));
        if (!parent) {
          noParent += 1;
          continue;
        }
        const id = uuidv4();
        const firstName = truncate(flat(row.firstname), 100);
        const lastName = truncate(flat(row.lastname) ?? '', 100);
        const email = truncate(flat(row.email), 255);
        const phone = truncate(flat(row.phone), 50);
        insertRows.push([id, parent.id, firstName, lastName, email, phone, row.contactid]);
        // Register the planned row so its comments can resolve in this run.
        contactByVtigerId.set(vtigerId, {
          id,
          customer_id: parent.id,
          first_name: firstName,
          last_name: lastName,
          email,
          phone,
        });
        continue;
      }

      alreadyHere += 1;
      for (const [column, value] of [
        ['first_name', truncate(flat(row.firstname), 100)],
        ['last_name', truncate(flat(row.lastname), 100)],
        ['email', truncate(flat(row.email), 255)],
        ['phone', truncate(flat(row.phone), 50)],
      ]) {
        if (key(existing[column]) === key(value)) continue;
        if (!value) {
          blankKept += 1;
          continue;
        }
        changes.push({
          id: existing.id,
          label: `${existing.first_name ?? ''} ${existing.last_name}`.trim(),
          column,
          from: existing[column],
          to: value,
        });
      }
    }

    console.log('\n=== Contacts (vtiger_contactdetails) ===');
    console.log(`  ${sourceRows.length} live in Vtiger, ${alreadyHere} already here`);
    console.log(`  ${unlinked.count} contact(s) have no account at all - they cannot be shown here`);
    console.log(`  ${insertRows.length} new contact(s) to INSERT${dryRun ? ' (planned)' : ''}`);

    let inserted = 0;
    for (const batch of chunk(insertRows, 500)) {
      if (dryRun) continue;
      const [result] = await app.query(
        `INSERT IGNORE INTO contacts (id, customer_id, first_name, last_name, email, phone, vtiger_contact_id)
         VALUES ?`,
        [batch]
      );
      inserted += Number(result.affectedRows ?? 0);
    }
    if (!dryRun) {
      console.log(`  inserted: ${inserted}`);
      for (const row of insertRows) undo.contacts.push([row[0], `${row[2] ?? ''} ${row[3]}`.trim()]);
    }
    if (noParent > 0) {
      console.log(`  ${noParent} contact(s) skipped - their account is not in this app`);
    }

    console.log('\n=== Contact fields (first / last name, email, phone) ===');
    console.log(
      `  ${changes.length} differing value(s)${overwriteFields ? '' : ' - report only, pass --overwrite-fields to apply'}`
    );
    if (blankKept > 0) console.log(`  ${blankKept} blank in Vtiger - the value stored here is kept`);

    const byColumn = new Map();
    for (const change of changes) byColumn.set(change.column, (byColumn.get(change.column) ?? 0) + 1);
    for (const [column, count] of [...byColumn.entries()].sort((a, b) => b[1] - a[1])) {
      console.log(`  ${String(count).padStart(4)} x ${column}`);
    }
    for (const change of changes.slice(0, 10)) {
      console.log(`    · ${change.label}: ${change.column} "${change.from ?? '(empty)'}" → "${change.to}"`);
    }
    if (changes.length > 10) console.log(`    · … ${changes.length - 10} more`);

    if (overwriteFields) {
      let written = 0;
      for (const change of changes) {
        written += await writeColumn('contacts', change.id, change.column, change.to);
        if (!dryRun) undoColumn('contacts', change.id, change.column, change.from);
      }
      if (!dryRun) console.log(`  fields written: ${written}`);
    }
  }

  // ------------------------------------------------- comments and mentions
  if (wants.comments) {
    const [stored] = await app.query(
      `SELECT id, content, vtiger_comment_id, vtiger_mention_id
         FROM communications
        WHERE vtiger_comment_id IS NOT NULL OR vtiger_mention_id IS NOT NULL`
    );
    const storedByCommentId = new Map(
      stored.filter((row) => row.vtiger_comment_id !== null).map((row) => [String(row.vtiger_comment_id), row])
    );
    const storedByMentionId = new Map(
      stored.filter((row) => row.vtiger_mention_id !== null).map((row) => [String(row.vtiger_mention_id), row])
    );

    // Same four sources the original importer used, with the contact-mention join
    // corrected so it filters on the contact's own entity rather than the comment's.
    const [sourceRows] = await vtiger.query(`
      SELECT acc.accountid AS parent_record_id, 'ACCOUNT' AS parent_module,
             'COMMENT' AS communication_type, mc.modcommentsid AS original_source_id,
             mc.commentcontent AS comment_text, ent.createdtime AS created_at, ent.smownerid AS author_id
        FROM vtiger_account acc
        JOIN vtiger_crmentity acc_entity ON acc_entity.crmid = acc.accountid AND acc_entity.deleted = 0
        JOIN vtiger_modcomments mc ON mc.related_to = acc.accountid
        JOIN vtiger_crmentity ent ON ent.crmid = mc.modcommentsid AND ent.deleted = 0

       UNION ALL

      SELECT con.contactid, 'CONTACT', 'COMMENT', mc.modcommentsid, mc.commentcontent, ent.createdtime, ent.smownerid
        FROM vtiger_contactdetails con
        JOIN vtiger_crmentity con_entity ON con_entity.crmid = con.contactid AND con_entity.deleted = 0
        JOIN vtiger_modcomments mc ON mc.related_to = con.contactid
        JOIN vtiger_crmentity ent ON ent.crmid = mc.modcommentsid AND ent.deleted = 0

       UNION ALL

      SELECT acc.accountid, 'ACCOUNT', 'MENTION', m.id, m.context, m.commenttime, m.commentedby
        FROM asmb_mention_detail m
        JOIN vtiger_modcomments mc ON mc.modcommentsid = m.commentid
        JOIN vtiger_account acc ON mc.related_to = acc.accountid
        JOIN vtiger_crmentity acc_entity ON acc_entity.crmid = acc.accountid AND acc_entity.deleted = 0
       WHERE m.deleted = 0

       UNION ALL

      SELECT con.contactid, 'CONTACT', 'MENTION', m.id, m.context, m.commenttime, m.commentedby
        FROM asmb_mention_detail m
        JOIN vtiger_modcomments mc ON mc.modcommentsid = m.commentid
        JOIN vtiger_contactdetails con ON mc.related_to = con.contactid
        JOIN vtiger_crmentity con_entity ON con_entity.crmid = con.contactid AND con_entity.deleted = 0
       WHERE m.deleted = 0

       ORDER BY created_at DESC
    `);

    const insertRows = [];
    const edits = [];
    const byType = new Map();
    let alreadyHere = 0;
    let noParent = 0;
    let noSourceId = 0;

    for (const record of sourceRows) {
      const type = record.communication_type;
      const parentId = String(record.parent_record_id);
      let customerId = null;
      let text = record.comment_text || '[No Content]';

      if (record.parent_module === 'ACCOUNT') {
        customerId = customerByVtigerId.get(parentId)?.id ?? null;
      } else {
        const contact = contactByVtigerId.get(parentId);
        customerId = contact?.customer_id ?? null;
        const name = contact ? `${contact.first_name ?? ''} ${contact.last_name ?? ''}`.trim() : '';
        text = `[Contact: ${name || 'Unknown Contact'}] ${text}`;
      }

      if (!customerId) {
        noParent += 1;
        continue;
      }

      const sourceId = Number(record.original_source_id);
      if (!Number.isInteger(sourceId) || sourceId <= 0) {
        // A handful of legacy rows carry modcommentsid = 0, so they could never be matched
        // again and every run would add another copy. Leave them out and say how many.
        noSourceId += 1;
        continue;
      }
      const commentId = type === 'COMMENT' ? sourceId : null;
      const mentionId = type === 'MENTION' ? sourceId : null;
      const existing = commentId ? storedByCommentId.get(String(commentId)) : storedByMentionId.get(String(mentionId));

      if (existing) {
        alreadyHere += 1;
        if (squash(existing.content) !== squash(text)) edits.push({ id: existing.id, from: existing.content, to: text });
        continue;
      }

      const authorId = userIdByVtigerId.get(record.author_id ? String(record.author_id) : '') ?? null;
      insertRows.push([
        uuidv4(),
        customerId,
        authorId,
        text,
        type,
        record.created_at ? new Date(record.created_at) : new Date(),
        commentId,
        mentionId,
      ]);
      byType.set(type, (byType.get(type) ?? 0) + 1);
    }

    console.log('\n=== Comments and mentions (vtiger_modcomments / asmb_mention_detail) ===');
    console.log(`  ${sourceRows.length} live in Vtiger, ${alreadyHere} already here`);
    console.log(`  ${insertRows.length} new row(s) to INSERT${dryRun ? ' (planned)' : ''}`);
    for (const [type, count] of [...byType.entries()].sort((a, b) => b[1] - a[1])) {
      console.log(`  ${String(count).padStart(5)} x ${type}`);
    }
    if (noParent > 0) {
      console.log(`  ${noParent} skipped - the contact has no account, so it cannot be shown here`);
    }
    if (noSourceId > 0) {
      console.log(`  ${noSourceId} skipped - Vtiger has no usable id for them (modcommentsid = 0)`);
    }

    let inserted = 0;
    for (const batch of chunk(insertRows, 500)) {
      if (dryRun) continue;
      const [result] = await app.query(
        `INSERT IGNORE INTO communications
           (id, customer_id, author_id, content, communication_type, created_at, vtiger_comment_id, vtiger_mention_id)
         VALUES ?`,
        [batch]
      );
      inserted += Number(result.affectedRows ?? 0);
    }
    if (!dryRun) {
      console.log(`  inserted: ${inserted}`);
      for (const row of insertRows) undo.communications.push(row[0]);
    }

    console.log('\n=== Edited comment text ===');
    console.log(
      `  ${edits.length} comment(s) differ from Vtiger${overwriteFields ? '' : ' - report only, pass --overwrite-fields to apply'}`
    );
    for (const edit of edits.slice(0, 5)) {
      console.log(`    · "${truncate(squash(edit.from), 60)}" → "${truncate(squash(edit.to), 60)}"`);
    }
    if (edits.length > 5) console.log(`    · … ${edits.length - 5} more`);

    if (overwriteFields) {
      let written = 0;
      for (const edit of edits) {
        if (dryRun) continue;
        undoColumn('communications', edit.id, 'content', edit.from);
        const [result] = await app.query('UPDATE communications SET content = ? WHERE id = ?', [edit.to, edit.id]);
        written += Number(result.changedRows ?? 0);
      }
      if (!dryRun) console.log(`  comments written: ${written}`);
    }
  }

  // ------------------------------------------- accounts deleted in Vtiger
  const [deletedVtiger] = await vtiger.query(
    "SELECT crmid FROM vtiger_crmentity WHERE deleted = 1 AND setype = 'Accounts'"
  );
  const stillLiveHere = deletedVtiger
    .map((row) => ({ vtigerId: String(row.crmid), customer: customerByVtigerId.get(String(row.crmid)) }))
    .filter((row) => row.customer);

  console.log('\n=== Accounts deleted in Vtiger but still live here ===');
  console.log(`  ${deletedVtiger.length} deleted in Vtiger, ${stillLiveHere.length} of them still live here`);
  if (stillLiveHere.length > 0 && !archiveDeleted) {
    console.log('  report only - pass --archive-deleted to archive them (nothing is ever hard-deleted)');
  }

  if (archiveDeleted && stillLiveHere.length > 0) {
    const ids = stillLiveHere.map((row) => row.customer.id);
    const [counts] = await app.query(
      `SELECT cu.id, cu.name, cu.account_no, cu.vtiger_account_id,
              (SELECT COUNT(*) FROM contacts c WHERE c.customer_id = cu.id)           AS contacts,
              (SELECT COUNT(*) FROM communications co WHERE co.customer_id = cu.id)   AS communications,
              (SELECT COUNT(*) FROM customer_addresses a WHERE a.customer_id = cu.id) AS addresses,
              (SELECT COUNT(*) FROM quotes q WHERE q.customer_id = cu.id)             AS quotes,
              (SELECT COUNT(*) FROM documents d WHERE d.customer_id = cu.id)          AS documents
         FROM customers cu
        WHERE cu.id IN (?)`,
      [ids]
    );

    for (const row of counts) {
      console.log(`  archiving "${row.name}" (#${row.vtiger_account_id})`);
      if (dryRun) continue;
      await app.query('UPDATE customers SET deleted_at = NOW(), deleted_by = NULL WHERE id = ?', [row.id]);
      undo.archive.push(
        `UPDATE customers SET deleted_at = NULL, deleted_by = NULL WHERE id = ${app.escape(row.id)};` +
          ' DELETE FROM customer_deletion_log' +
          ` WHERE customer_id = ${app.escape(row.id)} AND action = 'ARCHIVED' AND actor_name = 'Vtiger sync';`
      );
      await app.query(
        `INSERT INTO customer_deletion_log
           (id, customer_id, action, name, account_no, vtiger_account_id,
            contacts, communications, addresses, quotes, documents, actor_id, actor_name)
         VALUES (?, ?, 'ARCHIVED', ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'Vtiger sync')`,
        [
          uuidv4(),
          row.id,
          row.name,
          row.account_no,
          row.vtiger_account_id,
          row.contacts,
          row.communications,
          row.addresses,
          row.quotes,
          row.documents,
        ]
      );
    }
  }

  if (rollbackPath && !dryRun) writeRollback(rollbackPath);

  console.log(
    dryRun
      ? '\n✅ Dry run complete - nothing was written.'
      : '\n🎉 Sync complete. Run `npm run db:backfill-vtiger` so the new accounts get status, industry, addresses and owner.'
  );
} catch (err) {
  console.error('❌ Sync failed:', err.message);
  process.exitCode = 1;
} finally {
  if (app) await app.end();
  if (vtiger) await vtiger.end();
}

