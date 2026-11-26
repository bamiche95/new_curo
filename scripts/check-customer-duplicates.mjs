/**
 * Lists the suspected duplicate customers straight from `curo_next_db`.
 *
 *   npm run db:check-duplicates              # Tier A only; exit 1 when any exist
 *   npm run db:check-duplicates -- --all     # every tier
 *   npm run db:check-duplicates -- --tier=B  # one tier
 *   npm run db:check-duplicates -- --json    # machine-readable
 *
 * The rules come from `lib/customer-duplicates.ts` — the very module the duplicates page
 * and the create form use — so this script can never disagree with the screen. Node runs
 * that TypeScript directly through type stripping, which is why the module has no imports.
 *
 * Exit code 1 means "Tier A exists": the same signal that makes the create form ask for
 * confirmation. It is a report, not a build step, so a clean database is exit 0.
 */
import assert from 'node:assert/strict';
import mysql from 'mysql2/promise';

import { loadEnv, newDbConfig } from './lib/load-env.mjs';
import {
  DUPLICATE_TIERS,
  TIER_LABELS,
  classifyPair,
  groupPossibleDuplicates,
  normalizeCompanyName,
  normalizePhone,
  normalizePostcode,
  signalSummary,
} from '../lib/customer-duplicates.ts';

const args = new Set(process.argv.slice(2));
const asJson = args.has('--json');
const showAll = args.has('--all');
const tierArg = [...args]
  .find((arg) => arg.startsWith('--tier='))
  ?.slice('--tier='.length)
  .toUpperCase();

assert(
  tierArg === undefined || DUPLICATE_TIERS.includes(tierArg),
  `--tier must be one of ${DUPLICATE_TIERS.join(', ')}`
);

/**
 * The rules, checked before any row is read.
 *
 * These fail loudly rather than printing a suspiciously low duplicate count: a change to
 * a normaliser that nobody meant is exactly the kind of mistake a count will not reveal.
 */
function selfTest() {
  assert.equal(normalizeCompanyName('C&S Steels Ltd'), 'c and s steels');
  assert.equal(normalizeCompanyName('Société Générale'), 'societe generale');
  assert.equal(normalizePostcode('bo1 1aa'), 'B011AA');
  assert.equal(normalizePhone('0121 244 4424'), '01212444424');
  assert.equal(normalizePhone('0121 244'), '', 'a 7-digit fragment is not a phone key');

  const missingPostcode = classifyPair(
    { name: 'Acme Ltd', postcode: null },
    { name: 'ACME', postcode: 'B1 1AA' }
  );
  assert.equal(missingPostcode?.tier, 'A', 'same name + one missing postcode is Tier A');

  const zeroForO = classifyPair(
    { name: 'Acme Supplies', postcode: 'BO1 1AA' },
    { name: 'Acme Supplies Ltd', postcode: 'B01-1AA' }
  );
  assert.equal(zeroForO?.tier, 'A', 'O and 0 in a postcode are the same place');

  const accented = classifyPair(
    { name: 'Société Générale', postcode: 'EC2M 2AA' },
    { name: 'Societe Generale', postcode: 'EC2M2AA' }
  );
  assert.equal(accented?.tier, 'A', 'accents and legal suffixes do not defeat a name match');

  const switchboard = classifyPair(
    { name: 'Amari Copper Alloys', postcode: 'B1 1AA', phone: '0121 244 4424' },
    { name: 'Amari High Integrity', postcode: 'B1 1AA', phone: '01212444424' }
  );
  assert.equal(switchboard?.tier, 'B', 'same postcode + phone under different names is Tier B');

  const differentPostcode = classifyPair(
    { name: 'Acme Ltd', postcode: 'B1 1AA' },
    { name: 'Acme', postcode: 'M1 1AA' }
  );
  assert.equal(differentPostcode?.tier, 'C');

  const emailOnly = classifyPair(
    { name: 'Acme', email: 'Sales@Acme.co.uk' },
    { name: 'Beta', email: 'sales@acme.co.uk' }
  );
  assert.equal(emailOnly?.tier, 'D');

  const phoneOnly = classifyPair(
    { name: 'Gamma', phone: '0121 244 4424' },
    { name: 'Delta', phone: '0121 244 4424' }
  );
  assert.equal(phoneOnly?.tier, 'E');

  const nothing = classifyPair({ name: 'Acme' }, { name: 'Beta' });
  assert.equal(nothing, null);
}

selfTest();

loadEnv();

let conn;
try {
  conn = await mysql.createConnection(newDbConfig());
} catch (error) {
  console.error('❌ Could not connect to the database:', error.message);
  process.exit(1);
}

const [rows] = await conn.query(
  `SELECT cu.id, cu.account_no, cu.name, cu.email, cu.phone,
          (SELECT a.postcode FROM customer_addresses a
            WHERE a.customer_id = cu.id
            ORDER BY a.is_default DESC, a.id ASC LIMIT 1) AS postcode
     FROM customers cu
    WHERE cu.deleted_at IS NULL`
);
await conn.end();

const groups = groupPossibleDuplicates(rows);

const counts = Object.fromEntries(
  DUPLICATE_TIERS.map((tier) => [tier, { groups: 0, customers: 0 }])
);
for (const group of groups) {
  counts[group.tier].groups += 1;
  counts[group.tier].customers += group.members.length;
}

function formatMember(member) {
  const postcode = member.postcode ? `, ${member.postcode}` : '';
  return `${member.name} (#${member.account_no}${postcode})`;
}

if (asJson) {
  console.log(
    JSON.stringify(
      {
        scanned: rows.length,
        tiers: counts,
        groups: groups.map((group) => ({
          id: group.id,
          tier: group.tier,
          signals: group.signals,
          members: group.members.map((member) => ({
            id: member.id,
            account_no: member.account_no,
            name: member.name,
            email: member.email,
            phone: member.phone,
            postcode: member.postcode,
          })),
        })),
      },
      null,
      2
    )
  );
  process.exitCode = counts.A.groups > 0 ? 1 : 0;
} else {
  const wanted = tierArg ? [tierArg] : showAll ? [...DUPLICATE_TIERS] : ['A'];

  console.log('\nRules self-test: passed');
  console.log(`\nCompared ${rows.length} live customer(s), ${groups.length} suspected group(s).\n`);
  console.log('Tier  Groups  Customers  Meaning');
  for (const tier of DUPLICATE_TIERS) {
    console.log(
      `${tier.padEnd(5)} ${String(counts[tier].groups).padStart(6)}` +
        `  ${String(counts[tier].customers).padStart(9)}  ${TIER_LABELS[tier]}`
    );
  }

  for (const tier of wanted) {
    const list = groups.filter((group) => group.tier === tier);
    console.log(
      `\nTier ${tier} — ${list.length} group(s), ${counts[tier].customers} customer(s): ${TIER_LABELS[tier]}`
    );

    if (list.length === 0) {
      console.log('  none');
      continue;
    }

    for (const group of list) {
      console.log(
        `  ${group.id.padEnd(5)} ${group.members.map(formatMember).join('  |  ')}  [${signalSummary(
          group.signals
        )}]`
      );
    }
  }

  if (counts.A.groups > 0) {
    console.log(
      `\n⚠️  Tier A exists (${counts.A.groups} group(s), ${counts.A.customers} customer(s)). ` +
        'The create form blocks on these until a person confirms the account is separate.'
    );
    console.log('   Exit code 1 — open /customers/duplicates?tier=A to review them.');
    process.exitCode = 1;
  } else {
    console.log('\n✅ No Tier A groups.');
    process.exitCode = 0;
  }

  if (!tierArg && !showAll) {
    console.log('   Add --all (or --tier=B|C|D|E) to list the weaker tiers.');
  }
}

