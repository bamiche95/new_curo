/**
 * The application's side of mail push: the pool, and the shapes a Route Handler wants.
 *
 * Everything that decides *who* to tell lives in `lib/mail-notify-core.ts`, because the listener is
 * a plain Node process and has to be able to import it. This file is the thin end that owns the one
 * thing the core deliberately does not: `getPool()`.
 *
 * The session is not checked here. Every caller is a Route Handler or a Server Action that has
 * already gone through `lib/auth/dal`, and a helper that quietly authenticated would make it easy to
 * forget which of the two checks is the real one.
 */
import 'server-only';

import { getPool } from '@/lib/db';
import {
  claimSubscription,
  listSubscriptions,
  notifyNewMail,
  removeSubscription,
  revokeSubscription,
  saveSubscription,
  vapidConfig,
  type NotifyDb,
  type NotifyResult,
  type SubscriptionRow,
} from '@/lib/mail-notify-core';

/** The pool, narrowed to the two things the core module needs from a connection. */
function db(): NotifyDb {
  return getPool() as unknown as NotifyDb;
}

/** Announce what just arrived in these mailboxes, and deliver whatever is waiting. */
export async function notifyMailboxes(mailboxIds: string[]): Promise<NotifyResult> {
  return notifyNewMail(db(), { mailboxIds });
}

/**
 * The public VAPID key the browser subscribes with, or `null` when push is not configured.
 *
 * Served at runtime rather than inlined as `NEXT_PUBLIC_…` during the build: rotating a key pair is
 * then an `.env` edit and a restart instead of a rebuild and a redeploy, which is the difference
 * between a five-minute fix and a maintenance window.
 */
export function mailPushKey(): { publicKey: string | null; enabled: boolean } {
  const config = vapidConfig();
  return { publicKey: config?.publicKey ?? null, enabled: config !== null };
}

export type SubscriptionBody = {
  endpoint: string;
  p256dh: string;
  auth: string;
};

/**
 * Reads `{ endpoint, keys: { p256dh, auth } }` — the shape `PushSubscription.toJSON()` produces —
 * and refuses anything a push service would not have issued.
 *
 * An HTTPS endpoint with a plausible length, and two base64url keys of a plausible length. This is
 * not a security boundary in the usual sense (the endpoint is the browser's own); it is what stops a
 * mistyped or truncated value becoming a row that fails on every send and looks like a broken push
 * service.
 */
export function subscriptionBody(value: unknown): SubscriptionBody | null {
  if (typeof value !== 'object' || value === null) return null;

  const record = value as Record<string, unknown>;
  const endpoint = typeof record.endpoint === 'string' ? record.endpoint.trim() : '';
  const keys = (typeof record.keys === 'object' && record.keys !== null ? record.keys : {}) as Record<
    string,
    unknown
  >;
  const p256dh = typeof keys.p256dh === 'string' ? keys.p256dh.trim() : '';
  const auth = typeof keys.auth === 'string' ? keys.auth.trim() : '';

  if (!endpoint.startsWith('https://') || endpoint.length > 500) return null;
  if (p256dh.length < 20 || p256dh.length > 255) return null;
  if (auth.length < 8 || auth.length > 64) return null;

  return { endpoint, p256dh, auth };
}

/** The endpoint alone, for a claim or an unsubscribe. */
export function endpointBody(value: unknown): { endpoint: string; enabled: boolean } | null {
  if (typeof value !== 'object' || value === null) return null;

  const record = value as Record<string, unknown>;
  const endpoint = typeof record.endpoint === 'string' ? record.endpoint.trim() : '';
  if (!endpoint.startsWith('https://') || endpoint.length > 500) return null;

  return { endpoint, enabled: record.enabled !== false };
}

export async function saveMailPushSubscription(
  input: { userId: string; body: SubscriptionBody; userAgent: string | null }
): Promise<void> {
  await saveSubscription(db(), {
    userId: input.userId,
    endpoint: input.body.endpoint,
    p256dh: input.body.p256dh,
    auth: input.body.auth,
    userAgent: input.userAgent,
  });
}

export async function claimMailPushSubscription(input: {
  userId: string;
  endpoint: string;
  enabled: boolean;
}): Promise<{ claimed: boolean; known: boolean }> {
  return claimSubscription(db(), input);
}

export async function removeMailPushSubscription(input: {
  userId: string;
  endpoint: string;
}): Promise<{ removed: boolean }> {
  return removeSubscription(db(), input);
}

/** Turning one browser off from `/account/alerts`, which names the row rather than the endpoint. */
export async function revokeMailPushSubscription(input: {
  userId: string;
  id: string;
}): Promise<{ removed: boolean }> {
  return revokeSubscription(db(), input);
}

export async function listMailPushSubscriptions(userId: string): Promise<SubscriptionRow[]> {
  return listSubscriptions(db(), userId);
}
