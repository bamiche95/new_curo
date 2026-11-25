/**
 * Next.js 16 Proxy (the successor to `middleware.ts`).
 *
 * Performs an optimistic JWT check so unauthenticated visitors are redirected
 * before any route renders, and so `/api/*` returns JSON instead of HTML.
 * The authoritative check still happens in `lib/auth/dal.ts` (see the
 * Authentication guide: Proxy must not be your only line of defence).
 */
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

import {
  STALE_SESSION_CLEAR_PATH,
  safeRedirectPath,
  sessionCookieName,
  verifySessionToken,
} from '@/lib/auth/session';

/** Route prefixes reachable without a session. */
const PUBLIC_PAGE_PREFIXES = ['/login', '/unsubscribe'];
/**
 * Public pages that a signed-in visitor must still be able to open.
 *
 * The login page bounces a signed-in user to the dashboard, which is right. An
 * unsubscribe link is different: it is clicked from an email, and the person clicking
 * may well be signed in — sending them to the dashboard would silently ignore the one
 * thing they asked for.
 */
const SESSION_AGNOSTIC_PAGES = ['/unsubscribe'];
// Clearing a stale cookie has to work precisely when the session is *not* valid, and a
// provider's webhook and an unsubscribe link are by definition clicked from an email.
const PUBLIC_API_PREFIXES = [
  '/api/auth/login',
  '/api/internal',
  '/api/webhooks/brevo',
  // The mail sync route authenticates with `Authorization: Bearer $MAIL_SYNC_TOKEN`, because the
  // caller is Windows Task Scheduler and it has no cookie. Without this line the proxy would
  // answer its own 401 before the route's token check ever runs.
  '/api/mail/sync',
  // Pulling Brevo's campaign reports authenticates the same way, and for the same reason: the
  // caller is a scheduled task with no cookie, holding `EMAIL_STATS_SYNC_TOKEN` (or
  // `MAIL_SYNC_TOKEN`). Statistics travel this direction because the CRM is not reachable from
  // the internet, so there is no webhook delivery to accept instead.
  '/api/email/reconcile',
  // Attachments authenticate themselves, for the same reason: the pictures inside a message body
  // are drawn in a `sandbox=""` frame, whose requests are cross-site and carry no cookie, so
  // `lib/mail-inline` signs each of those URLs instead. The route checks that signature — or, for
  // a file somebody clicked, the session plus a mailbox they may open — and answers 401/403 on
  // its own. Without this line the proxy answered 401 before the token was ever looked at, and
  // every inline picture in a message body was a broken image.
  '/api/mail/attachments',
  STALE_SESSION_CLEAR_PATH,
];

function matchesPrefix(pathname: string, prefixes: string[]): boolean {
  return prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

export default async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const session = await verifySessionToken(request.cookies.get(sessionCookieName())?.value);
  const isAuthenticated = session !== null;

  // API routes: never redirect, answer with a 401 the caller can handle.
  if (pathname.startsWith('/api')) {
    if (matchesPrefix(pathname, PUBLIC_API_PREFIXES)) return NextResponse.next();
    if (!isAuthenticated) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return NextResponse.next();
  }

  const isPublicPage = matchesPrefix(pathname, PUBLIC_PAGE_PREFIXES);

  if (!isAuthenticated && !isPublicPage) {
    const loginUrl = new URL('/login', request.url);
    if (pathname !== '/') {
      loginUrl.searchParams.set('next', safeRedirectPath(`${pathname}${search}`));
    }
    return NextResponse.redirect(loginUrl);
  }

  if (isAuthenticated && isPublicPage && !matchesPrefix(pathname, SESSION_AGNOSTIC_PAGES)) {
    return NextResponse.redirect(new URL('/dashboard', request.url));
  }

  return NextResponse.next();
}

export const config = {
  // Run on everything except Next.js internals, the favicon and static assets.
  //
  // `webmanifest` is in the list because the manifest is public metadata about the application —
  // its name and its icons — and a `/manifest.webmanifest` that answered 307 to `/login` would make
  // the install prompt fail on the very page somebody installs from. `js` covers `/sw.js`, which a
  // browser fetches before there is any session at all.
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|avif|ico|css|js|map|txt|webmanifest|woff|woff2|ttf)$).*)',
  ],
};
