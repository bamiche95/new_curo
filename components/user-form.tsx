'use client';

import { useActionState, useEffect } from 'react';

import { createUserAction, updateUserAction, type UserFormState } from '@/lib/user-actions';

const initialState: UserFormState = {};

const labelClasses = 'block text-sm font-medium text-zinc-700 dark:text-zinc-300';
const hintClasses = 'mt-1 text-xs text-zinc-500 dark:text-zinc-400';
const inputClasses =
  'crm-input-control mt-1 w-full rounded-lg border px-3 py-2 text-sm outline-none transition';
const errorInputClasses = 'border-red-400 dark:border-red-700';

const NAME_PART_MAX_LENGTH = 80;
const EMAIL_MAX_LENGTH = 255;
/** Matches `varchar(120)` in `scripts/sql/019_user_job_title.sql`. */
const JOB_TITLE_MAX_LENGTH = 120;

/**
 * The values the form starts from. The password field is never pre-filled.
 *
 * The name is two fields rather than one because the company signature prints "first last": the
 * account's single `name` column is composed from them when the form is saved.
 */
export type UserFormValues = {
  firstName: string;
  lastName: string;
  email: string;
  jobTitle: string;
  isAdmin: boolean;
};

function getValue(
  name: 'firstName' | 'lastName' | 'email' | 'jobTitle',
  values: UserFormValues,
  state: UserFormState
): string {
  return state.values?.[name] ?? values[name] ?? '';
}

/**
 * Create/edit form for one account.
 *
 * One form serves both dialogs on the users screen, so the fields, the validation
 * feedback and the permission-dependent parts can never drift apart. The password
 * field always starts empty — and is never echoed back on a rejected submit — so
 * what an administrator types here stays a *temporary* password: the account is
 * flagged to choose its own at the next sign-in.
 *
 * The name is asked for in two parts because that is how the company email signature prints it —
 * first name, then surname — and the account's single `name` column is composed from them. The job
 * title sits under them in that same signature (`lib/mail-signature`), so it is filled in here
 * rather than in a signature per person; blank is allowed and leaves that line out.
 */
export function UserForm({
  mode,
  userId,
  values,
  onSuccess,
  onCancel,
}: {
  mode: 'create' | 'edit';
  userId?: string;
  values: UserFormValues;
  /** Called once a save succeeded — the dialog closes itself with this. */
  onSuccess: () => void;
  /** The dialog's Cancel button. */
  onCancel: () => void;
}) {
  const formAction = mode === 'create' ? createUserAction : updateUserAction;
  const [state, action, pending] = useActionState<UserFormState, FormData>(formAction, initialState);

  // A cleared checkbox submits nothing at all, so the echo-back is 'on' or ''.
  const adminChecked = state.values ? state.values.isAdmin === 'on' : values.isAdmin;

  // A successful save is the dialog's cue to close; the list behind it has already
  // been refreshed by the action's revalidation.
  useEffect(() => {
    if (state.success) onSuccess();
  }, [state.success, onSuccess]);

  return (
    <form action={action} className="space-y-6">
      {userId ? <input type="hidden" name="userId" value={userId} /> : null}

      {state.error ? (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300"
        >
          {state.error}
        </p>
      ) : null}

      <section className="crm-form-section border-l-2 p-5">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Account</h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <label className={labelClasses} htmlFor="firstName">
              First name
              <span className="text-red-600 dark:text-red-400"> *</span>
            </label>
            <input
              id="firstName"
              name="firstName"
              type="text"
              defaultValue={getValue('firstName', values, state)}
              maxLength={NAME_PART_MAX_LENGTH}
              required
              autoComplete="given-name"
              aria-invalid={state.field === 'firstName' || undefined}
              className={`${inputClasses} ${state.field === 'firstName' ? errorInputClasses : ''}`}
            />
            <p className={hintClasses}>
              Their signature prints the first name and surname together, in that order.
            </p>
          </div>

          <div>
            <label className={labelClasses} htmlFor="lastName">
              Last name
            </label>
            <input
              id="lastName"
              name="lastName"
              type="text"
              defaultValue={getValue('lastName', values, state)}
              maxLength={NAME_PART_MAX_LENGTH}
              autoComplete="family-name"
              aria-invalid={state.field === 'lastName' || undefined}
              className={`${inputClasses} ${state.field === 'lastName' ? errorInputClasses : ''}`}
            />
            <p className={hintClasses}>
              Optional — with no surname their signature prints the first name alone.
            </p>
          </div>

          <div>
            <label className={labelClasses} htmlFor="email">
              Email
              <span className="text-red-600 dark:text-red-400"> *</span>
            </label>
            <input
              id="email"
              name="email"
              type="email"
              defaultValue={getValue('email', values, state)}
              maxLength={EMAIL_MAX_LENGTH}
              required
              autoComplete="off"
              aria-invalid={state.field === 'email' || undefined}
              className={`${inputClasses} ${state.field === 'email' ? errorInputClasses : ''}`}
            />
            <p className={hintClasses}>This is the address they sign in with.</p>
          </div>

          <div>
            <label className={labelClasses} htmlFor="jobTitle">
              Job title
            </label>
            <input
              id="jobTitle"
              name="jobTitle"
              type="text"
              defaultValue={getValue('jobTitle', values, state)}
              maxLength={JOB_TITLE_MAX_LENGTH}
              aria-invalid={state.field === 'jobTitle' || undefined}
              className={`${inputClasses} ${state.field === 'jobTitle' ? errorInputClasses : ''}`}
            />
            <p className={hintClasses}>
              Printed under their name in the company email signature. Leave it blank and that line
              is left out.
            </p>
          </div>

          <div className="sm:col-span-2">
            <div className="flex items-start gap-2">
              <input
                id="isAdmin"
                name="isAdmin"
                type="checkbox"
                defaultChecked={adminChecked}
                className="mt-0.5 h-4 w-4 rounded border-zinc-300 dark:border-zinc-700"
              />
              <label className={labelClasses} htmlFor="isAdmin">
                Administrator
              </label>
            </div>
            <p className={`${hintClasses} ml-6`}>
              Administrators can restore or permanently delete customers, and manage the settings lists.
            </p>
          </div>

          <div className="sm:col-span-2">
            <label className={labelClasses} htmlFor="password">
              {mode === 'create' ? 'Temporary password' : 'New temporary password'}
            </label>
            <input
              id="password"
              name="password"
              type="password"
              autoComplete="new-password"
              aria-invalid={state.field === 'password' || undefined}
              className={`${inputClasses} ${state.field === 'password' ? errorInputClasses : ''}`}
            />
            <p className={hintClasses}>
              {mode === 'create'
                ? 'Optional. At least 8 characters with a letter and a number — they are asked to choose their own at the next sign-in.'
                : 'Leave blank to keep the current password. Setting one signs them out everywhere and forces a change at the next sign-in.'}
            </p>
          </div>
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={pending}
          className="crm-primary-button rounded-lg px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60"
        >
          {pending ? 'Saving…' : mode === 'create' ? 'Add user' : 'Save changes'}
        </button>
        <button type="button" onClick={onCancel} className="crm-secondary-button rounded-lg border px-4 py-2 text-sm font-medium transition">
          Cancel
        </button>
      </div>
    </form>
  );
}