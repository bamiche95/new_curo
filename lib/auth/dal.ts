/**
 * Data Access Layer: the authoritative authentication check.
 *
 * `proxy.ts` only performs an optimistic check for fast redirects. Every page,
 * Server Action and Route Handler must go through this module as well, so that
 * data is never served on the strength of Proxy alone.
 */
import 'server-only';

import { cache } from 'react';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';

import { STALE_SESSION_CLEAR_PATH, sessionCookieName, verifySessionToken } from '@/lib/auth/session';
import { queryOne } from '@/lib/db';

export type AuthUser = {
  id: string;
  /** `users.name`: the first name and surname joined, as every screen shows them in one cell. */
  name: string;
  /** `users.first_name`; empty when nobody has written one. What the signature's name line starts with. */
  firstName: string;
  /** `users.last_name`; empty when nobody has written one — the signature prints the first name alone. */
  lastName: string;
  email: string;
  /**
   * What their email signature says under their name (`users.job_title`), or null when nobody has
   * filled it in. Filled into the company signature template when a message is written
   * (`lib/mail-signature`), and `null` leaves that line out rather than blank.
   */
  jobTitle: string | null;
  mustChangePassword: boolean;
  /** Gate for the destructive screens (Archived customers: restore / permanent delete). */
  isAdmin: boolean;
  /**
   * The open default: see every customer, contact and quote. An administrator can
   * narrow one account from `/settings/access`, and `lib/customer-scope.ts` is the one
   * place that becomes SQL. Read from the row on every request, so a change applies
   * without a new sign-in.
   */
  canViewAllCustomers: boolean;
};

type UserAuthRow = {
  id: string;
  name: string;
  first_name: string | null;
  last_name: string | null;
  email: string;
  job_title: string | null;
  must_change_password: number;
  token_version: number;
  is_admin: number;
  can_view_all_customers: number;
};

/**
 * Resolves the signed-in user from the session cookie, or `null`.
 * Memoised per React render pass, so multiple components can call it freely.
 */
export const getCurrentUser = cache(async (): Promise<AuthUser | null> => {
  const cookieStore = await cookies();
  const session = await verifySessionToken(cookieStore.get(sessionCookieName())?.value);
  if (!session) return null;

  const user = await queryOne<UserAuthRow>(
    `SELECT id, name, first_name, last_name, email, job_title, must_change_password, token_version,
            is_admin, can_view_all_customers
       FROM users
      WHERE id = ?
      LIMIT 1`,
    [session.userId]
  );

  // A missing row, or a token issued before the last password change /
  // "log out everywhere", means the session is no longer valid.
  if (!user || user.token_version !== session.tokenVersion) return null;

  return {
    id: user.id,
    name: user.name,
    firstName: user.first_name?.trim() ?? '',
    lastName: user.last_name?.trim() ?? '',
    email: user.email,
    jobTitle: user.job_title?.trim() || null,
    mustChangePassword: Boolean(user.must_change_password),
    isAdmin: Boolean(user.is_admin),
    canViewAllCustomers: Boolean(user.can_view_all_customers),
  };
});

/** Use inside protected pages/layouts: redirects to the login page when signed out. */
export async function verifySession(): Promise<AuthUser> {
  const user = await getCurrentUser();
  if (user) return user;

  // A token can be cryptographically valid and still be rejected here: the row is
  // gone, or `token_version` was bumped by a password change / "log out everywhere".
  // Proxy only checks the signature, so redirecting straight to /login bounced the
  // browser back to /dashboard, which redirected here again — an endless loop that
  // made the app unreachable for any browser still holding the old cookie. Clearing
  // it first breaks the loop; the login form then renders normally.
  const cookieStore = await cookies();
  if (cookieStore.has(sessionCookieName())) redirect(STALE_SESSION_CLEAR_PATH);

  redirect('/login');
}

/**
 * Use inside administrator-only pages: 404s for everyone else, so the screen is
 * invisible rather than a dead end. Server Actions call `verifySession()` and
 * check `isAdmin` themselves, because a 404 cannot stop a direct POST.
 */
export async function verifyAdminPage(): Promise<AuthUser> {
  const user = await verifySession();
  if (!user.isAdmin) notFound();
  return user;
}
