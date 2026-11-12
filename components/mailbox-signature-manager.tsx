'use client';

import { useActionState, useRef, useState } from 'react';

import { Pill } from '@/components/badges';
import { RichTextEditor } from '@/components/rich-text-editor';
import { saveMailboxSignatureAction, type SignatureFormState } from '@/lib/exchange-actions';
import { INLINE_IMAGE_MAX_BYTES } from '@/lib/mail-inline-images';
import {
  renderSignature,
  SIGNATURE_TOKENS,
  type SignatureSender,
  type SignatureToken,
} from '@/lib/mail-signature';

const initialState: SignatureFormState = {};

const inputClasses =
  'mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none transition focus:border-zinc-500 focus:ring-2 focus:ring-zinc-300 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50 dark:focus:ring-zinc-700';
const labelClasses = 'block text-sm font-medium text-zinc-700 dark:text-zinc-300';
const hintClasses = 'mt-1 text-xs text-zinc-500 dark:text-zinc-400';
const tabClasses = (active: boolean) =>
  active
    ? 'rounded-md bg-zinc-900 px-3 py-1 text-xs font-medium text-white dark:bg-zinc-100 dark:text-zinc-900'
    : 'rounded-md px-3 py-1 text-xs font-medium text-zinc-600 transition hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-900';
const primaryButton =
  'rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-zinc-50 dark:text-zinc-900 dark:hover:bg-zinc-200';
const secondaryButton =
  'rounded-md border border-zinc-200 px-2 py-1 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-900';

/** One mailbox, as the signature screen needs it. */
export type SignatureMailbox = {
  id: string;
  name: string;
  email: string;
  signatureHtml: string | null;
};

/**
 * The signature each mailbox's mail carries.
 *
 * A signature belongs to an address, so this is a list of mailboxes rather than of people — the
 * same rule Outlook applies, and the only one that survives a shared `accounts@` box.
 *
 * It is edited as HTML on purpose. An Outlook signature is a table with colours, a logo and a
 * footer, and the rich-text editor's paste handler throws away every `style` and `class` it did
 * not write (`cleanPastedHtml`), which flattens exactly the thing that makes a signature look
 * like the rest of the company's mail. So the HTML view is the one that matters — and the Write
 * view is there for a signature written by hand, where the toolbar is easier than tags.
 *
 * Pictures are the one thing HTML cannot express by hand, so the HTML view has *Insert picture*:
 * it reads a file into a `data:` URL and drops the `<img>` in at the caret. That is deliberate
 * rather than lazy — a signature whose logo is a link to a web server is a signature with a
 * broken image in every inbox that blocks remote content, which is most of them. Inside the
 * message the send path lifts each one out into a real MIME part with a `Content-ID`
 * (`lib/mail-inline-images`), so a `data:` URL costs the message an attachment slot, not its
 * deliverability.
 *
 * The three lines that are about a person are placeholders — `{{name}}`, `{{job_title}}` and
 * `{{email}}` — and are filled in for whoever is writing when a compose window opens
 * (`lib/mail-signature`). One template therefore serves every account: a new starter needs a job
 * title on Settings → Users, not a signature of their own, and a change of address or notice is
 * one edit rather than one per person. The buttons in the HTML view put a placeholder in at the
 * caret, and the Preview tab resolves them for the signed-in administrator — a preview of a
 * *message*, which is what a recipient sees, rather than of the stored file.
 */
export function MailboxSignatureManager({
  mailboxes,
  /** Who the preview resolves the placeholders for: the administrator looking at it. */
  previewSender,
}: {
  mailboxes: SignatureMailbox[];
  previewSender: SignatureSender;
}) {
  // Nothing to sign: the list above already says no mailbox exists, and repeating it here would
  // be two empty states for one problem.
  if (mailboxes.length === 0) return null;

  return (
    <section className="crm-panel overflow-hidden rounded-xl border">
      <div className="crm-section-heading border-b px-5 py-3">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
          Signatures{' '}
          <span className="font-normal text-zinc-500 dark:text-zinc-400">({mailboxes.length})</span>
        </h2>
        <p className="mt-1 max-w-3xl text-xs text-zinc-500 dark:text-zinc-400">
          The block a mailbox&rsquo;s messages end with. It is written into the body when a window
          opens — New, Reply and Forward alike — so it can still be edited or deleted for one
          message, and what is sent is what the window showed. Paste an Outlook signature in the
          HTML view; use <em>Insert picture</em> for each of its images so they travel inside the
          message instead of being fetched from a web server. Write <code>{'{{name}}'}</code>,{' '}
          <code>{'{{job_title}}'}</code> and <code>{'{{email}}'}</code> where a person&rsquo;s own
          lines go: they are filled in for whoever is writing, from their account and from the
          address the message is sent from.
        </p>
      </div>

      <ul className="divide-y divide-zinc-100 dark:divide-zinc-900">
        {mailboxes.map((mailbox) => (
          <li key={mailbox.id} className="px-5 py-4">
            <MailboxSignature mailbox={mailbox} previewSender={previewSender} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * One mailbox's signature, open or closed.
 *
 * Each row owns its own action state, so a refused save says so on the row it belongs to — with
 * three mailboxes on the screen, a page-level message would be genuinely ambiguous.
 */
function MailboxSignature({
  mailbox,
  previewSender,
}: {
  mailbox: SignatureMailbox;
  /** Whose details the Preview tab fills the placeholders in with. */
  previewSender: SignatureSender;
}) {
  const [state, formAction, pending] = useActionState<SignatureFormState, FormData>(
    saveMailboxSignatureAction,
    initialState
  );

  const [editing, setEditing] = useState(false);
  const [html, setHtml] = useState(mailbox.signatureHtml ?? '');
  // An empty signature is typed; one that already exists was almost certainly pasted from
  // Outlook, and only the HTML view can edit it without flattening it.
  const [tab, setTab] = useState<'write' | 'html' | 'preview'>(
    mailbox.signatureHtml ? 'html' : 'write'
  );
  const [notice, setNotice] = useState<string | null>(null);

  const areaRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const labelId = `signature-${mailbox.id}`;

  /**
   * Puts a picture into the markup as a `data:` URL, at the caret.
   *
   * At the caret rather than at the end, because a signature is a table and a logo belongs in a
   * particular cell: the person pastes the HTML, clicks where the picture goes, and inserts.
   */
  async function insertPicture(files: FileList | null) {
    const file = files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      setNotice('That is not a picture — use a PNG, JPEG or GIF.');
      return;
    }

    if (file.size > INLINE_IMAGE_MAX_BYTES) {
      setNotice(
        `That picture is ${Math.round(file.size / 1024)} KB, and one may be ${
          INLINE_IMAGE_MAX_BYTES / (1024 * 1024)
        } MB.`
      );
      return;
    }

    const url = await readAsDataUrl(file);
    if (!url) {
      setNotice('That file could not be read.');
      return;
    }

    const area = areaRef.current;
    const at = area ? area.selectionStart : html.length;
    // No styling of its own: the cell it sits in already says how wide and how aligned.
    const tag = `<img src="${url}" alt="${file.name.replace(/["<>&]/g, '')}" border="0">`;

    setHtml(`${html.slice(0, at)}${tag}${html.slice(at)}`);
    setNotice(`${file.name} added — ${Math.round(url.length / 1024)} KB inside the signature.`);
    setTab('html');

    if (fileRef.current) fileRef.current.value = '';

    // The caret goes after what was just inserted, so two pictures in a row land in order.
    requestAnimationFrame(() => {
      const after = at + tag.length;
      areaRef.current?.setSelectionRange(after, after);
      areaRef.current?.focus();
    });
  }

  /**
   * Puts a placeholder at the caret in the HTML view.
   *
   * At the caret for the same reason a picture is: a signature is a table, and `{{job_title}}`
   * belongs in one particular cell — typing it by hand means finding that cell twice. The
   * placeholder is inserted as literal text; what it becomes is decided per message
   * (`lib/mail-signature`), not here.
   */
  function insertToken(token: SignatureToken) {
    const area = areaRef.current;
    const at = area ? area.selectionStart : html.length;

    setHtml(`${html.slice(0, at)}${token}${html.slice(at)}`);

    requestAnimationFrame(() => {
      const after = at + token.length;
      areaRef.current?.setSelectionRange(after, after);
      areaRef.current?.focus();
    });
  }

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-zinc-900 dark:text-zinc-50">
            {mailbox.name}
            {mailbox.signatureHtml ? <Pill tone="positive">Signature</Pill> : <Pill>None</Pill>}
          </p>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            {mailbox.email}
            {mailbox.signatureHtml
              ? ` · ${Math.round(mailbox.signatureHtml.length / 1024)} KB`
              : ' · messages open empty'}
          </p>
        </div>

        <button
          type="button"
          className={secondaryButton}
          onClick={() => setEditing((open) => !open)}
          aria-expanded={editing}
        >
          {editing ? 'Close' : mailbox.signatureHtml ? 'Edit signature' : 'Add signature'}
        </button>
      </div>

      {editing ? (
        <form action={formAction} className="mt-3 space-y-3">
          <input type="hidden" name="mailboxId" value={mailbox.id} />

          <div className="flex items-center justify-between">
            {/* Not `htmlFor`: a contenteditable region is not labelable, so the editor is named
                by `aria-labelledby` pointing at this id instead. */}
            <span id={labelId} className={labelClasses}>
              Signature
            </span>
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

          {/* One view at a time, and only the mounted view posts `signatureHtml`. The editor is
              deliberately *not* kept hidden in the background the way the campaign composer keeps
              it: it rewrites its own DOM to whatever the browser normalises the markup to, and a
              hidden copy doing that underneath an open textarea would reformat what is being
              typed on every keystroke. */}
          {tab === 'write' ? (
            <RichTextEditor
              name="signatureHtml"
              value={html}
              onChange={setHtml}
              labelId={labelId}
              allowImages
              placeholder="Kind regards, …"
            />
          ) : null}

          {tab === 'html' ? (
            <div>
              <input type="hidden" name="signatureHtml" value={html} />
              <div className="flex flex-wrap items-center justify-end gap-2">
                <span className="text-xs text-zinc-500 dark:text-zinc-400">Insert:</span>
                {SIGNATURE_TOKENS.map((entry) => (
                  <button
                    key={entry.token}
                    type="button"
                    className={secondaryButton}
                    title={entry.hint}
                    onClick={() => insertToken(entry.token)}
                  >
                    {entry.label}
                  </button>
                ))}
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(event) => void insertPicture(event.target.files)}
                />
                <button
                  type="button"
                  className={secondaryButton}
                  onClick={() => fileRef.current?.click()}
                >
                  Insert picture
                </button>
              </div>
              <textarea
                ref={areaRef}
                aria-labelledby={labelId}
                rows={14}
                value={html}
                onChange={(event) => setHtml(event.target.value)}
                placeholder={'<table role="presentation">…</table>'}
                className={`${inputClasses} font-mono text-xs`}
              />
              <p className={hintClasses}>
                Tables, links and inline styles are kept as written — a <code>style</code> block
                from Outlook is not, so what matters belongs in each element&rsquo;s own{' '}
                <code>style</code> attribute. A picture is inserted as a{' '}
                <code>data:</code> URL, which is what lets it arrive with the message.{' '}
                <code>{'{{name}}'}</code>, <code>{'{{job_title}}'}</code> and{' '}
                <code>{'{{email}}'}</code> stay in the template and are filled in per message; a
                sender with no job title leaves that line out entirely.
              </p>
            </div>
          ) : null}

          {tab === 'preview' ? (
            <div>
              <input type="hidden" name="signatureHtml" value={html} />
              {/* Resolved, not stored: the placeholders are filled in for the administrator looking
                  at this screen, so the preview is a message rather than the file that writes one. */}
              <iframe
                title={`${mailbox.name} signature preview`}
                sandbox=""
                srcDoc={renderSignature(html, previewSender)}
                className="mt-1 h-72 w-full rounded-lg border border-zinc-200 bg-white dark:border-zinc-800"
              />
              <p className={hintClasses}>
                Shown as a message: your own name and job title, and this mailbox&rsquo;s address.
                Another account&rsquo;s message fills in theirs.
              </p>
            </div>
          ) : null}

          {notice ? <p className={hintClasses}>{notice}</p> : null}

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
              className="rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800 dark:border-green-900 dark:bg-green-950 dark:text-green-300"
            >
              {state.success}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" disabled={pending} className={primaryButton}>
              {pending ? 'Saving…' : 'Save signature'}
            </button>
            <button
              type="button"
              disabled={pending}
              className={secondaryButton}
              onClick={() => {
                setHtml('');
                setNotice(null);
              }}
            >
              Clear
            </button>
            <span className={hintClasses}>
              Clear empties this window; Save makes it stick — a mailbox with no signature sends
              without one.
            </span>
          </div>
        </form>
      ) : null}
    </div>
  );
}

/** A file as a `data:` URL, which is the only form a picture can take inside HTML. */
function readAsDataUrl(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

