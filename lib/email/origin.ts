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
 */
import 'server-only';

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

/**
 * Why Brevo could not deliver to this origin, or `null` when it can.
 *
 * Checked before registering rather than after: Brevo accepts the webhook and only
 * fails every delivery attempt, which from inside the CRM looks like a webhook that is
 * configured and producing nothing.
 */
export function publicOriginProblem(origin: string): string | null {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return `"${origin}" is not a valid URL. Set APP_URL to this CRM's public address, for example https://crm.example.com.`;
  }

  const host = url.hostname.toLowerCase();
  const isPrivate =
    host === 'localhost' ||
    host === '::1' ||
    host === '127.0.0.1' ||
    host.endsWith('.local') ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^127\./.test(host);

  if (isPrivate) {
    return `The webhook URL would be ${origin}, which Brevo cannot reach from the internet. Set APP_URL to this CRM's public address (for example https://crm.example.com) and restart, then try again.`;
  }

  if (url.protocol !== 'https:') {
    return `The webhook URL would be ${origin}. Brevo only posts to https, so set APP_URL to this CRM's public https address and restart, then try again.`;
  }

  return null;
}
