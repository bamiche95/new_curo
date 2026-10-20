import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

import { safeRedirectPath, sessionCookieName } from '@/lib/auth/session';

/**
 * Clears a session cookie that the database no longer accepts — the user row is
 * gone, or `token_version` was bumped by a password change or "log out everywhere"
 * — and sends the browser to the login form.
 *
 * `verifySession()` cannot delete cookies while rendering (Server Components are
 * read-only), and redirecting to `/login` on its own is not enough: Proxy sees a
 * valid signature and bounces `/login` back to `/dashboard`, which redirects to
 * `/login` again, forever. This hop is what ends that loop.
 *
 * Kept public in `proxy.ts` on purpose: it must run exactly when the session is no
 * longer accepted.
 */
export async function GET(request: NextRequest) {
  const loginUrl = new URL('/login', request.url);
  loginUrl.searchParams.set('notice', 'expired');

  // Preserve the original destination when one was supplied.
  const requested = request.nextUrl.searchParams.get('next');
  if (requested) loginUrl.searchParams.set('next', safeRedirectPath(requested));

  const response = NextResponse.redirect(loginUrl);
  response.cookies.delete(sessionCookieName());

  return response;
}
