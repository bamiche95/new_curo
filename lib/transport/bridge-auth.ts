import { createHash, timingSafeEqual } from 'crypto';

const HEADER = 'x-crm-bridge-secret';

/**
 * Authenticates a bridge call from the transport app.
 *
 * Missing configuration fails closed (503), so an unset secret can never turn the
 * internal endpoint into an open customer-creation API. Both sides hash the value
 * first, so a wrong secret of any length is compared in constant time.
 */
export function isAuthorizedCrmBridgeRequest(request: Request): boolean {
  const expected = process.env.TRANSPORT_BRIDGE_SECRET?.trim() ?? '';
  if (!expected) return false;

  const provided = request.headers.get(HEADER)?.trim() ?? '';
  const expectedDigest = createHash('sha256').update(expected).digest();
  const providedDigest = createHash('sha256').update(provided).digest();
  return timingSafeEqual(expectedDigest, providedDigest);
}

export function crmBridgeIsConfigured(): boolean {
  return Boolean(process.env.TRANSPORT_BRIDGE_SECRET?.trim());
}

export const CRM_BRIDGE_SECRET_HEADER = HEADER;
