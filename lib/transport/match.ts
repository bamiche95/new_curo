/**
 * Name/postcode normalisation shared by the CRM's transport matching and the transport
 * bridge.
 *
 * The rules themselves now live in `lib/customer-duplicates.ts`, where the duplicates
 * screen, the create form's live check and `npm run db:check-duplicates` use exactly the
 * same ones. This module keeps the names the bridge and the route handler already
 * import, so nothing on their side had to move — one rule, one place.
 *
 * The transport app itself (`D:\transport-app\src\lib\customer-match.ts`) still carries
 * its own copy: the two repositories cannot share a module, so the rules are duplicated
 * deliberately there and tested together by the bridge E2E checklist.
 */

import { normalizeCompanyName, normalizePostcode } from '@/lib/customer-duplicates';

export { normalizeCompanyName, normalizePostcode };

export function isExactCustomerMatch(
  left: { name: string; postcode: string | null },
  right: { name: string; postcode: string | null }
): boolean {
  const leftName = normalizeCompanyName(left.name);
  const rightName = normalizeCompanyName(right.name);
  const leftPostcode = normalizePostcode(left.postcode);
  const rightPostcode = normalizePostcode(right.postcode);

  if (!leftName || leftName !== rightName) return false;
  // No postcode on either side is a name-only match, which is intentionally not
  // treated as exact by the dedupe rules.
  return leftPostcode !== '' && leftPostcode === rightPostcode;
}

