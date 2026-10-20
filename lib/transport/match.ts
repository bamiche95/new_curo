/**
 * Name/postcode normalisation shared by the CRM's transport matching and the
 * transport bridge. Kept dependency-free so it can be imported from route handlers
 * and from the browser-safe job tab types.
 *
 * This mirrors `D:\transport-app\src\lib\customer-match.ts`; the two apps cannot share
 * a module across repositories, so the rules are duplicated deliberately and tested
 * together by the bridge E2E checklist.
 */

const LEGAL_SUFFIXES = /\b(ltd|limited|plc|llp|co|company)\b/g;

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

export function normalizePostcode(value: string | null | undefined): string {
  return String(value ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/O/g, '0');
}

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
