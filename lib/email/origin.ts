/**
 * The public address of this application, and whether Brevo could reach it.
 *
 * Two things are built from the origin and both are read by someone outside the
 * network: the webhook URL Brevo must POST to, and the unsubscribe link in a campaign
 * footer. Neither works if it says `http://127.0.0.1:3000`, which is exactly what the
 * `Host` header says once a reverse proxy has rewritten it.
 *
 * `APP_URL` is therefore the answer that is always right, and the request headers are
 * the fallback for a deployment that has not set it yet.
 *
 * `publicOriginProblem` asks the **real** question — can the internet resolve this
 * name? — rather than pattern-matching the host. A LAN-only deployment such as
 * `crm.recman.com` looks public (it has a dot, no private octets) and answers
 * `NXDOMAIN` from outside, so a check that only knows about `192.168.` happily
 * registers a webhook Brevo then fails to deliver, forever. A hostname that does not
 * resolve publicly is reported as such, and the CRM pulls its statistics from Brevo
 * instead (`lib/email/campaign-reconcile.ts`).
 */
import 'server-only';

import { Resolver } from 'node:dns/promises';

import { headers } from 'next/headers';

/** The route Brevo posts marketing events to. Registered against the origin. */
export const BREVO_WEBHOOK_PATH = '/api/webhooks/brevo';

function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '');
}

/**
 * This application's origin, without a trailing slash.
 *
 * `APP_URL` wins because a proxy rewrites `Host` to the loopback address, and an
 * unsubscribe link on that origin is a dead link for every recipient. Without it the
 * forwarding headers are used, and https is assumed for anything that is not a
 * loopback host: a public site reached over http is a misconfiguration, but guessing
 * https is the harmless direction to be wrong in.
 */
export async function requestOrigin(): Promise<string> {
  const configured = (process.env.APP_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? '').trim();
  if (configured) return stripTrailingSlashes(configured);

  const headerList = await headers();
  const host = headerList.get('x-forwarded-host') ?? headerList.get('host') ?? 'localhost:3001';
  const hostname = host.split(':')[0].toLowerCase();
  const isLoopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';

  const forwardedProto = headerList.get('x-forwarded-proto');
  const proto = forwardedProto ?? (isLoopback ? 'http' : 'https');

  return stripTrailingSlashes(`${proto}://${host}`);
}

/** The URL to register in Brevo, given an origin. */
export function brevoWebhookUrl(origin: string): string {
  return `${stripTrailingSlashes(origin)}${BREVO_WEBHOOK_PATH}`;
}

/** Anything that only exists inside a network, as a hostname. */
function isPrivateHostname(host: string): boolean {
  return (
    host === 'localhost' ||
    host === '::1' ||
    host === '127.0.0.1' ||
    host.endsWith('.local') ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^127\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^f[cd][0-9a-f]{2}:/i.test(host)
  );
}

/** The same question for an address a DNS lookup returned. */
function isPrivateAddress(address: string): boolean {
  const value = address.trim().toLowerCase();
  if (!value) return true;
  // IPv6 loopback / link-local / unique-local, in the forms `resolve6` returns.
  if (value === '::1' || value.startsWith('fe80:') || /^f[cd][0-9a-f]{2}:/.test(value)) return true;
  return isPrivateHostname(value);
}

/** Four seconds is longer than a public lookup needs and shorter than a page waits. */
const DNS_TIMEOUT_MS = 4_000;

/**
 * Whether the public DNS resolves `host` to an address on the internet.
 *
 * Three answers, and they mean different things:
 *
 * - `public` — an address outside every private range: Brevo can reach it.
 * - `private` — it resolves, but only to LAN addresses: Brevo cannot.
 * - `unresolvable` — no public record at all (this is `crm.recman.com`: NXDOMAIN
 *   outside the network, `192.168.1.98` inside it).
 *
 * A DNS failure other than "no such name" (a resolver that is down, a timeout) is
 * reported as `unresolvable` too: refusing to register a webhook that cannot be
 * proven reachable is the harmless direction to be wrong in.
 */
async function resolvePublicly(host: string): Promise<'public' | 'private' | 'unresolvable'> {
  const resolver = new Resolver({ timeout: DNS_TIMEOUT_MS, tries: 1 });

  const found: string[] = [];
  for (const lookup of [resolver.resolve4(host), resolver.resolve6(host)]) {
    try {
      found.push(...(await lookup));
    } catch {
      // One family failing says nothing about the other: a name with only AAAA
      // records answers `ENOTFOUND` for `resolve4`.
    }
  }

  if (found.length === 0) return 'unresolvable';
  return found.some((address) => !isPrivateAddress(address)) ? 'public' : 'private';
}

/**
 * Why Brevo could not deliver to this origin, or `null` when it can.
 *
 * Checked before registering rather than after: Brevo accepts the webhook and only
 * fails every delivery attempt, which from inside the CRM looks like a webhook that is
 * configured and producing nothing.
 *
 * Asynchronous because the last question — does this name exist on the internet — can
 * only be answered by a real lookup. Skipping it is what let `crm.recman.com` through:
 * it is a LAN-only name, `NXDOMAIN` from outside, so no Brevo retry could ever succeed.
 */
export async function publicOriginProblem(origin: string): Promise<string | null> {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return `"${origin}" is not a valid URL. Set APP_URL to this CRM's public address, for example https://crm.example.com.`;
  }

  const host = url.hostname.toLowerCase();

  if (isPrivateHostname(host)) {
    return `The webhook URL would be ${origin}, which Brevo cannot reach from the internet. Set APP_URL to this CRM's public address (for example https://crm.example.com) and restart, then try again.`;
  }

  if (url.protocol !== 'https:') {
    return `The webhook URL would be ${origin}. Brevo only posts to https, so set APP_URL to this CRM's public https address and restart, then try again.`;
  }

  const resolved = await resolvePublicly(host);
  if (resolved === 'unresolvable') {
    return `"${host}" does not resolve from the internet, so Brevo cannot reach ${origin} however often it retries. That is expected for a CRM on the office network: its campaign statistics are pulled from Brevo on a schedule instead of pushed by a webhook, so no webhook is needed — see Settings, Email and campaigns.`;
  }
  if (resolved === 'private') {
    return `"${host}" resolves only to addresses inside this network, so Brevo cannot reach ${origin}. Campaign statistics are pulled from Brevo on a schedule instead of pushed by a webhook, so no webhook is needed.`;
  }

  return null;
}

