'use client';

import { useActionState, useState, useTransition } from 'react';

import { Pill } from '@/components/badges';
import type { MailboxRow } from '@/lib/data/exchange-mailboxes';
import {
  checkMailboxAction,
  deleteMailboxAction,
  saveMailboxAction,
  type MailboxFormState,
} from '@/lib/exchange-actions';
import { formatDateTime } from '@/lib/format';

const initialState: MailboxFormState = {};

const inputClasses =
  'mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none transition focus:border-zinc-500 focus:ring-2 focus:ring-zinc-300 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50 dark:focus:ring-zinc-700';
const labelClasses = 'block text-sm font-medium text-zinc-700 dark:text-zinc-300';
const hintClasses = 'mt-1 text-xs text-zinc-500 dark:text-zinc-400';
const primaryButton =
  'rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-zinc-50 dark:text-zinc-900 dark:hover:bg-zinc-200';
const secondaryButton =
  'rounded-md border border-zinc-200 px-2 py-1 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-900';
const dangerButton =
  'rounded-md border border-red-200 px-2 py-1 text-xs font-medium text-red-700 transition hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950';

/**
 * The mailbox list and its add/edit form.
 *
 * A client component because every action here is a button whose outcome belongs beside
 * it: a check's answer is shown on the row it checked, not as a page-wide notice that
 * could belong to a different mailbox.
 */
export function MailboxManager({ mailboxes }: { mailboxes: MailboxRow[] }) {
  const [state, formAction, pending] = useActionState<MailboxFormState, FormData>(
    saveMailboxAction,
    initialState
  );
  const values = state.values;
  const editingId = values?.mailboxId ?? '';

  return (
    <div className="space-y-6">
      <section className="crm-panel rounded-xl border p-5">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
          {editingId ? 'Edit mailbox' : 'Add a mailbox'}
        </h2>

        <form action={formAction} className="mt-4 space-y-4">
          <input type="hidden" name="mailboxId" value={editingId} />

          {state.error ? (
            <p
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300"
            >
              {state.error}
            </p>
          ) : null}
          {state.success ? (
            <p
              role="status"
              className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
            >
              {state.success}
            </p>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className={labelClasses} htmlFor="name">
                Name
              </label>
              <input
                id="name"
                name="name"
                required
                defaultValue={values?.name ?? ''}
                placeholder="Sales inbox"
                className={inputClasses}
              />
            </div>

            <div>
              <label className={labelClasses} htmlFor="email">
                Mailbox address
              </label>
              <input
                id="email"
                name="email"
                type="email"
                required
                defaultValue={values?.email ?? ''}
                placeholder="sales@yourdomain.co.uk"
                className={inputClasses}
              />
            </div>

            <div>
              <label className={labelClasses} htmlFor="username">
                Username
              </label>
              <input
                id="username"
                name="username"
                required
                defaultValue={values?.username ?? ''}
                placeholder="DOMAIN\\svc-crm"
                className={inputClasses}
              />
            </div>

            <div>
              <label className={labelClasses} htmlFor="password">
                Password
              </label>
              <input
                id="password"
                name="password"
                type="password"
                autoComplete="new-password"
                placeholder={editingId ? 'Leave blank to keep the saved one' : ''}
                className={inputClasses}
              />
              <p className={hintClasses}>Encrypted before it is stored. Never shown again.</p>
            </div>

            <div className="sm:col-span-2">
              <label className={labelClasses} htmlFor="ewsUrl">
                EWS URL
              </label>
              <input
                id="ewsUrl"
                name="ewsUrl"
                type="url"
                required
                defaultValue={values?.ewsUrl ?? ''}
                placeholder="https://mail.yourdomain.co.uk/EWS/Exchange.asmx"
                className={inputClasses}
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-6 text-sm">
            <label className="flex items-center gap-2 text-zinc-700 dark:text-zinc-300">
              <input
                type="checkbox"
                name="verifyTls"
                defaultChecked={values ? values.verifyTls === 'on' : true}
                className="size-4 rounded border-zinc-300 dark:border-zinc-700"
              />
              Verify TLS
            </label>
            <label className="flex items-center gap-2 text-zinc-700 dark:text-zinc-300">
              <input
                type="checkbox"
                name="isActive"
                defaultChecked={values ? values.isActive === 'on' : true}
                className="size-4 rounded border-zinc-300 dark:border-zinc-700"
              />
              Active
            </label>
          </div>

          <button type="submit" disabled={pending} className={primaryButton}>
            {pending ? 'Saving…' : editingId ? 'Save mailbox' : 'Add mailbox'}
          </button>
        </form>
      </section>

      <MailboxList mailboxes={mailboxes} />
    </div>
  );
}

/**
 * The saved mailboxes, each with its own check and delete.
 *
 * Each row keeps its own message so a failure is attached to the mailbox it belongs to —
 * with several mailboxes, a page-level error would be genuinely ambiguous.
 */
function MailboxList({ mailboxes }: { mailboxes: MailboxRow[] }) {
  const [pending, startTransition] = useTransition();
  const [outcomes, setOutcomes] = useState<Record<string, { ok: boolean; message: string }>>({});

  if (mailboxes.length === 0) {
    return (
      <section className="crm-panel rounded-xl border px-5 py-6 text-sm text-zinc-500 dark:text-zinc-400">
        No mailboxes yet. Add one above and run the check: it proves the URL, the credentials and
        the Inbox before anything else is built on them.
      </section>
    );
  }

  return (
    <section className="crm-panel overflow-hidden rounded-xl border">
      <div className="crm-section-heading border-b px-5 py-3">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
          Saved mailboxes{' '}
          <span className="font-normal text-zinc-500 dark:text-zinc-400">({mailboxes.length})</span>
        </h2>
      </div>

      <ul className="divide-y divide-zinc-100 dark:divide-zinc-900">
        {mailboxes.map((mailbox) => {
          const outcome = outcomes[mailbox.id];
          return (
            <li key={mailbox.id} className="px-5 py-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-zinc-900 dark:text-zinc-50">
                    {mailbox.name} {mailbox.isActive ? null : <Pill>Inactive</Pill>}
                  </p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    {mailbox.email} · {mailbox.username} · {mailbox.passwordHint ?? 'no password'}
                  </p>
                  <p className="mt-0.5 break-all font-mono text-xs text-zinc-400 dark:text-zinc-500">
                    {mailbox.ewsUrl}
                  </p>
                </div>

                <div className="flex shrink-0 gap-2">
                  <button
                    type="button"
                    disabled={pending}
                    className={secondaryButton}
                    onClick={() =>
                      startTransition(async () => {
                        const result = await checkMailboxAction(mailbox.id);
                        setOutcomes((current) => ({ ...current, [mailbox.id]: result }));
                      })
                    }
                  >
                    Check
                  </button>
                  <button
                    type="button"
                    disabled={pending}
                    className={dangerButton}
                    onClick={() => {
                      if (!window.confirm(`Delete ${mailbox.name}? Its stored password goes too.`)) {
                        return;
                      }
                      startTransition(async () => {
                        const result = await deleteMailboxAction(mailbox.id);
                        if (!result.ok) {
                          setOutcomes((current) => ({
                            ...current,
                            [mailbox.id]: {
                              ok: false,
                              message: result.error ?? 'It was not deleted.',
                            },
                          }));
                        }
                      });
                    }}
                  >
                    Delete
                  </button>
                </div>
              </div>

              <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
                {mailbox.lastCheckedAt
                  ? `Last checked ${formatDateTime(mailbox.lastCheckedAt)}`
                  : 'Never checked'}
                {mailbox.lastCheckStatus ? (
                  <>
                    {' — '}
                    <span
                      className={
                        mailbox.lastCheckStatus === 'ok'
                          ? 'text-emerald-700 dark:text-emerald-300'
                          : 'text-red-700 dark:text-red-300'
                      }
                    >
                      {mailbox.lastCheckMessage}
                    </span>
                  </>
                ) : null}
              </p>

              {outcome ? (
                <p
                  role="status"
                  className={
                    outcome.ok
                      ? 'mt-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200'
                      : 'mt-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300'
                  }
                >
                  {outcome.message}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}


