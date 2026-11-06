'use client';

import {
  Bold,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Pilcrow,
  Redo2,
  RemoveFormatting,
  Underline,
  Undo2,
  Unlink,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type ReactNode } from 'react';

import { escapeHtml } from '@/lib/email/render';
import { cleanPastedHtml, sanitizeEmailHtml } from '@/lib/email/sanitize';
import { INLINE_IMAGE_MAX_BYTES } from '@/lib/mail-inline-images';

/**
 * The email body's rich-text editor.
 *
 * Deliberately small and dependency-free. A marketing mail has to survive Outlook 2016,
 * so the toolbar offers only what an email can actually carry — bold, italic, underline,
 * three block levels, the two list kinds and a link. Anything more (columns, colours,
 * fonts) is either ignored by the client or drags in markup the envelope in
 * `lib/email/render.ts` cannot guarantee, and the raw-HTML view next to this editor is
 * the escape hatch for an author who needs it.
 *
 * It is built on `contenteditable` and `document.execCommand`, which is deprecated but
 * still the only *ubiquitous* way to apply formatting to a selection; the alternative is
 * several hundred lines of `Range` surgery for the same result. Every command used here
 * is supported by every browser this app serves.
 *
 * Two things it does not do, on purpose:
 *
 * - It never writes `innerHTML` while the user is typing — that would reset the caret to
 *   the start of the field. The DOM is only rewritten when the value changes *under* the
 *   editor (the HTML tab, or a different campaign on mount).
 * - It never lets the clipboard through unfiltered. See `lib/email/sanitize.ts` for why.
 *
 * The HTML itself is submitted by a hidden input under `name`, so `saveCampaignAction`
 * and the `FormData` contract it reads are unchanged.
 */

const toolbarButtonClasses =
  'inline-flex h-8 w-8 items-center justify-center rounded-md border border-transparent text-zinc-600 transition hover:border-zinc-200 hover:bg-white hover:text-zinc-900 dark:text-zinc-300 dark:hover:border-zinc-700 dark:hover:bg-zinc-900 dark:hover:text-zinc-50';

const toolbarButtonActiveClasses =
  'inline-flex h-8 w-8 items-center justify-center rounded-md border border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900';

/** The editing surface: the same frame as a text input, plus enough type for an email. */
const editorClasses =
  'min-h-[22rem] w-full overflow-y-auto px-3 py-2 text-sm leading-6 text-zinc-900 outline-none dark:text-zinc-50 ' +
  '[&_a]:text-[var(--accent)] [&_a]:underline ' +
  '[&_blockquote]:border-l-2 [&_blockquote]:border-zinc-300 [&_blockquote]:pl-3 [&_blockquote]:text-zinc-600 ' +
  '[&_h2]:mt-3 [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:mt-3 [&_h3]:font-semibold ' +
  '[&_hr]:my-4 [&_hr]:border-zinc-200 ' +
  '[&_li]:my-0.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-2 [&_ul]:list-disc [&_ul]:pl-5 ' +
  '[&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:border-zinc-200 [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-zinc-200 [&_th]:bg-zinc-50 [&_th]:px-2 [&_th]:py-1 [&_th]:text-left';

/**
 * `<br>` and `<p></p>` are how a browser spells "nothing at all", and an empty body is
 * refused by `readContent` — this is what produces that refusal, rather than a draft
 * saved with nothing in it but a line break.
 */
function readEditorHtml(html: string): string {
  const text = html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
  const hasVisual = /<(img|hr|table)\b/i.test(html);
  return text === '' && !hasVisual ? '' : html;
}

/** Whether the selection is already inside the editor, and so must not be moved. */
function selectionInside(editor: HTMLElement): boolean {
  const selection = window.getSelection();
  return Boolean(selection?.anchorNode && editor.contains(selection.anchorNode));
}

/** Puts the caret at the end, so pressing Bold before typing still does something. */
function placeCaretAtEnd(editor: HTMLElement): void {
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/** The link the caret is inside, so the URL field opens filled in rather than blank. */
function currentLinkHref(editor: HTMLElement | null): string {
  if (!editor) return '';
  const selection = window.getSelection();
  const node = selection?.anchorNode;
  if (!node || !editor.contains(node)) return '';
  const element = node instanceof Element ? node : node.parentElement;
  return element?.closest('a')?.getAttribute('href') ?? '';
}

/** Plain text becomes paragraphs and line breaks, so a pasted note keeps its shape. */
function plainTextToHtml(text: string): string {
  return text
    .split(/\r?\n{2,}/)
    .map((paragraph) => `<p>${escapeHtml(paragraph.trim()).replace(/\r?\n/g, '<br>')}</p>`)
    .join('');
}

/** One toolbar control, kept generic so every button behaves the same way. */
function ToolbarButton({
  label,
  active = false,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      // The whole trick: without this the browser moves focus to the button and the
      // command then applies to nothing, because the selection is already gone.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={active ? toolbarButtonActiveClasses : toolbarButtonClasses}
    >
      {children}
    </button>
  );
}

/** A hairline between groups of controls. */
function ToolbarDivider() {
  return <span aria-hidden="true" className="mx-1 h-5 w-px bg-zinc-200 dark:bg-zinc-800" />;
}

export type RichTextEditorProps = {
  /** The field name the HTML is submitted under — `htmlBody`, as the action expects. */
  name: string;
  /** The current body as HTML. The editor reports every change back through `onChange`. */
  value: string;
  onChange: (html: string) => void;
  /**
   * Id of the visible label. A `contenteditable` element is not labelable, so the label
   * cannot use `htmlFor`; `aria-labelledby` is the association that actually works.
   */
  labelId?: string;
  /** Shown while the body is empty. */
  placeholder?: string;
  /**
   * Offers picture insertion — a toolbar button and pasted screenshots — and reports them to the
   * HTML as `data:` URLs. Off for a campaign, whose body has to survive a marketing provider's
   * own rewriting; on for a mail composer, where the send path lifts them into real MIME parts
   * (`lib/mail-inline-images`) before anything leaves the building.
   */
  allowImages?: boolean;
};

export function RichTextEditor({
  name,
  value,
  onChange,
  labelId,
  placeholder = 'Write the email…',
  allowImages = false,
}: RichTextEditorProps) {
  const editorRef = useRef<HTMLDivElement>(null);
  const linkInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  /** What the editor last reported, so a keystroke is never mistaken for an outside change. */
  const lastEmitted = useRef<string | null>(null);

  const [active, setActive] = useState<Record<string, boolean>>({});
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkValue, setLinkValue] = useState('');
  /** Said under the toolbar when a picture was refused, because a silent no-op looks broken. */
  const [notice, setNotice] = useState<string | null>(null);

  const emit = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const html = readEditorHtml(editor.innerHTML);
    lastEmitted.current = html;
    onChange(html);
  }, [onChange]);

  const runCommand = useCallback(
    (command: string, argument?: string) => {
      const editor = editorRef.current;
      if (!editor) return;

      if (document.activeElement !== editor) editor.focus();
      // Only move the caret if it is not already somewhere in the body: a link is
      // created around the selection, so replacing that selection would break it.
      if (!selectionInside(editor)) placeCaretAtEnd(editor);

      document.execCommand(command, false, argument);
      emit();
    },
    [emit]
  );

  const refreshState = useCallback(() => {
    const editor = editorRef.current;
    if (!editor || !selectionInside(editor)) return;

    try {
      const block = document.queryCommandValue('formatBlock').toLowerCase();
      setActive({
        bold: document.queryCommandState('bold'),
        italic: document.queryCommandState('italic'),
        underline: document.queryCommandState('underline'),
        unordered: document.queryCommandState('insertUnorderedList'),
        ordered: document.queryCommandState('insertOrderedList'),
        h2: block === 'h2',
        h3: block === 'h3',
      });
    } catch {
      // A collapsed selection in an empty region throws in some engines; the toolbar
      // simply keeps the state it had.
    }
  }, []);

  // The DOM only takes the parent's value when it changed underneath the editor — the
  // HTML tab, or a different campaign on mount — never mid-keystroke, which would send
  // the caret back to the start of the field.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    if (value === lastEmitted.current) return;

    editor.innerHTML = sanitizeEmailHtml(value);
    const loaded = readEditorHtml(editor.innerHTML);
    lastEmitted.current = loaded;

    // Loading can drop markup (a `<script>` pasted into the HTML tab) or reshape it (the
    // browser's own normalisation). Report what is really on screen, so pressing Save
    // cannot put back what was removed.
    if (loaded !== value) onChange(loaded);
  }, [value, onChange]);

  useEffect(() => {
    if (linkOpen) linkInputRef.current?.focus();
  }, [linkOpen]);

  /**
   * Puts pictures into the body as `data:` URLs.
   *
   * A `data:` URL is the only way the browser can show a pasted screenshot before anything is
   * sent, and it travels with the HTML through every `onChange`, so the preview and the send path
   * see the same bytes. The composer's action lifts them out into real MIME parts at the last
   * moment (`lib/mail-inline-images`); here they only have to display.
   *
   * Reading is asynchronous but inserting must not be, or the caret moves to whichever click
   * happened last. So the images are read first and inserted in one edit at the end.
   */
  const insertImages = async (files: File[]) => {
    const pictures = files.filter((file) => file.type.startsWith('image/'));
    if (pictures.length === 0) return;

    const accepted = pictures.filter((file) => file.size <= INLINE_IMAGE_MAX_BYTES);
    const refused = pictures.length - accepted.length;

    const urls = await Promise.all(
      accepted.map(
        (file) =>
          new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result ?? ''));
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(file);
          })
      )
    );

    if (urls.length > 0) {
      runCommand(
        'insertHTML',
        urls
          .filter((url) => url.startsWith('data:image/'))
          .map((url) => `<p><img src="${url}" alt="Pasted picture"></p>`)
          .join('')
      );
    }

    setNotice(
      refused > 0
        ? `${refused} picture${refused === 1 ? ' is' : 's are'} larger than 5 MB and ${
            refused === 1 ? 'was' : 'were'
          } not inserted.`
        : null
    );
  };

  const applyLink = () => {
    const url = linkValue.trim();
    setLinkOpen(false);
    setLinkValue('');

    if (!url) {
      runCommand('unlink');
      return;
    }

    // A bare `example.com` is what people type; a mail client needs a scheme.
    const normalised = /^(?:https?:|mailto:|tel:|\{\{)/i.test(url) ? url : `https://${url}`;
    runCommand('createLink', normalised);
  };

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    // Pasting is where an email collects its junk: Word and Docs bring `style`, `class`
    // and `<font>` along, and Outlook renders whatever survives. Rebuild the fragment
    // against the allowlist, or fall back to the plain-text flavour as paragraphs.
    event.preventDefault();

    // A screenshot arrives as a file and nothing else, so it is inserted as a picture and the
    // paste stops there. Text-with-pictures (Word) is the one case this trades away: the words
    // are in the clipboard's HTML flavour, but its images point at `file://` paths that could
    // never have loaded anyway.
    const pasted = Array.from(event.clipboardData.files ?? []);
    if (allowImages && pasted.some((file) => file.type.startsWith('image/'))) {
      void insertImages(pasted);
      return;
    }

    const html = event.clipboardData.getData('text/html');
    const text = event.clipboardData.getData('text/plain');

    if (html) {
      const cleaned = cleanPastedHtml(html);
      if (cleaned) {
        document.execCommand('insertHTML', false, cleaned);
      } else if (text) {
        document.execCommand('insertHTML', false, plainTextToHtml(text));
      }
    } else if (text) {
      document.execCommand('insertHTML', false, plainTextToHtml(text));
    }

    emit();
    refreshState();
  };

  return (
    <div className="mt-1 overflow-hidden rounded-lg border border-zinc-300 bg-white focus-within:border-zinc-500 focus-within:ring-2 focus-within:ring-zinc-300 dark:border-zinc-700 dark:bg-zinc-900 dark:focus-within:ring-zinc-700">
      <div className="flex flex-wrap items-center gap-1 border-b border-zinc-200 bg-zinc-50 px-1.5 py-1 dark:border-zinc-800 dark:bg-zinc-950">
        <ToolbarButton label="Bold" active={active.bold} onClick={() => runCommand('bold')}>
          <Bold className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton label="Italic" active={active.italic} onClick={() => runCommand('italic')}>
          <Italic className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label="Underline"
          active={active.underline}
          onClick={() => runCommand('underline')}
        >
          <Underline className="h-4 w-4" />
        </ToolbarButton>

        <ToolbarDivider />

        <ToolbarButton label="Paragraph" onClick={() => runCommand('formatBlock', '<p>')}>
          <Pilcrow className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label="Heading"
          active={active.h2}
          onClick={() => runCommand('formatBlock', '<h2>')}
        >
          <Heading2 className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label="Subheading"
          active={active.h3}
          onClick={() => runCommand('formatBlock', '<h3>')}
        >
          <Heading3 className="h-4 w-4" />
        </ToolbarButton>

        <ToolbarDivider />

        <ToolbarButton
          label="Bulleted list"
          active={active.unordered}
          onClick={() => runCommand('insertUnorderedList')}
        >
          <List className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton
          label="Numbered list"
          active={active.ordered}
          onClick={() => runCommand('insertOrderedList')}
        >
          <ListOrdered className="h-4 w-4" />
        </ToolbarButton>

        <ToolbarDivider />

        <ToolbarButton
          label="Link"
          active={linkOpen}
          onClick={() => {
            setLinkValue(currentLinkHref(editorRef.current));
            setLinkOpen((open) => !open);
          }}
        >
          <Link2 className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton label="Remove link" onClick={() => runCommand('unlink')}>
          <Unlink className="h-4 w-4" />
        </ToolbarButton>

        {allowImages ? (
          <ToolbarButton label="Insert picture" onClick={() => imageInputRef.current?.click()}>
            <ImagePlus className="h-4 w-4" />
          </ToolbarButton>
        ) : null}

        <ToolbarDivider />

        <ToolbarButton label="Clear formatting" onClick={() => runCommand('removeFormat')}>
          <RemoveFormatting className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton label="Undo" onClick={() => runCommand('undo')}>
          <Undo2 className="h-4 w-4" />
        </ToolbarButton>
        <ToolbarButton label="Redo" onClick={() => runCommand('redo')}>
          <Redo2 className="h-4 w-4" />
        </ToolbarButton>
      </div>

      {linkOpen ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-zinc-200 bg-zinc-50 px-2 py-1.5 dark:border-zinc-800 dark:bg-zinc-950">
          <label
            className="text-xs font-medium text-zinc-700 dark:text-zinc-300"
            htmlFor={`${name}-link`}
          >
            Link address
          </label>
          <input
            ref={linkInputRef}
            id={`${name}-link`}
            type="text"
            value={linkValue}
            onChange={(event) => setLinkValue(event.target.value)}
            placeholder="https://example.com"
            className="min-w-0 flex-1 rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs text-zinc-900 outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50"
            // Enter inside a form submits it; here it applies the link instead.
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                applyLink();
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                setLinkOpen(false);
              }
            }}
          />
          <button
            type="button"
            onClick={applyLink}
            className="rounded-md bg-zinc-900 px-2 py-1 text-xs font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900"
          >
            Apply
          </button>
          <button
            type="button"
            onClick={() => setLinkOpen(false)}
            className="rounded-md px-2 py-1 text-xs font-medium text-zinc-600 transition hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-900"
          >
            Cancel
          </button>
        </div>
      ) : null}

      {allowImages ? (
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          multiple
          className="sr-only"
          onChange={(event) => {
            const chosen = Array.from(event.currentTarget.files ?? []);
            // Cleared so choosing the same file again still fires a change.
            event.currentTarget.value = '';
            void insertImages(chosen);
          }}
        />
      ) : null}

      {notice ? (
        <p className="border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
          {notice}
        </p>
      ) : null}

      <div
        ref={editorRef}
        id={`${name}-editor`}
        role="textbox"
        aria-multiline="true"
        aria-labelledby={labelId}
        contentEditable
        suppressContentEditableWarning
        data-placeholder={placeholder}
        onInput={() => {
          emit();
          refreshState();
        }}
        onPaste={handlePaste}
        onKeyUp={refreshState}
        onMouseUp={refreshState}
        onFocus={refreshState}
        onBlur={emit}
        className={`${editorClasses} [&:empty]:before:text-zinc-400 [&:empty]:before:content-[attr(data-placeholder)]`}
      />

      {/* What the server action reads. Kept in step with the editor by `value`. */}
      <input type="hidden" name={name} value={value} />
    </div>
  );
}

