/**
 * The reads behind the duplicates screen and the create form's live check.
 *
 * Both callers compare the same rows with the same rules (`lib/customer-duplicates.ts`):
 * the page loads every live customer the reader may see once and groups them in JS, and
 * the form asks a narrower question at a time. Grouping in JS rather than SQL is a
 * deliberate choice — a SQL normaliser would be a second, silently diverging copy of the
 * name/postcode rules, and 4,700 rows is one pass of a few milliseconds.
 *
 * Every statement is scoped by `customerScopeOf`, so a narrowed account is told about
 * duplicates among the customers it can actually open, never about hidden ones.
 */
import 'server-only';

import { verifySession } from '@/lib/auth/dal';
import { customerScopeOf } from '@/lib/customer-scope';
import { queryRows, type SqlParam } from '@/lib/db';
import {
  classifyPair,
  groupPossibleDuplicates,
  normalizeCompanyName,
  normalizePhone,
  tierRank,
  type DuplicateMatch,
  type DuplicateSignal,
  type DuplicateTier,
} from '@/lib/customer-duplicates';

/** One live customer, reduced to the fields the rules compare. */
type CustomerKeyRow = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  postcode: string | null;
};

/** Who owns an account: Vtiger keeps a person *or* a group there, never both. */
type CustomerOwnerRow = {
  assigned_to_name: string | null;
  assigned_group_name: string | null;
};

/** A row of the duplicates table: the key fields plus what the columns show. */
export type DuplicateListMember = CustomerKeyRow &
  CustomerOwnerRow & {
    account_no: string;
    contacts: number;
    communications: number;
  };

export type DuplicateListGroup = {
  id: string;
  tier: DuplicateTier;
  signals: DuplicateSignal[];
  members: DuplicateListMember[];
};

export type DuplicateListState = {
  /** `all`, or one tier from the URL (`?tier=A`). */
  tier: DuplicateTier | 'all';
  /** Free text matched against name, account number, email, phone and postcode. */
  q: string;
};

export type DuplicateListResult = {
  groups: DuplicateListGroup[];
  /** How many live, visible customers were compared. */
  scanned: number;
  /** Tab counts after `q` and before the tier filter, so the tabs still add up. */
  tierGroupCounts: Record<DuplicateTier, number>;
  tierCustomerCounts: Record<DuplicateTier, number>;
};

/** The customer's primary address, read exactly as the customers table reads it. */
const POSTCODE_SQL = `(SELECT a.postcode FROM customer_addresses a
                       WHERE a.customer_id = cu.id
                       ORDER BY a.is_default DESC, a.id ASC LIMIT 1)`;

/**
 * Every live customer, with its owner joined exactly as the customers table joins it: the
 * duplicates screen names the person — or the group — the account is assigned to, so the
 * reader can tell at a glance whose copy they are about to delete.
 */
const KEY_ROWS_SQL = `
  SELECT cu.id, cu.name, cu.email, cu.phone, ${POSTCODE_SQL} AS postcode,
         assignee.name AS assigned_to_name,
         ag.name AS assigned_group_name
    FROM customers cu
    LEFT JOIN users assignee ON assignee.id = cu.assigned_to
    LEFT JOIN assignment_groups ag ON ag.id = cu.assigned_group_id
   WHERE cu.deleted_at IS NULL`;

/** `COUNT(*)` per customer only for the rows that turned out to be in a group. */
const MEMBER_DETAIL_SQL = (placeholders: string): string => `
  SELECT cu.id, cu.account_no,
         (SELECT COUNT(*) FROM contacts ct WHERE ct.customer_id = cu.id) AS contacts,
         (SELECT COUNT(*) FROM communications c WHERE c.customer_id = cu.id) AS communications
    FROM customers cu
   WHERE cu.id IN (${placeholders})`;

/** A customer id list is bound one placeholder each; 500 keeps the statement small. */
const ID_CHUNK = 500;

function emptyTierCounts(): Record<DuplicateTier, number> {
  return { A: 0, B: 0, C: 0, D: 0, E: 0 };
}

/** Account number and the two counts, keyed by customer id. */
async function loadMemberDetails(
  ids: string[]
): Promise<Map<string, { account_no: string; contacts: number; communications: number }>> {
  const details = new Map<string, { account_no: string; contacts: number; communications: number }>();

  for (let start = 0; start < ids.length; start += ID_CHUNK) {
    const chunk = ids.slice(start, start + ID_CHUNK);
    const rows = await queryRows<{
      id: string;
      account_no: string;
      contacts: number;
      communications: number;
    }>(MEMBER_DETAIL_SQL(chunk.map(() => '?').join(', ')), chunk);

    for (const row of rows) {
      details.set(row.id, {
        account_no: row.account_no,
        contacts: Number(row.contacts),
        communications: Number(row.communications),
      });
    }
  }

  return details;
}

/**
 * The search box matches the identity fields the table shows, not just the name.
 *
 * The owner column is deliberately left out: a name like `Debbie` would pull in every group
 * that happens to contain one of her accounts, which is a question about a person rather than
 * about a customer.
 */
function matchesQuery(member: DuplicateListMember, needle: string): boolean {
  return [
    member.name,
    member.account_no,
    member.email ?? '',
    member.phone ?? '',
    member.postcode ?? '',
  ].some((value) => value.toLowerCase().includes(needle));
}

/**
 * Every suspected duplicate among the live customers this reader may see.
 *
 * The scan is one query, the grouping is one JS pass, and the contact/communication
 * counts are fetched only for the customers that end up in a group. `q` narrows the
 * groups (a group stays when any of its members matches), and `tier` then picks the tab;
 * the counts describe the searched set, which is what the tabs promise.
 */
export async function listDuplicateCustomers(
  state: DuplicateListState
): Promise<DuplicateListResult> {
  const user = await verifySession();
  const scope = customerScopeOf(user);

  const rows = await queryRows<CustomerKeyRow & CustomerOwnerRow>(
    `${KEY_ROWS_SQL}${scope ? ` AND ${scope.sql}` : ''}`,
    scope?.params ?? []
  );

  const grouped = groupPossibleDuplicates(rows);
  const memberIds = [
    ...new Set(grouped.flatMap((group) => group.members.map((member) => member.id))),
  ];
  const details = await loadMemberDetails(memberIds);

  const needle = state.q.trim().toLowerCase();
  const tierGroupCounts = emptyTierCounts();
  const tierCustomerCounts = emptyTierCounts();
  const groups: DuplicateListGroup[] = [];

  for (const group of grouped) {
    const members = group.members.map((member) => ({
      ...member,
      account_no: details.get(member.id)?.account_no ?? '',
      contacts: details.get(member.id)?.contacts ?? 0,
      communications: details.get(member.id)?.communications ?? 0,
    }));

    if (needle && !members.some((member) => matchesQuery(member, needle))) continue;

    tierGroupCounts[group.tier] += 1;
    tierCustomerCounts[group.tier] += members.length;

    if (state.tier === 'all' || state.tier === group.tier) {
      groups.push({ id: group.id, tier: group.tier, signals: group.signals, members });
    }
  }

  return { groups, scanned: rows.length, tierGroupCounts, tierCustomerCounts };
}

export type DuplicateCandidateInput = {
  name?: string;
  email?: string;
  phone?: string;
  postcode?: string;
  /** A customer being edited, so it never matches itself. */
  excludeId?: string;
};

/** Bound on the prefiltered candidate set; see `findDuplicateCandidates`. */
const CANDIDATE_SCAN_LIMIT = 500;

const NAME_TERM_MIN_LENGTH = 2;

/** Words that carry no identity: they would match half the table on their own. */
const STOP_WORDS = new Set(['and', 'the', 'of', 'for']);

function likeTerm(term: string): string {
  return `%${term.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
}

/**
 * The distinctive words of a typed name, normalised the same way the comparison is.
 *
 * Requiring *every* word as a `LIKE` keeps the query sound: two names with the same key
 * have the same words, so a true match always satisfies all of them — while requiring
 * only one would drag in most of the table. The database collation is accent- and
 * case-insensitive (`utf8mb4_unicode_ci`), so `Societe` finds `Société` too.
 */
function nameSearchTerms(name: string): string[] {
  const words = normalizeCompanyName(name)
    .split(' ')
    .filter((word) => word.length >= NAME_TERM_MIN_LENGTH && !STOP_WORDS.has(word));
  return [...new Set(words)].slice(0, 6);
}

/** The phone column without its punctuation, for a digits-only comparison. */
const PHONE_DIGITS_SQL = `REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(cu.phone, ''),
  ' ', ''), '-', ''), '(', ''), ')', ''), '+', ''), '.', '')`;

/**
 * The customers a half-typed account might already be.
 *
 * This is the live check behind the create form *and* the guard inside
 * `createCustomerRecord`, so it errs towards finding too much: the SQL prefilter is a
 * superset (every name word, the exact email, the phone's last nine digits) and the final
 * verdict is the shared `classifyPair`. Results come back strongest tier first, and the
 * first `limit` are returned.
 *
 * The prefilter is capped at 500 rows. A name typed as one very common word can match
 * hundreds of accounts; ordering by name length first keeps the shortest — the names a
 * full key match tends to be — at the top of that set.
 */
export async function findDuplicateCandidates(
  input: DuplicateCandidateInput,
  limit = 6
): Promise<DuplicateMatch[]> {
  const user = await verifySession();

  const name = String(input?.name ?? '').trim();
  const email = String(input?.email ?? '').trim();
  const phone = String(input?.phone ?? '').trim();
  const postcode = String(input?.postcode ?? '').trim();
  const excludeId = String(input?.excludeId ?? '').trim();

  const conditions: string[] = ['cu.deleted_at IS NULL'];
  const params: SqlParam[] = [];
  const anyOf: string[] = [];

  for (const term of nameSearchTerms(name)) {
    anyOf.push('cu.name LIKE ?');
    params.push(likeTerm(term));
  }

  if (email !== '') {
    anyOf.push('cu.email = ?');
    params.push(email);
  }

  const phoneDigits = normalizePhone(phone);
  if (phoneDigits !== '') {
    anyOf.push(`${PHONE_DIGITS_SQL} LIKE ?`);
    params.push(`%${phoneDigits.slice(-9)}%`);
  }

  // Nothing worth comparing: no name word, no email, no usable phone.
  if (anyOf.length === 0) return [];

  conditions.push(`(${anyOf.join(' OR ')})`);
  if (excludeId !== '') {
    conditions.push('cu.id <> ?');
    params.push(excludeId);
  }

  const scope = customerScopeOf(user);
  if (scope) {
    conditions.push(scope.sql);
    params.push(...scope.params);
  }

  const rows = await queryRows<CustomerKeyRow & { account_no: string }>(
    `SELECT cu.id, cu.account_no, cu.name, cu.email, cu.phone, ${POSTCODE_SQL} AS postcode
       FROM customers cu
      WHERE ${conditions.join(' AND ')}
      ORDER BY CHAR_LENGTH(cu.name) ASC, cu.name ASC
      LIMIT ?`,
    [...params, CANDIDATE_SCAN_LIMIT]
  );

  const matches: DuplicateMatch[] = [];
  for (const row of rows) {
    const verdict = classifyPair({ name, email, phone, postcode }, row);
    if (!verdict) continue;
    matches.push({
      id: row.id,
      account_no: row.account_no,
      name: row.name,
      email: row.email,
      phone: row.phone,
      postcode: row.postcode,
      tier: verdict.tier,
      signals: verdict.signals,
    });
  }

  matches.sort(
    (left, right) =>
      tierRank(left.tier) - tierRank(right.tier) ||
      normalizeCompanyName(left.name).localeCompare(normalizeCompanyName(right.name)) ||
      left.name.localeCompare(right.name)
  );

  return matches.slice(0, Math.max(1, limit));
}


