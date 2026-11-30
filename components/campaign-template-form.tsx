'use client';

import { useActionState, useEffect, useState } from 'react';

import { RichTextEditor } from '@/components/rich-text-editor';
import {
  createCampaignTemplateAction,
  updateCampaignTemplateAction,
  type CampaignTemplateFormState,
} from '@/lib/campaign-template-actions';

const initialState: CampaignTemplateFormState = {};

const inputClasses =
  'mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none transition focus:border-zinc-500 focus:ring-2 focus:ring-zinc-300 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50 dark:focus:ring-zinc-700';
const errorInputClasses = 'border-red-400 dark:border-red-700';
const labelClasses = 'block text-sm font-medium text-zinc-700 dark:text-zinc-300';
const hintClasses = 'mt-1 text-xs text-zinc-500 dark:text-zinc-400';
const tabClasses = (active: boolean) =>
  active
    ? 'rounded-md bg-zinc-900 px-3 py-1 text-xs font-medium text-white dark:bg-zinc-100 dark:text-zinc-900'
    : 'rounded-md px-3 py-1 text-xs font-medium text-zinc-600 transition hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-900';

/** The values the form starts from (a new template, or the one being edited). */
export type CampaignTemplateFormValues = {
  name: string;
  subject: string;
  preheader: string;
  htmlBody: string;
  textBody: string;
};

/** A rejected submit echoes what was typed back, so nothing has to be retyped. */
function getValue(
  name: 'name' | 'subject' | 'preheader' | 'textBody',
  values: CampaignTemplateFormValues,
  state: CampaignTemplateFormState
): string {
  return state.values?.[name] ?? values[name] ?? '';
}

/**
 * Create/edit form for one campaign template.
 *
 * One form serves both dialogs — "New template" and "Edit" — so the fields, the
 * validation feedback and the body editor cannot drift apart. It mirrors the composer's
 * own body editor deliberately: a template is written, previewed and pasted exactly the
 * way a campaign's body is, because the point of a template is to arrive in that editor
 * unchanged.
 *
 * Both ways of using it are modals, which is why `onSuccess` and `onCancel` are
 * required: the form hands control back instead of relying on the reader to notice a
 * success message.
 */
export function CampaignTemplateForm({
  mode,
  templateId,
  values,
  onSuccess,
  onCancel,
}: {
  mode: 'create' | 'edit';
  templateId?: string;
  values: CampaignTemplateFormValues;
  /** Called once a save succeeded — the dialog closes itself with this, and the argument
   * is the action's one-line summary (`Saved Spring prices.`). */
  onSuccess: (message?: string) => void;
  /** The dialog's Cancel button. */
  onCancel: () => void;
}) {
  const formAction =
    mode === 'create' ? createCampaignTemplateAction : updateCampaignTemplateAction;
  const [state, action, pending] = useActionState<CampaignTemplateFormState, FormData>(
    formAction,
    initialState
  );
  // One value feeds the editor, the HTML view and the preview, so the three cannot
  // disagree about what is being saved.
  const [html, setHtml] = useState(state.values?.htmlBody ?? values.htmlBody);
  const [tab, setTab] = useState<'write' | 'html' | 'preview'>('write');

  // A successful save is the dialog's cue to close; the list behind it has already
  // been refreshed by the action's revalidation. The action's own wording is handed
  // back, so a renamed template is reported under its new name.
  useEffect(() => {
    if (state.success) onSuccess(state.success);
  }, [state.success, onSuccess]);

  return (
    <form action={action} className="space-y-5">
      {templateId ? <input type="hidden" name="templateId" value={templateId} /> : null}

      {state.error ? (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300"
        >
          {state.error}
        </p>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className={labelClasses} htmlFor="template-name">
            Template name
          </label>
          <input
            id="template-name"
            name="name"
            required
            maxLength={150}
            defaultValue={getValue('name', values, state)}
            placeholder="Spring prices, waste customers"
            aria-invalid={state.field === 'name' || undefined}
            className={`${inputClasses} ${state.field === 'name' ? errorInputClasses : ''}`}
          />
          <p className={hintClasses}>How the composer&rsquo;s picker lists it. Never sent.</p>
        </div>

        <div>
          <label className={labelClasses} htmlFor="template-subject">
            Subject line
          </label>
          <input
            id="template-subject"
            name="subject"
            required
            maxLength={200}
            defaultValue={getValue('subject', values, state)}
            placeholder="Your spring waste collection prices"
            aria-invalid={state.field === 'subject' || undefined}
            className={`${inputClasses} ${state.field === 'subject' ? errorInputClasses : ''}`}
          />
        </div>

        <div className="sm:col-span-2">
          <label className={labelClasses} htmlFor="template-preheader">
            Preheader (optional)
          </label>
          <input
            id="template-preheader"
            name="preheader"
            maxLength={200}
            defaultValue={getValue('preheader', values, state)}
            placeholder="The line a mail client shows next to the subject"
            aria-invalid={state.field === 'preheader' || undefined}
            className={`${inputClasses} ${state.field === 'preheader' ? errorInputClasses : ''}`}
          />
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between">
          {/* Not `htmlFor`: a contenteditable region is not labelable, so the editor is
              named by `aria-labelledby` pointing at this id instead. */}
          <label id="template-body-label" className={labelClasses}>
            Email body
          </label>
          <div className="flex gap-1">
            <button
              type="button"
              className={tabClasses(tab === 'write')}
              onClick={() => setTab('write')}
            >
              Write
            </button>
            <button
              type="button"
              className={tabClasses(tab === 'html')}
              onClick={() => setTab('html')}
            >
              HTML
            </button>
            <button
              type="button"
              className={tabClasses(tab === 'preview')}
              onClick={() => setTab('preview')}
            >
              Preview
            </button>
          </div>
        </div>

        {/* Hidden rather than unmounted: switching tabs must not lose the caret, the
            selection or the undo history. A `display:none` field is still submitted. */}
        <div className={tab === 'write' ? undefined : 'hidden'}>
          <RichTextEditor
            name="htmlBody"
            value={html}
            onChange={setHtml}
            labelId="template-body-label"
          />
        </div>

        {tab === 'html' ? (
          <textarea
            aria-labelledby="template-body-label"
            rows={14}
            value={html}
            onChange={(event) => setHtml(event.target.value)}
            className={`${inputClasses} font-mono text-xs`}
          />
        ) : null}

        {tab === 'preview' ? (
          <iframe
            title="Template body preview"
            sandbox=""
            srcDoc={html}
            className="mt-2 h-80 w-full rounded-lg border border-zinc-200 bg-white dark:border-zinc-800"
          />
        ) : null}

        <p className={hintClasses}>
          The footer and the unsubscribe link are added to the mail itself, not stored here — a
          template stays the same words however often it is used.
        </p>
      </div>

      <div>
        <label className={labelClasses} htmlFor="template-text-body">
          Plain-text alternative (optional)
        </label>
        <textarea
          id="template-text-body"
          name="textBody"
          rows={5}
          defaultValue={getValue('textBody', values, state)}
          className={`${inputClasses} text-xs`}
        />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={pending}
          className="crm-primary-button rounded-lg px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60"
        >
          {pending ? 'Saving…' : mode === 'create' ? 'Save template' : 'Save changes'}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="crm-secondary-button rounded-lg border px-4 py-2 text-sm font-medium transition"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
