'use client';

import { useActionState, useState } from 'react';

import { RichTextEditor } from '@/components/rich-text-editor';
import { saveCampaignAction, type CampaignFormState } from '@/lib/campaign-actions';

const initialState: CampaignFormState = {};

const inputClasses =
  'mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none transition focus:border-zinc-500 focus:ring-2 focus:ring-zinc-300 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50 dark:focus:ring-zinc-700';
const labelClasses = 'block text-sm font-medium text-zinc-700 dark:text-zinc-300';
const hintClasses = 'mt-1 text-xs text-zinc-500 dark:text-zinc-400';
const tabClasses = (active: boolean) =>
  active
    ? 'rounded-md bg-zinc-900 px-3 py-1 text-xs font-medium text-white dark:bg-zinc-100 dark:text-zinc-900'
    : 'rounded-md px-3 py-1 text-xs font-medium text-zinc-600 transition hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-900';

export type CampaignFormProps = {
  /** Present when editing an existing draft. */
  campaignId?: string;
  mode: 'create' | 'edit';
  initial: {
    name: string;
    subject: string;
    preheader: string;
    htmlBody: string;
    textBody: string;
  };
  /** The report the audience comes from, carried as hidden fields. */
  report: { query: string; name: string; base: string; rows: number };
};

/**
 * The composer.
 *
 * The body is written in a rich-text editor and previewed in a sandboxed frame —
 * `sandbox=""` means the preview cannot run a script, so a pasted snippet cannot act
 * with the author's session. Two other views sit beside it: the raw HTML, because a
 * finished email is sometimes a table pasted in from elsewhere and a rich-text editor
 * would flatten it, and the preview, which shows the body exactly as it will be wrapped.
 *
 * The report is carried in hidden fields rather than re-derived here: the page that
 * rendered this form already resolved it from the URL, and the campaign must be built
 * from exactly that report.
 */
export function CampaignForm({ campaignId, mode, initial, report }: CampaignFormProps) {
  const [state, formAction, pending] = useActionState<CampaignFormState, FormData>(
    saveCampaignAction,
    initialState
  );
  // One value feeds the editor, the HTML view and the preview, so the three cannot
  // disagree about what is being saved.
  const [html, setHtml] = useState(initial.htmlBody);
  const [tab, setTab] = useState<'write' | 'html' | 'preview'>('write');

  return (
    <form action={formAction} className="space-y-5">
      {campaignId ? <input type="hidden" name="campaignId" value={campaignId} /> : null}
      <input type="hidden" name="reportQuery" value={report.query} />
      <input type="hidden" name="reportName" value={report.name} />
      <input type="hidden" name="reportBase" value={report.base} />
      <input type="hidden" name="reportRows" value={String(report.rows)} />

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
          <label className={labelClasses} htmlFor="name">
            Campaign name
          </label>
          <input
            id="name"
            name="name"
            required
            maxLength={150}
            defaultValue={state.values?.name ?? initial.name}
            placeholder="Spring prices for waste customers"
            className={inputClasses}
          />
          <p className={hintClasses}>Internal only — this never appears in the email.</p>
        </div>

        <div>
          <label className={labelClasses} htmlFor="subject">
            Subject line
          </label>
          <input
            id="subject"
            name="subject"
            required
            maxLength={200}
            defaultValue={state.values?.subject ?? initial.subject}
            placeholder="Your spring waste collection prices"
            className={inputClasses}
          />
        </div>

        <div className="sm:col-span-2">
          <label className={labelClasses} htmlFor="preheader">
            Preheader (optional)
          </label>
          <input
            id="preheader"
            name="preheader"
            maxLength={200}
            defaultValue={state.values?.preheader ?? initial.preheader}
            placeholder="The line a mail client shows next to the subject"
            className={inputClasses}
          />
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between">
          {/* Not `htmlFor`: a contenteditable region is not labelable, so the editor is
              named by `aria-labelledby` pointing at this id instead. */}
          <label id="htmlBody-label" className={labelClasses}>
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
            labelId="htmlBody-label"
          />
        </div>

        {tab === 'html' ? (
          <textarea
            aria-labelledby="htmlBody-label"
            rows={16}
            value={html}
            onChange={(event) => setHtml(event.target.value)}
            className={`${inputClasses} font-mono text-xs`}
          />
        ) : null}

        {tab === 'preview' ? (
          <iframe
            title="Email preview"
            sandbox=""
            srcDoc={html}
            className="mt-2 h-96 w-full rounded-lg border border-zinc-200 bg-white dark:border-zinc-800"
          />
        ) : null}

        <p className={hintClasses}>
          The toolbar keeps the markup simple enough for Outlook — and the HTML view is there for
          an email built elsewhere. The unsubscribe link and the footer note are added
          automatically.
        </p>
      </div>

      <div>
        <label className={labelClasses} htmlFor="textBody">
          Plain-text alternative (optional)
        </label>
        <textarea
          id="textBody"
          name="textBody"
          rows={5}
          defaultValue={state.values?.textBody ?? initial.textBody}
          className={`${inputClasses} text-xs`}
        />
      </div>

      <button
        type="submit"
        disabled={pending}
        className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-zinc-50 dark:text-zinc-900 dark:hover:bg-zinc-200"
      >
        {pending ? 'Saving…' : mode === 'create' ? 'Save draft' : 'Save changes'}
      </button>
    </form>
  );
}
