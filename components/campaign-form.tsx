'use client';

import Link from 'next/link';
import { useActionState, useState } from 'react';

import { RichTextEditor } from '@/components/rich-text-editor';
import { CampaignTemplateSaveDialog } from '@/components/campaign-template-save-dialog';
import { saveCampaignAction, type CampaignFormState } from '@/lib/campaign-actions';
import type { CampaignTemplate } from '@/lib/data/campaign-templates';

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
  /** Saved content to start from. Empty when nobody has saved one yet. */
  templates?: CampaignTemplate[];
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
export function CampaignForm({
  campaignId,
  mode,
  initial,
  report,
  templates = [],
}: CampaignFormProps) {
  const [state, formAction, pending] = useActionState<CampaignFormState, FormData>(
    saveCampaignAction,
    initialState
  );
  // One value feeds the editor, the HTML view and the preview, so the three cannot
  // disagree about what is being saved. Subject, preheader and the plain-text part are
  // state too, because a template has to be able to fill them in after first render.
  const [html, setHtml] = useState(initial.htmlBody);
  const [subject, setSubject] = useState(initial.subject);
  const [preheader, setPreheader] = useState(initial.preheader);
  const [textBody, setTextBody] = useState(initial.textBody);
  const [tab, setTab] = useState<'write' | 'html' | 'preview'>('write');
  /** The picker's own value, emptied after every use so the same template can be reapplied. */
  const [templateId, setTemplateId] = useState('');
  /** What the last pick did, said out loud — the fields it filled in may be scrolled away. */
  const [loaded, setLoaded] = useState<string | null>(null);

  /**
   * Replaces the four content fields with a saved template's text.
   *
   * The name is left alone: it belongs to this campaign, not to the template, and a
   * report's name is usually the better title. Nothing is saved or scheduled by this —
   * the campaign is still a draft until Save draft is pressed.
   */
  const applyTemplate = (id: string) => {
    const template = templates.find((candidate) => candidate.id === id);
    if (!template) return;

    setSubject(template.subject);
    setPreheader(template.preheader ?? '');
    setHtml(template.htmlBody);
    setTextBody(template.textBody ?? '');
    setLoaded(template.name);
    // Back to the writing view: the body just changed under the author, and that is the
    // one place the change is visible and editable.
    setTab('write');
  };

  return (
    <>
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

        {templates.length > 0 ? (
          <div className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-3 dark:border-zinc-800 dark:bg-zinc-950/40">
            <label className={labelClasses} htmlFor="campaign-template">
              Start from a template (optional)
            </label>
            <select
              id="campaign-template"
              value={templateId}
              onChange={(event) => {
                applyTemplate(event.target.value);
                // Cleared straight away, so picking the same template again still applies
                // it — the author may have edited the body in between.
                setTemplateId('');
              }}
              className={inputClasses}
            >
              <option value="">Write it from scratch</option>
              {templates.map((template) => (
                <option key={template.id} value={template.id}>
                  {template.name} — {template.subject}
                </option>
              ))}
            </select>
            <p className={hintClasses}>
              Fills in the subject, preheader, body and plain text. It replaces what is in those
              fields, and the name stays as it is. The templates themselves live under{' '}
              <Link href="/campaigns/templates" className="underline">
                Campaign templates
              </Link>
              .
            </p>
            {loaded ? (
              <p role="status" className="mt-1 text-xs text-green-700 dark:text-green-400">
                Loaded “{loaded}”. Edit it freely — this campaign keeps its own copy.
              </p>
            ) : null}
          </div>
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
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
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
              value={preheader}
              onChange={(event) => setPreheader(event.target.value)}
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
            value={textBody}
            onChange={(event) => setTextBody(event.target.value)}
            className={`${inputClasses} text-xs`}
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={pending}
            className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-zinc-50 dark:text-zinc-900 dark:hover:bg-zinc-200"
          >
            {pending ? 'Saving…' : mode === 'create' ? 'Save draft' : 'Save changes'}
          </button>
        </div>
      </form>

      {/* Outside the form on purpose: the template dialog holds a form of its own, and a
          form inside a form is neither valid HTML nor reliable to submit. The values it
          starts from are passed in, so nothing here depends on the composer's FormData. */}
      <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-zinc-200 pt-4 dark:border-zinc-800">
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          Sending this to another audience later? Keep the words, without creating a campaign.
        </p>
        <CampaignTemplateSaveDialog
          values={{ name: '', subject, preheader, htmlBody: html, textBody }}
          disabled={html.trim() === ''}
        />
      </div>
    </>
  );
}
