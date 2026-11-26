/**
 * How the CRM recognises a customer that is probably already on file.
 *
 * One module, four callers — the duplicates screen, the create form's live check, the
 * submit guard inside `createCustomerRecord`, and `npm run db:check-duplicates` — so the
 * page, the form and the script can never disagree about what a duplicate is. It has no
 * imports at all, which is what lets the check script load it straight into plain Node
 * while the app imports it as TypeScript.
 *
 * The rules are deliberately exact-match and cheap: normalise, then compare. Fuzzy name
 * distance is left out on purpose — `Boyler` and `Bolyer` only surface through a shared
 * email or phone, which are the signals that actually prove a duplicate.
 *
 * Every pair gets the *first* tier that applies, in the order A → E:
 *
 *   A  Same name, and the postcodes match — or one side has none to compare.
 *      The blocking tier: the create form will not save without confirmation.
 *   B  Same postcode plus the same email or phone, under different names. Often a
 *      shared site or switchboard (Amari Copper Alloys vs Amari High Integrity), which
 *      is why B never blocks and must never be merged blindly.
 *   C  Same name, both postcodes present and different. A branch, a second site, or a
 *      genuine second account.
 *   D  Only the email matches.
 *   E  Only the phone matches.
 *
 * Postcodes are compared through `normalizePostcode`, which turns every `O` into a `0`
 * and drops punctuation, so `B01 1AA` and `BO1-1AA` are the same place. Phone keys need
 * nine digits; anything shorter is a fragment, not a number.
 */

export type DuplicateTier = 'A' | 'B' | 'C' | 'D' | 'E';

/** One reason a pair of customers was paired, as shown in the table's Why column. */
export type DuplicateSignal = 'name' | 'postcode' | 'missing-postcode' | 'email' | 'phone';

/** The fields the rules read. Everything but the name may be missing. */
export type DuplicateFields = {
  name: string | null | undefined;
  email?: string | null;
  phone?: string | null;
  postcode?: string | null;
};

/** A customer's comparable keys; empty means "nothing to compare". */
export type CustomerKeys = {
  nameKey: string;
  postcodeKey: string;
  emailKey: string;
  phoneKey: string;
};

export type DuplicateVerdict = {
  tier: DuplicateTier;
  signals: DuplicateSignal[];
};

/** A grouped set of suspected duplicates, ready to render or print. */
export type DuplicateGrouping<T> = {
  /** `<tier><n>`, e.g. `A26` — stable for as long as the underlying data is. */
  id: string;
  tier: DuplicateTier;
  /** The reasons found anywhere inside the group, strongest first. */
  signals: DuplicateSignal[];
  members: T[];
};

/** One customer the live check offers while a new account is being typed. */
export type DuplicateMatch = {
  id: string;
  account_no: string;
  name: string;
  email: string | null;
  phone: string | null;
  postcode: string | null;
  tier: DuplicateTier;
  signals: DuplicateSignal[];
};

/** Tiers in strength order; a group takes the strongest tier found inside it. */
export const DUPLICATE_TIERS: readonly DuplicateTier[] = ['A', 'B', 'C', 'D', 'E'];

/** Short enough for a badge, specific enough to know what matched. */
export const TIER_LABELS: Record<DuplicateTier, string> = {
  A: 'Same name, same postcode',
  B: 'Same postcode and contact detail',
  C: 'Same name, different postcode',
  D: 'Same email only',
  E: 'Same phone only',
};

/** The one-line explanation each tab carries while it is open. */
export const TIER_DESCRIPTIONS: Record<DuplicateTier, string> = {
  A: 'The names match and so do the postcodes — or one side has no postcode to compare. A new account at this name needs confirming before it is created.',
  B: 'The postcode matches and so does the email or phone, but the names differ. Often a shared site, a switchboard or an acquisition — read the accounts before treating them as one.',
  C: 'The names match and both postcodes are present, but they differ. A branch, a second site, or a genuine second account.',
  D: 'Only the email address matches. Usually a shared accounts inbox, occasionally a renamed company.',
  E: 'Only the phone number matches. Usually a shared switchboard, occasionally a renamed company.',
};

export const SIGNAL_LABELS: Record<DuplicateSignal, string> = {
  name: 'Same name',
  postcode: 'Same postcode',
  'missing-postcode': 'Postcode missing on one side',
  email: 'Same email',
  phone: 'Same phone',
};

/** The order signals are listed in: the strongest evidence first. */
export const SIGNAL_ORDER: readonly DuplicateSignal[] = [
  'name',
  'postcode',
  'missing-postcode',
  'email',
  'phone',
];

const TIER_RANK: Record<DuplicateTier, number> = { A: 0, B: 1, C: 2, D: 3, E: 4 };

/** 0 for the strongest tier, 4 for the weakest; used for every sort in the feature. */
export function tierRank(tier: DuplicateTier): number {
  return TIER_RANK[tier];
}

/** Tier A is the only one that stops a create; the rest only inform. */
export function isBlockingTier(tier: DuplicateTier): boolean {
  return tier === 'A';
}

/** "Same name, same postcode" — one phrasing for the page, the form and the script. */
export function signalSummary(signals: readonly DuplicateSignal[]): string {
  return signals.map((signal) => SIGNAL_LABELS[signal]).join(', ');
}

const LEGAL_SUFFIXES = /\b(ltd|limited|plc|llp|co|company)\b/g;

/**
 * The company name reduced to what identifies it: accents removed, `&` read as `and`,
 * punctuation dropped, legal suffixes removed, case folded.
 *
 * Shared with the transport bridge, so a transport customer and its CRM counterpart are
 * compared by the same rule as two CRM accounts (`lib/transport/match.ts` re-exports it).
 */
export function normalizeCompanyName(value: string | null | undefined): string {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(LEGAL_SUFFIXES, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The postcode reduced to letters and digits, with `O` read as `0` — the legacy CRM
 * mixes the two, and a postcode typed with a letter O is the same address.
 */
export function normalizePostcode(value: string | null | undefined): string {
  return String(value ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/O/g, '0');
}

/** Lower-cased and stripped; `null`/blank becomes `''` so it never matches. */
export function normalizeEmail(value: string | null | undefined): string {
  return String(value ?? '').trim().toLowerCase();
}

/**
 * The digits of a phone number, or `''` when fewer than nine of them survive.
 *
 * Nine is the cut-off because a short fragment (an extension, a typo, `0121`) says
 * nothing: matching on it would pair unrelated customers by coincidence.
 */
export function normalizePhone(value: string | null | undefined): string {
  const digits = String(value ?? '').replace(/\D/g, '');
  return digits.length >= 9 ? digits : '';
}

/** Every comparable form of one customer, computed once. */
export function customerKeys(fields: DuplicateFields): CustomerKeys {
  return {
    nameKey: normalizeCompanyName(fields.name),
    postcodeKey: normalizePostcode(fields.postcode),
    emailKey: normalizeEmail(fields.email),
    phoneKey: normalizePhone(fields.phone),
  };
}

/**
 * The tier two customers belong in, or `null` when they share nothing.
 *
 * Order matters: an account with the same name, postcode and email is an A, not a B or
 * a D. Each branch is written so its condition can be read on its own.
 */
export function classifyPair(left: DuplicateFields, right: DuplicateFields): DuplicateVerdict | null {
  const leftKeys = customerKeys(left);
  const rightKeys = customerKeys(right);

  const sameName = leftKeys.nameKey !== '' && leftKeys.nameKey === rightKeys.nameKey;
  const samePostcode = leftKeys.postcodeKey !== '' && leftKeys.postcodeKey === rightKeys.postcodeKey;
  const postcodeMissing = leftKeys.postcodeKey === '' || rightKeys.postcodeKey === '';
  const sameEmail = leftKeys.emailKey !== '' && leftKeys.emailKey === rightKeys.emailKey;
  const samePhone = leftKeys.phoneKey !== '' && leftKeys.phoneKey === rightKeys.phoneKey;

  if (sameName && (samePostcode || postcodeMissing)) {
    return {
      tier: 'A',
      signals: samePostcode ? ['name', 'postcode'] : ['name', 'missing-postcode'],
    };
  }

  if (samePostcode && !sameName && (sameEmail || samePhone)) {
    const signals: DuplicateSignal[] = ['postcode'];
    if (sameEmail) signals.push('email');
    if (samePhone) signals.push('phone');
    return { tier: 'B', signals };
  }

  if (sameName) {
    // Both postcodes are present here (a missing one would have been an A) and differ.
    return { tier: 'C', signals: ['name'] };
  }

  if (sameEmail) return { tier: 'D', signals: ['email'] };
  if (samePhone) return { tier: 'E', signals: ['phone'] };

  return null;
}

/** Sort key for a name, falling back to the raw text for names that normalise to nothing. */
function sortName(row: DuplicateFields): string {
  return normalizeCompanyName(row.name) || String(row.name ?? '').trim().toLowerCase();
}

/**
 * Groups a list of customers into suspected duplicates.
 *
 * Rather than comparing every row with every other (4,700 customers is 11 million
 * pairs), candidates come from three indexes — same name, same email, same phone — and
 * each pair inside a bucket is classified once. Union-find then joins the chains, so a
 * group can be more than two accounts and a customer is never listed twice.
 *
 * Tier B falls out of the email and phone buckets: a same-postcode pair with a shared
 * email or phone is classified B there, before D or E ever applies.
 *
 * Groups are ordered by tier and then by name, and each gets an id (`A26`) that stays
 * put while the data does — the same id the duplicates table prints and the check
 * script lists, which is what makes their counts comparable.
 */
export function groupPossibleDuplicates<T extends DuplicateFields>(
  rows: readonly T[]
): DuplicateGrouping<T>[] {
  if (rows.length < 2) return [];

  const parent = Array.from({ length: rows.length }, (_, index) => index);

  const find = (start: number): number => {
    let root = start;
    while (parent[root] !== root) root = parent[root];
    // Path compression: the next lookup on any member of this chain is one step.
    let walk = start;
    while (parent[walk] !== walk) {
      const next = parent[walk];
      parent[walk] = root;
      walk = next;
    }
    return root;
  };

  const union = (left: number, right: number): void => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) parent[rightRoot] = leftRoot;
  };

  const byName = new Map<string, number[]>();
  const byEmail = new Map<string, number[]>();
  const byPhone = new Map<string, number[]>();

  const bucket = (map: Map<string, number[]>, key: string, index: number): void => {
    if (!key) return;
    const list = map.get(key);
    if (list) list.push(index);
    else map.set(key, [index]);
  };

  rows.forEach((row, index) => {
    const keys = customerKeys(row);
    bucket(byName, keys.nameKey, index);
    bucket(byEmail, keys.emailKey, index);
    bucket(byPhone, keys.phoneKey, index);
  });

  type Edge = { left: number; right: number; tier: DuplicateTier; signals: DuplicateSignal[] };

  const edges: Edge[] = [];
  const inspected = new Set<string>();

  const inspect = (map: Map<string, number[]>): void => {
    for (const indexes of map.values()) {
      for (let first = 0; first < indexes.length; first += 1) {
        for (let second = first + 1; second < indexes.length; second += 1) {
          const left = indexes[first];
          const right = indexes[second];
          // A pair can share a name *and* an email; classify it once, not once per index.
          const pairKey = left < right ? `${left}:${right}` : `${right}:${left}`;
          if (inspected.has(pairKey)) continue;
          inspected.add(pairKey);

          const verdict = classifyPair(rows[left], rows[right]);
          if (!verdict) continue;

          union(left, right);
          edges.push({ left, right, tier: verdict.tier, signals: verdict.signals });
        }
      }
    }
  };

  inspect(byName);
  inspect(byEmail);
  inspect(byPhone);

  const members = new Map<number, number[]>();
  rows.forEach((_, index) => {
    const root = find(index);
    const list = members.get(root);
    if (list) list.push(index);
    else members.set(root, [index]);
  });

  const verdicts = new Map<number, { tier: DuplicateTier; signals: Set<DuplicateSignal> }>();
  for (const edge of edges) {
    const root = find(edge.left);
    const current = verdicts.get(root);
    if (!current) {
      verdicts.set(root, { tier: edge.tier, signals: new Set(edge.signals) });
      continue;
    }
    if (TIER_RANK[edge.tier] < TIER_RANK[current.tier]) current.tier = edge.tier;
    for (const signal of edge.signals) current.signals.add(signal);
  }

  const groups: DuplicateGrouping<T>[] = [];

  for (const [root, indexes] of members) {
    if (indexes.length < 2) continue;
    const verdict = verdicts.get(root);
    if (!verdict) continue; // Unreachable: two members in one root were joined by an edge.

    const grouped = indexes
      .map((index) => rows[index])
      .sort((left, right) => sortName(left).localeCompare(sortName(right)));

    groups.push({
      id: '',
      tier: verdict.tier,
      signals: SIGNAL_ORDER.filter((signal) => verdict.signals.has(signal)),
      members: grouped,
    });
  }

  groups.sort((left, right) => {
    const byTier = TIER_RANK[left.tier] - TIER_RANK[right.tier];
    if (byTier !== 0) return byTier;
    const byName = sortName(left.members[0]).localeCompare(sortName(right.members[0]));
    return byName !== 0
      ? byName
      : String(left.members[0].name ?? '').localeCompare(String(right.members[0].name ?? ''));
  });

  const counters: Record<DuplicateTier, number> = { A: 0, B: 0, C: 0, D: 0, E: 0 };
  for (const group of groups) {
    counters[group.tier] += 1;
    group.id = `${group.tier}${counters[group.tier]}`;
  }

  return groups;
}

