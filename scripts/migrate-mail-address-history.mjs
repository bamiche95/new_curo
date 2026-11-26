/**
 * Applies scripts/sql/021_mail_address_history.sql to `curo_next_db`, idempotently, and seeds the
 * history from what the CRM already knows.
 *
 *   npm run db:migrate-mail-addresses
 *
 * The DDL is one table. The work is the two inserts after it, because a history table that starts
 * empty answers nothing for the records that exist today:
 *
 * 1. **The addresses on record now** become open rows (`valid_to IS NULL`) — one per customer and
 *    one per contact that has an address. This is what makes a mail link survive the *next* edit:
 *    the edit closes the row it replaces instead of overwriting it (`lib/data/mail-linking`).
 * 2. **The addresses that were replaced before this table existed** are recovered from
 *    `customer_activity`, which has kept the old value of every `email` change since the trail was
 *    added. A `CUSTOMER` row contributes the account's address, a `CONTACT` row the contact's,
 *    and `valid_to` is the moment the change happened — the closest thing to the truth the
 *    database still holds. These are marked `BACKFILL` so a seeded row is distinguishable from one
 *    the application wrote.
 *
 * Both inserts are guarded by `NOT EXISTS`, so a second run reports zero and changes nothing.
 * Nothing is deleted: an address that appears twice for one owner (the same value set, cleared
 * and set again) is two rows, which is what it was.
 *
 * Run it **before deploying** the code that writes to the table: the send path and the sync both
 * read it as the third step of their address rule.
 */
import { describeTable, migrateSqlFile } from './lib/run-sql-migration.mjs';

await migrateSqlFile({
  sqlFile: '021_mail_address_history.sql',
  title: 'Mail address history',
  verify: async (conn) => {
    await describeTable(conn, 'customer_email_addresses');

    // 1. The addresses on record right now, as open rows. The records themselves carry no
    //    `created_at`, so the migration's own moment is the best `valid_from` there is -- and the
    //    resolver does not read the date anyway, it reads `valid_to IS NULL` and `email`.
    const [customers] = await conn.query(
      `INSERT INTO customer_email_addresses
         (id, customer_id, contact_id, email, source, valid_from, valid_to, created_at)
       SELECT UUID(), cu.id, NULL, TRIM(cu.email), 'CUSTOMER', NOW(), NULL, NOW()
         FROM customers cu
        WHERE cu.email IS NOT NULL
          AND TRIM(cu.email) <> ''
          AND NOT EXISTS (
                SELECT 1 FROM customer_email_addresses h
                 WHERE h.customer_id = cu.id
                   AND h.contact_id IS NULL
                   AND LOWER(h.email) = LOWER(TRIM(cu.email)))`
    );

    const [contacts] = await conn.query(
      `INSERT INTO customer_email_addresses
         (id, customer_id, contact_id, email, source, valid_from, valid_to, created_at)
       SELECT UUID(), t.customer_id, t.id, TRIM(t.email), 'CONTACT', NOW(), NULL, NOW()
         FROM contacts t
        WHERE t.customer_id IS NOT NULL
          AND t.email IS NOT NULL
          AND TRIM(t.email) <> ''
          AND NOT EXISTS (
                SELECT 1 FROM customer_email_addresses h
                 WHERE h.contact_id = t.id
                   AND LOWER(h.email) = LOWER(TRIM(t.email)))`
    );

    // 2. The addresses the trail remembers replacing. `entity_type = 'CONTACT'` says which of the
    //    two the row belongs to, and the trail's own timestamp is both ends of the period: the
    //    moment the address stopped being used is the only moment recorded about it. Only the two
    //    kinds of row that can carry an address are read — a quote's field-level rows live in the
    //    same table, and an `entity_type` from before the column was filled in is the account's.
    const [replaced] = await conn.query(
      `INSERT INTO customer_email_addresses
         (id, customer_id, contact_id, email, source, valid_from, valid_to, created_at)
       SELECT UUID(), a.customer_id,
              CASE WHEN a.entity_type = 'CONTACT' THEN a.entity_id ELSE NULL END,
              TRIM(a.old_value), 'BACKFILL',
              COALESCE(a.created_at, NOW()), COALESCE(a.created_at, NOW()), NOW()
         FROM customer_activity a
        WHERE a.field_name = 'email'
          AND (a.entity_type = 'CONTACT' OR a.entity_type = 'CUSTOMER' OR a.entity_type IS NULL)
          AND a.old_value IS NOT NULL
          AND TRIM(a.old_value) <> ''
          AND NOT EXISTS (
                SELECT 1 FROM customer_email_addresses h
                 WHERE h.customer_id = a.customer_id
                   AND ((a.entity_type = 'CONTACT' AND h.contact_id = a.entity_id)
                        OR (a.entity_type <> 'CONTACT' AND h.contact_id IS NULL))
                   AND LOWER(h.email) = LOWER(TRIM(a.old_value)))`
    );

    console.log('\n--- addresses remembered ---');
    console.log(`customers: ${customers.affectedRows} open row(s) added`);
    console.log(`contacts: ${contacts.affectedRows} open row(s) added`);
    console.log(`replaced addresses recovered from the activity trail: ${replaced.affectedRows}`);

    const [summary] = await conn.query(
      `SELECT COUNT(*) AS total,
              SUM(valid_to IS NULL) AS current_rows,
              COUNT(DISTINCT email) AS addresses,
              COUNT(DISTINCT customer_id) AS customers
         FROM customer_email_addresses`
    );
    const totals = summary[0];
    console.log(
      `\ncustomer_email_addresses: ${Number(totals.total ?? 0)} row(s) — ` +
        `${Number(totals.addresses ?? 0)} distinct address(es), ` +
        `${Number(totals.customers ?? 0)} customer(s), ` +
        `${Number(totals.current_rows ?? 0)} still current.`
    );
    console.log('\nNext: npm run mail:backfill-links -- --dry-run   (report what would be linked)');
    console.log('      then npm run mail:backfill-links             (link it)');
  },
});
