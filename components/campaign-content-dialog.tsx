'use client';

import { useState } from 'react';
import { Eye } from 'lucide-react';

import { CopyButton } from '@/components/copy-button';
import { Dialog } from '@/components/dialog';
import { renderCampaignHtml } from '@/lib/email/render';

const tabClasses = (active: boolean) =>
  active
    ? 'rounded-md bg-zinc-900 px-3 py-1 text-xs font-medium text-white dark:bg-zinc-100 dark:text-zinc-900'
    : 'rounded-md px-3 py-1 text-xs font-medium text-zinc-600 transition hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-900';

const paneClasses =
  'max-h-96 overflow-auto rounded-lg border border-zinc-200 bg-white p-4 text-xs leading-6 text-zinc-800 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200';

/**
 * The campaign exactly as it leaves the building.
 *
 * The preview is not the author's body: it is the body wrapped by `renderCampaignHtml`,
 * the same function the send pipeline uses, so the frame shows the letterhead, the footer,
 * the unsubscribe link and the styling that will reach the recipient — not the fragment the
 * editor holds. Wrapping happens when the dialog opens, not when the row renders, because
 * a body can be hundreds of kilobytes and most rows are never previewed.
 * `sandbox=""` is deliberate — a pasted snippet cannot run a script with the reader's
 * session.
 *
 * The other two tabs are there because "what did we actually send?" is a question with
 * two honest answers: the HTML, which is what Brevo receives, and the plain-text wording
 * the author wrote beside it. Brevo builds the text part of the mail from the HTML, so
 * that wording is kept for reference — this says so rather than implying the recipient
 * saw it.
 */
export function CampaignContentDialog({
  label,
  subject,
  preheader,
  bodyHtml,
  textBody,
  baseUrl,
}: {
  /** The trigger's wording: "Preview content" before a send, "View sent content" after. */
  label: string;
  subject: string;
  preheader: string | null;
  /** The body as the author wrote it, before the envelope is added. */
  bodyHtml: string;
  /** The author's own plain-text wording, if they wrote one. */
  textBody: string | null;
  /** This application's origin, for the unsubscribe link in the previewed footer. */
  baseUrl: string;
}) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'preview' | 'html' | 'text'>('preview');
  // `null` until the dialog is first opened: nothing is wrapped for a row nobody read.
  const [html, setHtml] = useState<string | null>(null);

  const show = () => {
    if (html === null) setHtml(renderCampaignHtml({ bodyHtml, subject, preheader, baseUrl }));
    setOpen(true);
  };

  return (
    <>
      <button
        type="button"
        className="crm-secondary-button inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition"
        onClick={show}
      >
        <Eye aria-hidden="true" size={13} />
        {label}
      </button>

      {open && html !== null ? (
        <Dialog
          title={subject}
          description={preheader ? `Preheader: ${preheader}` : 'This mail has no preheader.'}
          width="xl"
          onClose={() => setOpen(false)}
        >
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex gap-1">
                <button
                  type="button"
                  className={tabClasses(tab === 'preview')}
                  onClick={() => setTab('preview')}
                >
                  Preview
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
                  className={tabClasses(tab === 'text')}
                  onClick={() => setTab('text')}
                >
                  Plain text
                </button>
              </div>

              {tab === 'html' ? <CopyButton value={html} label="Copy HTML" /> : null}
              {tab === 'text' && textBody ? (
                <CopyButton value={textBody} label="Copy text" />
              ) : null}
            </div>

            {tab === 'preview' ? (
              <iframe
                title="The mail as the recipient receives it"
                sandbox=""
                srcDoc={html}
                className="h-[32rem] w-full rounded-lg border border-zinc-200 bg-white dark:border-zinc-800"
              />
            ) : null}

            {tab === 'html' ? (
              <pre className={`${paneClasses} font-mono whitespace-pre-wrap break-words`}>
                <code>{html}</code>
              </pre>
            ) : null}

            {tab === 'text' ? (
              textBody ? (
                <pre className={`${paneClasses} whitespace-pre-wrap`}>{textBody}</pre>
              ) : (
                <p className="rounded-lg border border-zinc-200 bg-zinc-50 px-4 py-6 text-sm text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
                  No plain-text wording was written for this mail. Brevo builds the text part from
                  the HTML above, so a mail client without HTML still shows the message.
                </p>
              )
            ) : null}

            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              The letterhead, the company details and the unsubscribe link are added when the mail
              is sent, with the recipient&rsquo;s own address where a link needs it, so they appear
              here as the placeholders Brevo fills in. The logo is embedded in the HTML itself
              &mdash; the CRM is only reachable on the office network, so a linked image would be
              broken in every inbox.
            </p>
          </div>
        </Dialog>
      ) : null}
    </>
  );
}
