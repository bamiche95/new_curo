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
import {
  DEFAULT_IMAP_PORT,
  DEFAULT_IMAP_SECURE,
  DEFAULT_MAIL_HOST,
  DEFAULT_SMTP_PORT,
  DEFAULT_SMTP_SECURE,
  DEFAULT_VERIFY_TLS,
} from '@/lib/exchange/mail-ports';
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
const cancelButton =
  'rounded-lg border border-zinc-200 px-4 py-2 text-sm font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-900';

/** Everything the form shows, in one object, so it can be replaced whole. */
type Draft = {
  mailboxId: string;
  name: string;
  email: string;
  username: string;
  imapHost: string;
  imapPort: string;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: string;
  smtpSecure: boolean;
  verifyTls: boolean;
  isActive: boolean;
};

/**
 * What a new mailbox opens with.
 *
 * Host, ports and both TLS switches come from `mail-ports.ts` rather than being typed here,
 * because the only combination that works from the CRM server is 143 and 2525 with the
 * switches off - and 143 with the switch on cannot even be saved. The certificate is left
 * unverified for the same reason: 2525 carries a self-signed one.
 */
const blankDraft: Draft = {
  mailboxId: '',
  name: '',
  email: '',
  username: '',
  imapHost: DEFAULT_MAIL_HOST,
  imapPort: String(DEFAULT_IMAP_PORT),
  imapSecure: DEFAULT_IMAP_SECURE,
  smtpHost: DEFAULT_MAIL_HOST,
  smtpPort: String(DEFAULT_SMTP_PORT),
  smtpSecure: DEFAULT_SMTP_SECURE,
  verifyTls: DEFAULT_VERIFY_TLS,
  isActive: true,
};

/** The host inside a stored EWS URL, so switching the old row over needs nothing retyped. */
function hostFromUrl(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

function draftFromRow(mailbox: MailboxRow): Draft {
  return {
    mailboxId: mailbox.id,
    name: mailbox.name,
    email: mailbox.email,
    username: mailbox.username,
    imapHost: mailbox.imapHost ?? hostFromUrl(mailbox.ewsUrl),
    imapPort: String(mailbox.imapPort),
    imapSecure: mailbox.imapSecure,
    smtpHost: mailbox.smtpHost ?? '',
    smtpPort: String(mailbox.smtpPort),
    smtpSecure: mailbox.smtpSecure,
    verifyTls: mailbox.verifyTls,
    isActive: mailbox.isActive,
  };
}

/** What was submitted, after the server refused it — so nothing typed is lost. */
function draftFromSubmitted(values: Record<string, string>): Draft {
  return {
    mailboxId: values.mailboxId ?? '',
    name: values.name ?? '',
    email: values.email ?? '',
    username: values.username ?? '',
    imapHost: values.imapHost ?? '',
    imapPort: values.imapPort || String(DEFAULT_IMAP_PORT),
    imapSecure: values.imapSecure === 'on',
    smtpHost: values.smtpHost ?? '',
    smtpPort: values.smtpPort || String(DEFAULT_SMTP_PORT),
    smtpSecure: values.smtpSecure === 'on',
    verifyTls: values.verifyTls === 'on',
    isActive: values.isActive === 'on',
  };
}

/**
 * The mailbox list and its add/edit form.
 *
 * A client component because every action here is a button whose outcome belongs beside it: a
 * check's answer is shown on the row it checked, not as a page-wide notice that could belong
 * to a different mailbox — and because opening a row for editing is purely local.
 */
export function MailboxManager({ mailboxes }: { mailboxes: MailboxRow[] }) {
  /**
   * The row the form is editing, or `null` for a new mailbox.
   *
   * `version` is what makes clicking Edit on the row already open reload it: the form is
   * remounted when this changes, and a remount is the only way to reset an uncontrolled input.
   */
  const [editing, setEditing] = useState<{ mailbox: MailboxRow; version: number } | null>(null);

  return (
    <div className="space-y-6">
      <MailboxForm
        key={editing ? `${editing.mailbox.id}-${editing.version}` : 'new'}
        mailbox={editing?.mailbox ?? null}
        onCancel={() => setEditing(null)}
      />

      <MailboxList
        mailboxes={mailboxes}
        onEdit={(mailbox) =>
          setEditing((current) => ({ mailbox, version: (current?.version ?? 0) + 1 }))
        }
      />
    </div>
  );
}

/**
 * The form itself, keyed by `MailboxManager` so each edit session starts with a clean action
 * state — no message from the previous save, and the row's own values in the inputs.
 */
function MailboxForm({ mailbox, onCancel }: { mailbox: MailboxRow | null; onCancel: () => void }) {
  const [state, formAction, pending] = useActionState<MailboxFormState, FormData>(
    saveMailboxAction,
    initialState
  );

  /**
   * What the inputs show: what the server refused (so nothing typed is lost), or — on a fresh
   * form — the row being edited, or nothing at all. `formKey` is what makes a refused save
   * visible: the inputs are uncontrolled, so only a remount puts values in them.
   */
  const values = state.values
    ? draftFromSubmitted(state.values)
    : mailbox
      ? draftFromRow(mailbox)
      : blankDraft;
  const formKey = state.values ? JSON.stringify(state.values) : 'defaults';
  const editingId = values.mailboxId;
  const converting = mailbox?.protocol === 'ews';

  return (
    <section className="crm-panel rounded-xl border p-5">
      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
        {editingId
          ? converting
            ? 'Switch this mailbox to IMAP'
            : 'Edit mailbox'
          : 'Add a mailbox'}
      </h2>
      {converting ? (
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          This mailbox was saved with an EWS endpoint. Its server name is filled in below —
          saving stores it as IMAP, and the check stops using SOAP.
        </p>
      ) : null}

      {/* `formKey` is what puts the refused values (or the opened row's values) into the
          inputs: they are uncontrolled, so only a remount changes what they show. */}
      <form key={formKey} action={formAction} className="mt-4 space-y-4">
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
              defaultValue={values.name}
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
              defaultValue={values.email}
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
              defaultValue={values.username}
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
        </div>

        <fieldset className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
          <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
            Incoming · IMAP
          </legend>

          <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
            <div>
              <label className={labelClasses} htmlFor="imapHost">
                Server
              </label>
              <input
                id="imapHost"
                name="imapHost"
                required
                defaultValue={values.imapHost}
                placeholder="mail.yourdomain.co.uk"
                className={inputClasses}
              />
              <p className={hintClasses}>
                The host name only — no <code>https://</code> and no <code>/EWS/…</code>.
              </p>
            </div>

            <div>
              <label className={labelClasses} htmlFor="imapPort">
                Port
              </label>
              <input
                id="imapPort"
                name="imapPort"
                type="number"
                min={1}
                max={65535}
                required
                defaultValue={values.imapPort}
                className={inputClasses}
              />
            </div>
          </div>

          <label className="mt-3 flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
            <input
              type="checkbox"
              name="imapSecure"
              defaultChecked={values.imapSecure}
              className="size-4 rounded border-zinc-300 dark:border-zinc-700"
            />
            TLS from the first byte
          </label>
          <p className={hintClasses}>
            143 starts plain and upgrades itself with STARTTLS, which is what this Exchange
            answers — leave this unticked. Tick it only for a port that speaks TLS from the
            first byte (993).
          </p>
        </fieldset>

        <fieldset className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
          <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
            Outgoing · SMTP
          </legend>
          <p className={hintClasses}>
            Stored now, used when the CRM starts sending. Leave the server blank to reuse the
            IMAP one — one Exchange box answers both.
          </p>

          <div className="mt-3 grid gap-4 sm:grid-cols-[1fr_8rem]">
            <div>
              <label className={labelClasses} htmlFor="smtpHost">
                Server
              </label>
              <input
                id="smtpHost"
                name="smtpHost"
                defaultValue={values.smtpHost}
                placeholder="mail.yourdomain.co.uk"
                className={inputClasses}
              />
            </div>

            <div>
              <label className={labelClasses} htmlFor="smtpPort">
                Port
              </label>
              <input
                id="smtpPort"
                name="smtpPort"
                type="number"
                min={1}
                max={65535}
                defaultValue={values.smtpPort}
                className={inputClasses}
              />
            </div>
          </div>

          <label className="mt-3 flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
            <input
              type="checkbox"
              name="smtpSecure"
              defaultChecked={values.smtpSecure}
              className="size-4 rounded border-zinc-300 dark:border-zinc-700"
            />
            TLS from the first byte
          </label>
          <p className={hintClasses}>
            2525 starts plain and upgrades with STARTTLS, so leave this unticked and keep the
            port at 2525. 587 is answered by a mail server that refuses the upgrade, so sending
            there fails even though the settings look right.
          </p>
        </fieldset>

        <div className="flex flex-wrap gap-6 text-sm">
          <label className="flex items-center gap-2 text-zinc-700 dark:text-zinc-300">
            <input
              type="checkbox"
              name="verifyTls"
              defaultChecked={values.verifyTls}
              className="size-4 rounded border-zinc-300 dark:border-zinc-700"
            />
            Verify the certificate
          </label>
          <label className="flex items-center gap-2 text-zinc-700 dark:text-zinc-300">
            <input
              type="checkbox"
              name="isActive"
              defaultChecked={values.isActive}
              className="size-4 rounded border-zinc-300 dark:border-zinc-700"
            />
            Active
          </label>
        </div>
        <p className={hintClasses}>
          The certificate is left unverified because port 2525 presents a self-signed one. Ticking
          it makes every send fail with a certificate error, so only tick it once IT has given this
          server a trusted route.
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" disabled={pending} className={primaryButton}>
            {pending ? 'Saving…' : editingId ? 'Save mailbox' : 'Add mailbox'}
          </button>
          {editingId ? (
            <button type="button" onClick={onCancel} className={cancelButton}>
              Cancel
            </button>
          ) : null}
        </div>
      </form>
    </section>
  );
}

/**
 * The saved mailboxes, each with its own check, edit and delete.
 *
 * Each row keeps its own message so a failure is attached to the mailbox it belongs to —
 * with several mailboxes, a page-level error would be genuinely ambiguous.
 */
function MailboxList({
  mailboxes,
  onEdit,
}: {
  mailboxes: MailboxRow[];
  onEdit: (mailbox: MailboxRow) => void;
}) {
  const [pending, startTransition] = useTransition();
  const [outcomes, setOutcomes] = useState<Record<string, { ok: boolean; message: string }>>({});

  if (mailboxes.length === 0) {
    return (
      <section className="crm-panel rounded-xl border px-5 py-6 text-sm text-zinc-500 dark:text-zinc-400">
        No mailboxes yet. Add one above and run the check: it signs in over IMAP, lists the
        folders and names the Sent folder, so the server and the credentials are proven before
        anything else is built on them.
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
          // Everything saved before IMAP is EWS. Those rows still check over SOAP and get one
          // button instead of Edit: switching them over is the only edit they need.
          const legacy = mailbox.protocol === 'ews';
          return (
            <li key={mailbox.id} className="px-5 py-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-zinc-900 dark:text-zinc-50">
                    {mailbox.name} {mailbox.isActive ? null : <Pill>Inactive</Pill>}{' '}
                    {legacy ? <Pill tone="warning">Legacy EWS</Pill> : null}
                  </p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    {mailbox.email} · {mailbox.username} · {mailbox.passwordHint ?? 'no password'}
                  </p>
                  <p className="mt-0.5 break-all font-mono text-xs text-zinc-400 dark:text-zinc-500">
                    {legacy
                      ? mailbox.ewsUrl
                      : `${mailbox.imapSecure ? 'imaps' : 'imap'}://${mailbox.imapHost ?? '—'}:${mailbox.imapPort}`}
                    {legacy || !mailbox.sentFolder ? null : ` · sent → ${mailbox.sentFolder}`}
                    {legacy || !mailbox.smtpHost
                      ? null
                      : ` · smtp → ${mailbox.smtpHost}:${mailbox.smtpPort}`}
                  </p>
                  {legacy ? (
                    <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                      Saved before IMAP, so the check still speaks SOAP. Switching it over reads
                      this mailbox the same way as the rest.
                    </p>
                  ) : null}
                </div>

                <div className="flex shrink-0 gap-2">
                  <button
                    type="button"
                    disabled={pending}
                    className={secondaryButton}
                    onClick={() => onEdit(mailbox)}
                  >
                    {legacy ? 'Switch to IMAP' : 'Edit'}
                  </button>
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


