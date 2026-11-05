'use client';

import { useActionState } from 'react';

import { unsubscribeAction, type UnsubscribeState } from './actions';

const initialState: UnsubscribeState = {};

const inputClasses =
  'mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none transition focus:border-zinc-500 focus:ring-2 focus:ring-zinc-300 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50 dark:focus:ring-zinc-700';
const labelClasses = 'block text-sm font-medium text-zinc-700 dark:text-zinc-300';

/**
 * The confirm step.
 *
 * The address arrives prefilled from the campaign's footer — `?e=` filled in by the
 * provider's merge tag — and stays editable, so a forwarded copy (which carries the
 * original recipient's address) can still be acted on by whoever actually reads it.
 */
export function UnsubscribeForm({ email }: { email: string }) {
  const [state, formAction, pending] = useActionState<UnsubscribeState, FormData>(
    unsubscribeAction,
    initialState
  );

  if (state.status === 'done') {
    return (
      <p
        role="status"
        className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
      >
        {state.email} has been unsubscribed. You will not receive further marketing email from us.
      </p>
    );
  }

  return (
    <form action={formAction} className="mt-6 space-y-4">
      {state.error ? (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300"
        >
          {state.error}
        </p>
      ) : null}

      <div>
        <label className={labelClasses} htmlFor="email">
          Email address
        </label>
        <input
          id="email"
          name="email"
          type="email"
          required
          autoComplete="email"
          defaultValue={state.email ?? email}
          placeholder="you@example.com"
          className={inputClasses}
        />
      </div>

      <button
        type="submit"
        disabled={pending}
        className="w-full rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-zinc-50 dark:text-zinc-900 dark:hover:bg-zinc-200"
      >
        {pending ? 'Unsubscribing…' : 'Unsubscribe me'}
      </button>
    </form>
  );
}
