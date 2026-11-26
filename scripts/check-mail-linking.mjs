/**
 * Exercises the address-to-customer rule in `lib/data/mail-linking.ts` against the real database.
 *
 *   npm run mail:check-linking
 *
 * WHY IT EXISTS
 *
 * That module is the rule the whole feature rests on: a message sent from a record, an edited
 * address, and the sync's batch linker must all reach the same answer, and the answer now has a
 * third source — `customer_email_addresses`, the addresses a customer or contact used to have.
 * The SQL is in one place but the precedence is in another (`ownerForAddresses`), and neither the
 * type checker nor a manual click can tell you whether "edit a contact's address, then reply from
 * the old one" still lands on the right tab. So this script drives every exported function, opens
 * the table, and puts the rows back.
 *
 * SAFE TO RUN ANYWHERE
 *
 * Everything happens inside one transaction that is always rolled back, and every fixture is
 * written by the script itself — a mailbox, a folder, three customers, two contacts and four
 * messages — so it needs nothing but `customer_email_addresses` and `mail_messages` existing, and
 * leaves nothing behind. It prints one line per check and exits non-zero if any of them fail.
 *
 * HOW IT LOADS THE MODULE
 *
 * `lib/data/mail-linking.ts` imports `server-only` and the `@/` aliases, so a plain Node process
 * cannot load it. This script compiles it with the TypeScript compiler already in the repo, writes
 * the result to a temporary directory next to three stand-ins — `@/lib/db`, `@/lib/data/mail-mirror`
 * and `@/lib/mail-compose` — and imports that. The stand-ins are the module's real queries over the
 * script's own connection, so the code under test is the shipped code; only the plumbing differs.
 *
 * One alias is *not* stood in for: `@/lib/exchange/mail-mirror-sql` is pointed at the real file,
 * because the resolver deliberately reuses the batch linker's own `notOurAddress` condition. A
 * stand-in there would duplicate the rule this script exists to prove is shared.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import mysql from 'mysql2/promise';
import ts from 'typescript';

import { loadEnv, newDbConfig } from './lib/load-env.mjs';

loadEnv();

/* ------------------------------------------------------------------------------------------
 * Stand-ins for the three imports a Node process cannot satisfy
 * ---------------------------------------------------------------------------------------- */

const STUB_DB = `
let connection = null;

export function useConnection(next) {
  connection = next;
}

export function current() {
  return connection;
}

export async function queryOne(sql, params = []) {
  const [rows] = await connection.query(sql, params);
  return rows[0];
}

export async function runOn(conn, sql, params = []) {
  const [result] = await conn.query(sql, params);
  return result;
}
`;

/**
 * `linkMailMessage`, verbatim from `lib/data/mail-mirror.ts` — the one write the module asks of it.
 * The rest of that file needs the server's session and request context.
 */
const STUB_MIRROR = `
import { current } from './stub-db.mjs';

export const calls = [];

export async function linkMailMessage(input) {
  calls.push({ ...input });

  const now = new Date();
  const [result] = await current().query(
    \`UPDATE mail_messages
        SET customer_id = ?, contact_id = ?, linked_by = ?, linked_at = ?, updated_at = ?
      WHERE id = ?\${input.onlyIfUnlinked ? '\\n        AND customer_id IS NULL' : ''}\`,
    [input.customerId, input.contactId, input.linkedBy, now, now, input.id]
  );

  return result.affectedRows > 0;
}
`;

/**
 * `bareAddress`, verbatim from `lib/mail-compose.ts` — the test that decides which half of an entry
 * is an address. That module also pulls in the CID resolver and the HTML renderer.
 */
const STUB_COMPOSE = `
const ADDRESS_PATTERN = /^[^\\s@,;<>]+@[^\\s@,;<>]+\\.[^\\s@,;<>]{2,}$/;

export function bareAddress(entry) {
  const bracketed = /<([^>]+)>/.exec(entry);
  const candidate = (bracketed ? bracketed[1] : entry).trim();
  return ADDRESS_PATTERN.test(candidate) ? candidate : null;
}
`;

const buildDir = mkdtempSync(join(tmpdir(), 'curo-linking-check-'));

const compiled = ts
  .transpileModule(readFileSync('lib/data/mail-linking.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  })
  .outputText.replace(/import 'server-only';\n?/, '')
  .replace("from '@/lib/data/mail-mirror'", "from './stub-mirror.mjs'")
  .replace("from '@/lib/db'", "from './stub-db.mjs'")
  .replace("from '@/lib/mail-compose'", "from './stub-compose.mjs'")
  .replace(
    "from '@/lib/exchange/mail-mirror-sql'",
    `from '${pathToFileURL(resolve('lib/exchange/mail-mirror-sql.ts')).href}'`
  );

if (/from '@\//.test(compiled)) {
  console.error('lib/data/mail-linking.ts imports an alias this script does not stand in for:');
  console.error(compiled.match(/.*from '@\/.*/g).join('\n'));
  process.exit(1);
}

writeFileSync(join(buildDir, 'mail-linking.mjs'), compiled, 'utf8');
writeFileSync(join(buildDir, 'stub-db.mjs'), STUB_DB, 'utf8');
writeFileSync(join(buildDir, 'stub-mirror.mjs'), STUB_MIRROR, 'utf8');
writeFileSync(join(buildDir, 'stub-compose.mjs'), STUB_COMPOSE, 'utf8');

const loading = (name) => import(pathToFileURL(join(buildDir, name)).href);


/* ------------------------------------------------------------------------------------------
 * Fixtures
 * ---------------------------------------------------------------------------------------- */

const connection = await mysql.createConnection(newDbConfig());

const db = await loading('stub-db.mjs');
const mirror = await loading('stub-mirror.mjs');

db.useConnection(connection);

const linking = await loading('mail-linking.mjs');

let failures = 0;

function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(
    ok
      ? `PASS  ${label}`
      : `FAIL  ${label}\n        expected ${JSON.stringify(expected)}\n        actual   ${JSON.stringify(actual)}`
  );
}

const MAILBOX = 'harness-mailbox';
const FOLDER = 'harness-folder';
const USER = 'harness-user';
const CUSTOMER = 'harness-cu-live';
const CUSTOMER_OTHER = 'harness-cu-other';
const CUSTOMER_CLEARED = 'harness-cu-cleared';
const CUSTOMER_OWN_ALIAS = 'harness-cu-own';
const CONTACT = 'harness-co-main';
const CONTACT_OTHER = 'harness-co-other';
const CONTACT_OWN_MAILBOX = 'harness-co-own-mailbox';
const CONTACT_OWN_USER = 'harness-co-own-user';
const CONTACT_NEXT_TO_STAFF = 'harness-co-next-staff';

/** The address of the mirrored mailbox — ours, and so never a customer. */
const MAILBOX_ADDRESS = 'harness@recman.test';

/** The address of a person who can sign in — ours too, at a domain no mailbox uses. */
const STAFF_USER_ADDRESS = 'someone@staffmail.test';

const now = new Date('2026-01-05 09:00:00');
const later = new Date('2026-02-05 09:00:00');

let messageSeq = 0;

/** An unlinked message row — the only thing `linkSentMessage` ever writes to. */
async function newMessage() {
  const id = `harness-msg-${++messageSeq}`;
  await connection.query(
    `INSERT INTO mail_messages
       (id, mailbox_id, folder_id, uid, subject, from_email, to_emails, is_seen, is_flagged,
        is_draft, has_attachments, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'harness', 'me@recman.test', 'contact@acme.test', 1, 0, 0, 0, NOW(), NOW())`,
    [id, MAILBOX, FOLDER, messageSeq]
  );
  return id;
}

/** The rows `customer_email_addresses` holds for one owner, oldest first. */
async function historyOf(customerId, contactId) {
  const [rows] = await connection.query(
    `SELECT email, valid_to FROM customer_email_addresses
      WHERE customer_id = ?
        AND ${contactId ? 'contact_id = ?' : 'contact_id IS NULL'}
      ORDER BY valid_from, id`,
    contactId ? [customerId, contactId] : [customerId]
  );
  return rows.map((row) => ({ email: row.email, open: row.valid_to === null }));
}

await connection.beginTransaction();

try {
  await connection.query(
    `INSERT INTO exchange_mailboxes
       (id, name, email, username, password_cipher, ews_url, created_at, updated_at)
     VALUES (?, 'Harness', ?, 'harness', 'x',
             'https://example.invalid/EWS/Exchange.asmx', NOW(), NOW())`,
    [MAILBOX, MAILBOX_ADDRESS]
  );
  await connection.query(
    `INSERT INTO mail_folders (id, mailbox_id, path, name, created_at, updated_at)
     VALUES (?, ?, 'Harness', 'Harness', NOW(), NOW())`,
    [FOLDER, MAILBOX]
  );
  await connection.query(
    `INSERT INTO customers (id, account_no, name, email) VALUES
       (?, 'HARNESS-1', 'Harness Live', 'account@acme.test'),
       (?, 'HARNESS-2', 'Harness Other', 'acc@other.test'),
       (?, 'HARNESS-3', 'Harness Cleared', 'acc@cleared.test')`,
    [CUSTOMER, CUSTOMER_OTHER, CUSTOMER_CLEARED]
  );
  await connection.query(
    `INSERT INTO contacts (id, customer_id, first_name, last_name, email) VALUES
       (?, ?, 'Main', 'Contact', 'contact@acme.test'),
       (?, ?, 'Other', 'Contact', 'other@other.test')`,
    [CONTACT, CUSTOMER, CONTACT_OTHER, CUSTOMER_OTHER]
  );

  /*
   * The staff fixtures: our own addresses typed in as if they were customers'.
   *
   * This is the live bug in miniature — `peter.iteka@recman.com` was a contact of a test customer
   * and took 1 907 messages. Each row below is a different way of being ours: the mirror's own
   * mailbox address, a person who can sign in, and an account whose address is an alias at our
   * domain. A fourth contact is *not* ours and must keep working, because its domain merely
   * happens to be shared with a staff user's outside address.
   */
  await connection.query(
    `INSERT INTO users (id, name, email) VALUES ('harness-user-staff', 'Harness Staff', ?)`,
    [STAFF_USER_ADDRESS]
  );
  await connection.query(
    `INSERT INTO contacts (id, customer_id, first_name, last_name, email) VALUES
       (?, ?, 'Own', 'Mailbox', ?),
       (?, ?, 'Own', 'User', ?),
       (?, ?, 'Not', 'Ours', ?)`,
    [
      CONTACT_OWN_MAILBOX,
      CUSTOMER_OTHER,
      MAILBOX_ADDRESS,
      CONTACT_OWN_USER,
      CUSTOMER_OTHER,
      STAFF_USER_ADDRESS,
      CONTACT_NEXT_TO_STAFF,
      CUSTOMER_OTHER,
      'other.person@staffmail.test',
    ]
  );
  await connection.query(
    `INSERT INTO customers (id, account_no, name, email) VALUES (?, 'HARNESS-4', 'Harness Alias', ?)`,
    [CUSTOMER_OWN_ALIAS, 'sales@recman.test']
  );

  /* -- ownerForAddresses: the three steps and their precedence ---------------------------- */

  check(
    'a live contact, written "Name <ADDRESS>" and in any case',
    await linking.ownerForAddresses(['Main Contact <CONTACT@Acme.Test>']),
    { customerId: CUSTOMER, contactId: CONTACT }
  );
  check(
    "the account's own address names no contact",
    await linking.ownerForAddresses(['acc@other.test']),
    { customerId: CUSTOMER_OTHER, contactId: null }
  );
  check('an address nobody knows', await linking.ownerForAddresses(['nobody@nowhere.test']), null);
  check('a name on its own matches nobody', await linking.ownerForAddresses(['Main Contact']), null);

  /* -- rememberEmailAddressOn: open, supersede, repeat, clear ---------------------------- */

  const remember = (input) => linking.rememberEmailAddressOn(connection, input);

  await remember({ customerId: CUSTOMER, contactId: CONTACT, email: 'old@acme.test', now });
  check('the first address opens one row', await historyOf(CUSTOMER, CONTACT), [
    { email: 'old@acme.test', open: true },
  ]);

  await remember({ customerId: CUSTOMER, contactId: CONTACT, email: 'new@acme.test', now: later });
  check('an edit closes the old address and opens the new one', await historyOf(CUSTOMER, CONTACT), [
    { email: 'old@acme.test', open: false },
    { email: 'new@acme.test', open: true },
  ]);

  await remember({ customerId: CUSTOMER, contactId: CONTACT, email: 'NEW@acme.test', now: later });
  check('saving the same address again changes nothing', await historyOf(CUSTOMER, CONTACT), [
    { email: 'old@acme.test', open: false },
    { email: 'new@acme.test', open: true },
  ]);

  await remember({ customerId: CUSTOMER, contactId: null, email: 'account@acme.test', now });
  check("the account's row is separate from its contacts'", await historyOf(CUSTOMER, null), [
    { email: 'account@acme.test', open: true },
  ]);

  await remember({ customerId: CUSTOMER_CLEARED, contactId: null, email: 'gone@cleared.test', now });
  check('a replacement supersedes the account address', await historyOf(CUSTOMER_CLEARED, null), [
    { email: 'gone@cleared.test', open: true },
  ]);

  /* -- history rescues the address a record no longer shows ------------------------------ */

  check(
    'a superseded contact address still resolves',
    await linking.ownerForAddresses(['old@acme.test']),
    { customerId: CUSTOMER, contactId: CONTACT }
  );

  await connection.query('UPDATE contacts SET email = NULL WHERE id = ?', [CONTACT]);
  check(
    'an address cleared off the contact still resolves from history',
    await linking.ownerForAddresses(['new@acme.test']),
    { customerId: CUSTOMER, contactId: CONTACT }
  );
  await connection.query("UPDATE contacts SET email = 'contact@acme.test' WHERE id = ?", [CONTACT]);

  check('an address none of the three steps knows', await linking.ownerForAddresses(['never@acme.test']), null);

  /* -- our own addresses are never an owner ---------------------------------------------- */
  //
  // The bug this exists for, in miniature. The rule matches on *any* address a message carries,
  // and our own address is the one address every message in a mailbox is guaranteed to carry, so
  // the moment one is also on a contact it wins everything — both directions, every customer, for
  // as long as nobody notices. Each fixture below is a different way of being ours.

  check(
    "the mailbox's own address is not a customer",
    await linking.ownerForAddresses([MAILBOX_ADDRESS]),
    null
  );

  check(
    'an address of a person who can sign in is not a customer',
    await linking.ownerForAddresses([STAFF_USER_ADDRESS]),
    null
  );

  check(
    "an account addressed with an alias at our domain is not a customer",
    await linking.ownerForAddresses(['sales@recman.test']),
    null
  );

  check(
    '  → but a domain that is only a user\'s is not our domain',
    await linking.ownerForAddresses(['other.person@staffmail.test']),
    { customerId: CUSTOMER_OTHER, contactId: CONTACT_NEXT_TO_STAFF }
  );

  check(
    'a staff address beside a real one does not hide the real one',
    await linking.ownerForAddresses([MAILBOX_ADDRESS, 'contact@acme.test']),
    { customerId: CUSTOMER, contactId: CONTACT }
  );

  /* -- linkSentMessage: what the send path links ---------------------------------------- */

  const m1 = await newMessage();
  check(
    'a named contact of that customer is trusted',
    await linking.linkSentMessage({
      messageId: m1,
      linkedBy: USER,
      customerId: CUSTOMER,
      contactId: CONTACT,
      recipients: ['somebody@else.test'],
    }),
    true
  );
  const [[linked1]] = await connection.query(
    'SELECT customer_id, contact_id FROM mail_messages WHERE id = ?',
    [m1]
  );
  check('  → linked to the named pair', [linked1.customer_id, linked1.contact_id], [CUSTOMER, CONTACT]);

  const m2 = await newMessage();
  check(
    "a named contact of another customer is ignored",
    await linking.linkSentMessage({
      messageId: m2,
      linkedBy: USER,
      customerId: CUSTOMER,
      contactId: CONTACT_OTHER,
      recipients: ['contact@acme.test'],
    }),
    true
  );
  const [[linked2]] = await connection.query(
    'SELECT customer_id, contact_id FROM mail_messages WHERE id = ?',
    [m2]
  );
  check('  → the recipients decide instead', [linked2.customer_id, linked2.contact_id], [
    CUSTOMER,
    CONTACT,
  ]);

  const m3 = await newMessage();
  check(
    'no window open: a superseded address links',
    await linking.linkSentMessage({
      messageId: m3,
      linkedBy: USER,
      recipients: ['Main <old@acme.test>'],
    }),
    true
  );
  const [[linked3]] = await connection.query(
    'SELECT customer_id, contact_id FROM mail_messages WHERE id = ?',
    [m3]
  );
  check('  → to the address history names', [linked3.customer_id, linked3.contact_id], [
    CUSTOMER,
    CONTACT,
  ]);

  const m4 = await newMessage();
  check(
    'no window open: an unknown address links nothing',
    await linking.linkSentMessage({
      messageId: m4,
      linkedBy: USER,
      recipients: ['nobody@nowhere.test'],
    }),
    false
  );
  const [[linked4]] = await connection.query('SELECT customer_id FROM mail_messages WHERE id = ?', [
    m4,
  ]);
  check('  → left unlinked', linked4.customer_id, null);

  check(
    'a message the sync already linked keeps its customer',
    await linking.linkSentMessage({
      messageId: m1,
      linkedBy: USER,
      customerId: CUSTOMER_OTHER,
      recipients: ['acc@other.test'],
    }),
    false
  );
  const [[linked1Again]] = await connection.query(
    'SELECT customer_id FROM mail_messages WHERE id = ?',
    [m1]
  );
  check('  → unchanged', linked1Again.customer_id, CUSTOMER);

  /* -- contactForCustomer: the contact half of a named customer -------------------------- */

  check(
    'the first recipient that is one of their contacts wins',
    await linking.contactForCustomer(CUSTOMER, ['x@y.test', 'contact@acme.test']),
    CONTACT
  );
  check(
    'none of the recipients is one of their contacts',
    await linking.contactForCustomer(CUSTOMER, ['x@y.test']),
    null
  );

  /* -- the sync's statements: they must reach the same answer --------------------------- */
  //
  // Everything above tests `ownerForAddresses`. The sync does not call it — it runs a statement
  // (`lib/exchange/mail-mirror-sql.ts`), and a statement cannot ask a function which of several
  // owners an address belongs to. So the batch linker picks one itself, and if it picks
  // differently from the send path, a message lands on one tab when it is sent and another when
  // the sync sees it. That is the disagreement these checks are for.

  const mirrorSql = await import('../lib/exchange/mail-mirror-sql.ts');

  /** An unlinked message with the exact columns the linker reads. */
  const sqlMessage = async (id, { to = null, cc = null, from = 'me@recman.test' } = {}) => {
    await connection.query(
      `INSERT INTO mail_messages
         (id, mailbox_id, folder_id, uid, subject, from_email, to_emails, cc_emails, is_seen,
          is_flagged, is_draft, has_attachments, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'harness-sql', ?, ?, ?, 1, 0, 0, 0, NOW(), NOW())`,
      [id, MAILBOX, FOLDER, ++messageSeq, from, to, cc]
    );
  };

  const linkedTo = async (id) => {
    const [[row]] = await connection.query(
      'SELECT customer_id, contact_id FROM mail_messages WHERE id = ?',
      [id]
    );
    return [row.customer_id, row.contact_id];
  };

  /** What the send path would have decided, in the same shape, so the two can be compared. */
  const sendPathWouldSay = async (addresses) => {
    const owner = await linking.ownerForAddresses(
      Array.isArray(addresses) ? addresses : [addresses]
    );
    return owner ? [owner.customerId, owner.contactId] : [null, null];
  };

  /** The three steps, in order, over one message — what a batch of one goes through. */
  const linkByEveryStep = async (id) => {
    for (const sql of [
      mirrorSql.linkMessagesSql(1),
      mirrorSql.linkAccountMessagesSql(1),
      mirrorSql.linkHistoryMessagesSql(1),
    ]) {
      await connection.query(sql, [id, now, now]);
    }
    return linkedTo(id);
  };

  await sqlMessage('harness-sql-live', { to: 'CONTACT@acme.test' });
  const [liveRun] = await connection.query(mirrorSql.linkMessagesSql(1), ['harness-sql-live', now, now]);
  check('the batch linker links a live contact', await linkedTo('harness-sql-live'), [CUSTOMER, CONTACT]);
  check(
    '  → and the send path would have said the same',
    await linkedTo('harness-sql-live'),
    await sendPathWouldSay('contact@acme.test')
  );
  const [liveAgain] = await connection.query(mirrorSql.linkMessagesSql(1), ['harness-sql-live', now, now]);
  check('  → a second run changes nothing', Number(liveAgain.affectedRows), 0);
  check('  → the first run linked exactly one row', Number(liveRun.affectedRows), 1);

  await sqlMessage('harness-sql-acc', { to: 'person@nowhere.test', cc: 'ACC@other.test' });
  await connection.query(mirrorSql.linkAccountMessagesSql(1), ['harness-sql-acc', now, now]);
  check(
    "the batch linker links an account's own address, and names no contact",
    await linkedTo('harness-sql-acc'),
    [CUSTOMER_OTHER, null]
  );

  /* -- the tie: two histories hold one address, and the ids sort the wrong way round ----- */

  await connection.query(
    `INSERT INTO customer_email_addresses
       (id, customer_id, contact_id, email, source, valid_from, valid_to, created_at)
     VALUES ('harness-hist-a', ?, NULL, 'shared@acme.test', 'CUSTOMER',
             '2025-01-01 00:00:00', '2025-06-01 00:00:00', NOW()),
            ('harness-hist-z', ?, NULL, 'shared@acme.test', 'CUSTOMER',
             '2025-06-01 00:00:00', NULL, NOW())`,
    [CUSTOMER_OTHER, CUSTOMER]
  );

  await sqlMessage('harness-sql-shared', { to: 'SHARED@acme.test' });
  await connection.query(mirrorSql.linkHistoryMessagesSql(1), ['harness-sql-shared', now, now]);
  check(
    'the batch linker prefers the open history row, not the lowest id',
    await linkedTo('harness-sql-shared'),
    [CUSTOMER, null]
  );
  check(
    '  → and that is what the send path would have said',
    await linkedTo('harness-sql-shared'),
    await sendPathWouldSay('shared@acme.test')
  );

  /* -- a batch of more than one id: the binds stay ids-then-the-timestamp-twice --------- */

  await sqlMessage('harness-sql-batch-a', { to: 'contact@acme.test' });
  await sqlMessage('harness-sql-batch-b', { to: 'old@acme.test' });
  const [batch] = await connection.query(mirrorSql.linkMessagesSql(2), [
    'harness-sql-batch-a',
    'harness-sql-batch-b',
    now,
    now,
  ]);
  check(
    'two ids in one batch: the live address links, the replaced one waits',
    Number(batch.affectedRows),
    1
  );
  check('  → the live one is linked', await linkedTo('harness-sql-batch-a'), [CUSTOMER, CONTACT]);
  check('  → the other is still unlinked', await linkedTo('harness-sql-batch-b'), [null, null]);

  const [batchHistory] = await connection.query(mirrorSql.linkHistoryMessagesSql(2), [
    'harness-sql-batch-a',
    'harness-sql-batch-b',
    now,
    now,
  ]);
  check('  → step 3 then links it from history', Number(batchHistory.affectedRows), 1);
  check('  → to the same pair', await linkedTo('harness-sql-batch-b'), [CUSTOMER, CONTACT]);

  /* -- how the list is written must not matter ------------------------------------------- */
  //
  // The statements split `to_emails` and `cc_emails` into addresses before matching anything
  // (`parts` in `lib/exchange/mail-mirror-sql.ts`), so a list written the way a mail client would
  // show it has to yield the same addresses a tidy one does. Each message below carries exactly one
  // address the rule knows, written the awkward way.

  await sqlMessage('harness-sql-upper', { to: '  Nobody@Nowhere.test ,  OLD@ACME.TEST  ' });
  await connection.query(mirrorSql.linkHistoryMessagesSql(1), ['harness-sql-upper', now, now]);
  check(
    'a list with stray spaces and upper case still finds its second address',
    await linkedTo('harness-sql-upper'),
    [CUSTOMER, CONTACT]
  );

  await sqlMessage('harness-sql-tabbed', { to: 'nobody@nowhere.test,\tcontact@acme.test' });
  await connection.query(mirrorSql.linkMessagesSql(1), ['harness-sql-tabbed', now, now]);
  check('a tab between two addresses is not an address', await linkedTo('harness-sql-tabbed'), [
    CUSTOMER,
    CONTACT,
  ]);

  await sqlMessage('harness-sql-cc-only', { to: 'person@nowhere.test', cc: ' Other@Other.test ' });
  await connection.query(mirrorSql.linkMessagesSql(1), ['harness-sql-cc-only', now, now]);
  check('an address in Cc counts, padded as it is', await linkedTo('harness-sql-cc-only'), [
    CUSTOMER_OTHER,
    CONTACT_OTHER,
  ]);

  await sqlMessage('harness-sql-from-only', { from: 'Old@Acme.Test', to: 'nobody@nowhere.test' });
  await connection.query(mirrorSql.linkHistoryMessagesSql(1), [
    'harness-sql-from-only',
    now,
    now,
  ]);
  check('the sender on its own is enough', await linkedTo('harness-sql-from-only'), [
    CUSTOMER,
    CONTACT,
  ]);

  /* -- the same exclusions, in the statement the sync actually runs --------------------- */
  //
  // Everything above tests `ownerForAddresses`. The sync does not call it: it runs
  // `linkByAddressSql` from `lib/exchange/mail-mirror-sql`, a different piece of code that has to
  // reach the same decision. A staff address the resolver refuses and the statement accepts is a
  // mailbox that swallows mail on every sync and none on send, which is the drift this section
  // exists to catch — so each exclusion is proved on both paths.

  await sqlMessage('harness-sql-own-mailbox', { to: MAILBOX_ADDRESS });
  check(
    "the sync files nothing on the mailbox's own address",
    await linkByEveryStep('harness-sql-own-mailbox'),
    [null, null]
  );

  await sqlMessage('harness-sql-own-user', { to: STAFF_USER_ADDRESS });
  check(
    "the sync files nothing on a user's address",
    await linkByEveryStep('harness-sql-own-user'),
    [null, null]
  );

  await sqlMessage('harness-sql-own-alias', { to: 'sales@recman.test' });
  check(
    'the sync files nothing on an alias at our own domain',
    await linkByEveryStep('harness-sql-own-alias'),
    [null, null]
  );

  await sqlMessage('harness-sql-own-beside', { to: `${MAILBOX_ADDRESS}, contact@acme.test` });
  check(
    'the sync still links the real address beside ours',
    await linkByEveryStep('harness-sql-own-beside'),
    [CUSTOMER, CONTACT]
  );

  // The live shape of the fault: our mailbox sends, the customer receives.
  await sqlMessage('harness-sql-own-sender', { from: MAILBOX_ADDRESS, to: 'account@acme.test' });
  check(
    'mail we send to a customer belongs to the customer, not to us',
    await linkByEveryStep('harness-sql-own-sender'),
    [CUSTOMER, null]
  );
  check(
    '  → and the send path would have said the same',
    await linkedTo('harness-sql-own-sender'),
    await sendPathWouldSay([MAILBOX_ADDRESS, 'account@acme.test'])
  );

  check('four messages were sent, four links attempted', mirror.calls.length, 4);
} catch (error) {
  failures += 1;
  console.error('FAIL  threw:', error);
} finally {
  await connection.rollback();
  await connection.end();
}

console.log(
  failures === 0
    ? '\nAll checks passed. Everything was rolled back.'
    : `\n${failures} check(s) failed. Everything was rolled back.`
);
process.exitCode = failures === 0 ? 0 : 1;

