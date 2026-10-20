import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { getCurrentUser } from '@/lib/auth/dal';
import { safeRedirectPath } from '@/lib/auth/session';

import { LoginForm } from './login-form';

export const metadata: Metadata = {
  title: 'Sign in',
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[]; notice?: string | string[] }>;
}) {
  // Already signed in? Skip the form (Proxy normally redirects first).
  if (await getCurrentUser()) redirect('/dashboard');

  const params = await searchParams;
  const rawNext = Array.isArray(params.next) ? params.next[0] : params.next;
  const nextPath = safeRedirectPath(rawNext ?? null);
  // `/api/auth/expired` clears a session the database no longer accepts and lands
  // here, so the user sees why they have to sign in again instead of a bare form.
  const notice = Array.isArray(params.notice) ? params.notice[0] : params.notice;

  return (
    <main className="flex flex-1 items-center justify-center bg-zinc-50 px-4 py-16 dark:bg-black">
      <div className="w-full max-w-sm rounded-2xl border border-zinc-200 bg-white p-8 shadow-sm dark:border-zinc-800 dark:bg-zinc-950">
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">Sign in</h1>
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
          Use the email address linked to your Curo account.
        </p>
        {notice === 'expired' ? (
          <p
            role="status"
            className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200"
          >
            Your session has expired. Please sign in again.
          </p>
        ) : null}
        <LoginForm nextPath={nextPath} />
      </div>
    </main>
  );
}
