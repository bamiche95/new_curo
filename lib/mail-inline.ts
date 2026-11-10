/**
 * Inline images: the URL the reading pane points at, and the proof that minting it was allowed.
 *
 * A message body is rendered inside `sandbox=""`, which gives the document an opaque origin — so
 * every request it makes for an image is cross-site, and the session cookie (`HttpOnly`,
 * `SameSite=Lax`, see `lib/auth/session.ts`) is deliberately not attached to those. The bytes of
 * an inline image are still not public, so the link carries its own proof instead: an HMAC over
 * the attachment id and an expiry, keyed with the same secret that signs sessions.
 *
 * What the token is worth, stated plainly: it grants read access to one attachment's bytes until
 * it expires, to anyone who holds the URL. It is minted only while rendering a message a
 * signed-in person was already allowed to open, it never appears in a log the app writes, and
 * rotating `JWT_SECRET` invalidates every one of them.
 */
import 'server-only';

import { createHmac, timingSafeEqual } from 'node:crypto';

import { jwtSigningKey } from '@/lib/env';

/**
 * How long a link stays good. Six hours is a working day's worth of reading and re-reading an
 * open message without re-minting anything; the page mints fresh URLs on every render anyway.
 */
const TOKEN_TTL_SECONDS = 6 * 60 * 60;

function signature(attachmentId: string, expires: number): string {
  return createHmac('sha256', jwtSigningKey())
    .update(`${attachmentId}.${expires}`)
    .digest('base64url');
}

/** The URL an `<img src>` inside a message body is rewritten to. */
export function inlineAttachmentUrl(attachmentId: string): string {
  const expires = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;
  const token = signature(attachmentId, expires);
  return `/api/mail/attachments/${encodeURIComponent(attachmentId)}?inline=1&expires=${expires}&token=${token}`;
}

/**
 * The attachment id inside a URL `inlineAttachmentUrl` minted, or null for anything else.
 *
 * The inverse is needed at send time: the compose window shows a quoted picture through this
 * route, and the copy that goes out has to carry the bytes as a part rather than the link. The
 * token is deliberately not checked here — it proves read access for a browser, while the action
 * that calls this also checks the part belongs to the message being answered, which is the fact
 * that matters when bytes are about to leave the building.
 */
export function inlineAttachmentIdOf(url: string): string | null {
  const match = /\/api\/mail\/attachments\/([^/?#]+)/i.exec(url);
  if (!match) return null;

  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/** Whether a URL presented to the attachment route may skip the cookie check. */
export function inlineTokenIsValid(input: {
  attachmentId: string;
  expires: string | null;
  token: string | null;
}): boolean {
  const expires = Number(input.expires);
  if (!input.token || !Number.isFinite(expires) || expires <= 0) return false;
  if (expires * 1000 < Date.now()) return false;

  const expected = signature(input.attachmentId, expires);
  const presented = input.token;

  // Length first: `timingSafeEqual` throws on a mismatch, and a wrong length is a wrong token.
  if (expected.length !== presented.length) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(presented));
}
