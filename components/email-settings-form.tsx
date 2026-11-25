'use client';

import { useActionState, useState, useTransition } from 'react';

import type { EmailProviderSettings } from '@/lib/data/email-settings';
import {
  checkEmailConnectionAction,
  registerBrevoWebhookAction,
  saveEmailSettingsAction,
  sendTestEmailAction,
  type ConnectionCheckResult,
  type EmailSettingsFormState,
  type RegisterWebhookResult,
} from '@/lib/email-actions';

const initialState: EmailSettingsFormState = {};

const inputClasses =
  'mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none transition focus:border-zinc-500 focus:ring-2 focus:ring-zinc-300 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50 dark:focus:ring-zinc-700';
const labelClasses = 'block text-sm font-medium text-zinc-700 dark:text-zinc-300';
const hintClasses = 'mt-1 text-xs text-zinc-500 dark:text-zinc-400';
const primaryButton =
  'rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-zinc-50 dark:text-zinc-900 dark:hover:bg-zinc-200';
const secondaryButton =
  'rounded-lg border border-zinc-200 bg-white px-4 py-2 text-sm font-medium text-zinc-700 transition hover:border-zinc-300 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:border-zinc-700';

/**
 * The connection form.
 *
 * Secrets are write-only: an existing key is described as `••••abcd`, and an empty box
 * means "leave it alone". That is why saving the sender address can never wipe the API
 * key — the action only writes a secret field when the field actually arrived.
 */
export function EmailSettingsForm({ settings }: { settings: EmailProviderSettings }) {
  const [state, formAction, pending] = useActionState<EmailSettingsFormState, FormData>(
    saveEmailSettingsAction,
    initialState
  );
  const values = state.values;

  return (
    <form action={formAction} className="space-y-6">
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
          <label className={labelClasses} htmlFor="senderName">
            Sender name
          </label>
          <input
            id="senderName"
            name="senderName"
            required
            maxLength={150}
            defaultValue={values?.senderName ?? settings.senderName}
            placeholder="Curo Waste"
            className={inputClasses}
          />
        </div>

        <div>
          <label className={labelClasses} htmlFor="senderEmail">
            Sender address
          </label>
          <input
            id="senderEmail"
            name="senderEmail"
            type="email"
            required
            defaultValue={values?.senderEmail ?? settings.senderEmail}
            placeholder="hello@yourdomain.co.uk"
            className={inputClasses}
          />
          <p className={hintClasses}>
            Brevo only sends from an address verified in your Brevo account.
          </p>
        </div>

        <div>
          <label className={labelClasses} htmlFor="replyTo">
            Reply-to (optional)
          </label>
          <input
            id="replyTo"
            name="replyTo"
            type="email"
            defaultValue={values?.replyTo ?? settings.replyTo ?? ''}
            placeholder="sales@yourdomain.co.uk"
            className={inputClasses}
          />
        </div>

        <div>
          <label className={labelClasses} htmlFor="testRecipient">
            Test recipient
          </label>
          <input
            id="testRecipient"
            name="testRecipient"
            type="email"
            defaultValue={values?.testRecipient ?? settings.testRecipient ?? ''}
            placeholder="you@yourdomain.co.uk"
            className={inputClasses}
          />
          <p className={hintClasses}>
            Where the &ldquo;send a test&rdquo; button sends its message.
          </p>
        </div>

        <div>
          <label className={labelClasses} htmlFor="apiKey">
            Brevo API key
          </label>
          <input
            id="apiKey"
            name="apiKey"
            type="password"
            autoComplete="off"
            placeholder={
              settings.apiKeyHint
                ? `Saved (${settings.apiKeyHint}) — leave blank to keep`
                : 'xkeysib-…'
            }
            className={inputClasses}
          />
          <p className={hintClasses}>
            Stored encrypted with AES-256-GCM. It is never shown again after saving.
          </p>
        </div>

        <div>
          <label className={labelClasses} htmlFor="webhookToken">
            Webhook token
          </label>
          <input
            id="webhookToken"
            name="webhookToken"
            type="password"
            autoComplete="off"
            placeholder={
              settings.webhookTokenHint
                ? `Saved (${settings.webhookTokenHint}) — leave blank to keep`
                : 'A long random string you also give Brevo'
            }
            className={inputClasses}
          />
          <p className={hintClasses}>
            Brevo must send it back as <code>Authorization: Bearer …</code>. Without it, every
            delivery is refused.
          </p>
        </div>

        <div>
          <label className={labelClasses} htmlFor="consentPolicy">
            Addresses with no recorded consent
          </label>
          <select
            id="consentPolicy"
            name="consentPolicy"
            defaultValue={values?.consentPolicy ?? settings.consentPolicy}
            className={inputClasses}
          >
            <option value="opt_out">Mail them (opt-out list)</option>
            <option value="opt_in">Do not mail them (opt-in only)</option>
          </select>
          <p className={hintClasses}>
            Unsubscribed and hard-bounced addresses are never mailed, whichever you choose.
          </p>
        </div>

        <div>
          <label className={labelClasses} htmlFor="listRetentionDays">
            Delete campaign lists after (days)
          </label>
          <input
            id="listRetentionDays"
            name="listRetentionDays"
            type="number"
            min={1}
            max={365}
            defaultValue={values?.listRetentionDays ?? String(settings.listRetentionDays)}
            className={inputClasses}
          />
          <p className={hintClasses}>
            Brevo keeps the contacts; only the list membership is removed.
          </p>
        </div>

        <div>
          <label className={labelClasses} htmlFor="dailyLimit">
            Daily send limit
          </label>
          <input
            id="dailyLimit"
            name="dailyLimit"
            type="number"
            min={1}
            max={100000}
            defaultValue={values?.dailyLimit ?? String(settings.dailyLimit)}
            className={inputClasses}
          />
          <p className={hintClasses}>A safety ceiling shown on the composer.</p>
        </div>

        <div>
          <label className={labelClasses} htmlFor="listFolderId">
            Campaign list folder
          </label>
          <input
            id="listFolderId"
            name="listFolderId"
            type="number"
            defaultValue={values?.listFolderId ?? (settings.listFolderId ?? '')}
            placeholder="Created by the connection check"
            className={inputClasses}
          />
          <p className={hintClasses}>
            The Brevo folder id campaign lists are filed under. Running the check fills this in.
          </p>
        </div>
      </div>

      <button type="submit" disabled={pending} className={primaryButton}>
        {pending ? 'Saving…' : 'Save connection'}
      </button>

      <ConnectionTools />
    </form>
  );
}

/**
 * The buttons that talk to Brevo on demand.
 *
 * Kept apart from the form's submit because none of them saves the form: the check
 * verifies the key and prepares the folder, the test sends one message, and register
 * creates the marketing webhook that brings opens and bounces back. Their results are
 * shown where the button is, so the screen never claims a save that did not happen.
 */
function ConnectionTools() {
  const [pending, startTransition] = useTransition();
  const [registerPending, startRegistering] = useTransition();
  const [check, setCheck] = useState<ConnectionCheckResult | null>(null);
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
  const [registration, setRegistration] = useState<RegisterWebhookResult | null>(null);

  return (
    <div className="space-y-3 rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
      <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Check the connection</h3>
      <p className="text-xs text-zinc-500 dark:text-zinc-400">
        Verifies the saved key with Brevo, reports the credits left, and makes sure the folder
        campaign lists live in exists. Opens, clicks and bounces reach a campaign one of two ways:
        by Brevo&apos;s webhook, which needs an address the internet can reach, or — on a CRM that
        only exists on the office network — by this app pulling Brevo&apos;s report on a schedule.
        The check reports which one this deployment uses, so there is nothing to guess at.
      </p>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={pending}
          className={secondaryButton}
          onClick={() =>
            startTransition(async () => {
              setTest(null);
              setCheck(await checkEmailConnectionAction());
            })
          }
        >
          {pending ? 'Working…' : 'Run connection check'}
        </button>

        <button
          type="button"
          disabled={pending}
          className={secondaryButton}
          onClick={() =>
            startTransition(async () => {
              setCheck(null);
              setTest(await sendTestEmailAction());
            })
          }
        >
          Send a test email
        </button>

        <button
          type="button"
          disabled={registerPending}
          className={secondaryButton}
          onClick={() =>
            startRegistering(async () => {
              setCheck(null);
              setTest(null);
              setRegistration(await registerBrevoWebhookAction());
            })
          }
        >
          {registerPending ? 'Registering…' : 'Register the webhook in Brevo'}
        </button>
      </div>

      {check ? (
        <p
          role="status"
          className={
            check.ok
              ? 'rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200'
              : 'rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300'
          }
        >
          {check.message}
        </p>
      ) : null}

      {check?.warning ? (
        <p
          role="status"
          className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200"
        >
          <span className="font-semibold">Brevo will not deliver from this sender yet.</span>{' '}
          {check.warning}
        </p>
      ) : null}

      {check?.webhook && check.webhook.state === 'pulled' ? (
        <p
          role="status"
          className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
        >
          <span className="font-semibold">Campaign statistics are pulled from Brevo.</span>{' '}
          {check.webhook.reason}
        </p>
      ) : null}

      {check?.webhook && check.webhook.state !== 'registered' && check.webhook.state !== 'pulled' ? (
        <p
          role="status"
          className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200"
        >
          <span className="font-semibold">Campaign statistics are not coming back.</span>{' '}
          {check.webhook.reason}
        </p>
      ) : null}

      {test ? (
        <p
          role="status"
          className={
            test.ok
              ? 'rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200'
              : 'rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300'
          }
        >
          {test.message}
        </p>
      ) : null}

      {registration ? (
        <p
          role="status"
          className={
            registration.ok
              ? 'rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200'
              : 'rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300'
          }
        >
          {registration.message}
        </p>
      ) : null}
    </div>
  );
}


