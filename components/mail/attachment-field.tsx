'use client';

/**
 * The file list a compose window carries, whether the files were picked or dropped.
 *
 * Both composers have one of these — the mail window (`components/mail/compose-form`) and the
 * record's "Email" dialog (`components/email-record-button`) — and they must behave identically:
 * the same ceilings, the same sentences, the same way of taking a file off the list. The list and
 * the `<input type="file">` are therefore owned here, once.
 *
 * WHY THE INPUT IS STILL THE SOURCE OF DELIVERY
 *
 * A dropped file is not in any input: the browser hands it to a `drop` event and forgets it. The
 * obvious fix — keep a `File[]` and append it to the form's `FormData` in an `onSubmit` — would put
 * the attachment data outside the form, so the action would have to be told about files it could no
 * longer see. Instead every change writes the list back into the hidden input through a
 * `DataTransfer` (`input.files` cannot be edited in place, but it can be replaced), which is what
 * the composer already did to support removing a file. The form then posts `attachments` exactly
 * as it always has, and the server needs no new contract.
 *
 * WHAT THE DROP TARGET IS
 *
 * The caller decides: it spreads `dropProps` on the element that should accept a drop (the form,
 * or the whole dialog). Two details make that safe. First, nothing happens unless the drag is
 * carrying *files* — dragging a sentence around inside the `contenteditable` body must keep
 * working, and a `preventDefault` there would eat it. Second, while the field is mounted a window
 * level guard keeps a drop that misses the target from navigating the tab to the file, which would
 * lose the draft; the drop is ignored instead, and `dropEffect = 'none'` on the cursor says so
 * before the person lets go.
 */

import { Paperclip, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { DragEvent, RefObject } from 'react';

import { formatBytes } from '@/lib/format';
import {
  ATTACHMENT_ONE_MAX,
  ATTACHMENT_TOTAL_MAX,
  ATTACHMENTS_MAX,
  checkAttachmentBatch,
} from '@/lib/mail-attachment-rules';

/** `10485760` as `10 MB`, for the hint line. */
function megabytes(bytes: number): number {
  return Math.round(bytes / (1024 * 1024));
}

/**
 * What the caller spreads on its drop target.
 *
 * Typed for a plain element rather than a form: the record dialog wants the whole `<dialog>` to
 * accept the drop, so the padding around the content accepts it too.
 */
export type AttachmentDropProps = {
  onDragEnter: (event: DragEvent<HTMLElement>) => void;
  onDragOver: (event: DragEvent<HTMLElement>) => void;
  onDragLeave: (event: DragEvent<HTMLElement>) => void;
  onDrop: (event: DragEvent<HTMLElement>) => void;
};

/** A drag is only about files; anything else (a selected sentence) is left to the browser. */
function carriesFiles(event: DragEvent<HTMLElement>): boolean {
  const types = event.dataTransfer?.types;
  if (!types) return false;
  // A `DOMStringList` in older Safari, an array elsewhere; both answer to `indexOf`.
  return Array.prototype.indexOf.call(types, 'Files') !== -1;
}

export function useAttachments({ disabled = false }: { disabled?: boolean } = {}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  /**
   * `dragenter` and `dragleave` fire for every child the pointer crosses, so one boolean flickers
   * the highlight off and on while the pointer moves over the message body. Counting them is the
   * usual fix: the highlight ends when the count returns to zero.
   */
  const dragDepth = useRef(0);

  /** Puts `next` into the input, which is the only way a `FileList` can be written to. */
  const syncInput = useCallback((next: File[]) => {
    const input = inputRef.current;
    if (!input) return;

    const carried = new DataTransfer();
    for (const file of next) carried.items.add(file);
    input.files = carried.files;
  }, []);

  /**
   * Adds what the person chose or dropped, or says why it cannot go.
   *
   * Returns whether the list changed. On a refusal the input is put back to the list that was
   * accepted: the browser has already replaced it with the new selection, and a form must never
   * post a file the list is not showing.
   */
  const addFiles = useCallback(
    (incoming: File[]): boolean => {
      if (disabled || incoming.length === 0) return false;

      // Chrome represents a dropped *folder* as a zero-byte file with no type. It cannot be read
      // and cannot be attached, so it is dropped here rather than refused as an empty file.
      const usable = incoming.filter((file) => file.size > 0);
      if (usable.length === 0) {
        setError('A folder cannot be attached. Choose a file, or zip the folder first.');
        syncInput(files);
        return false;
      }

      const next = [...files, ...usable];
      const verdict = checkAttachmentBatch(next);
      if (!verdict.ok) {
        setError(verdict.error);
        syncInput(files);
        return false;
      }

      setError(null);
      setFiles(next);
      syncInput(next);
      return true;
    },
    [disabled, files, syncInput]
  );

  const removeFile = useCallback(
    (index: number) => {
      const next = files.filter((_, position) => position !== index);
      setFiles(next);
      syncInput(next);
      // A refusal was about the list as it was; once the list changes it may no longer apply.
      setError(null);
    },
    [files, syncInput]
  );

  const endDrag = useCallback(() => {
    dragDepth.current = 0;
    setDragging(false);
  }, []);

  const dropProps: AttachmentDropProps = {
    onDragEnter: (event) => {
      if (disabled || !carriesFiles(event)) return;
      event.preventDefault();
      dragDepth.current += 1;
      setDragging(true);
    },
    onDragOver: (event) => {
      if (disabled || !carriesFiles(event)) return;
      // Without this the browser opens the file instead of dropping it.
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    },
    onDragLeave: (event) => {
      if (!carriesFiles(event)) return;
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragging(false);
    },
    onDrop: (event) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      // If a caller spreads these handlers on nested elements (a form inside a dialog), the file
      // must be added once, by the innermost handler.
      event.stopPropagation();
      endDrag();
      addFiles(Array.from(event.dataTransfer.files));
    },
  };

  /**
   * The window-level guard, there because a drop is easy to miss by a few pixels — on the header of
   * a dialog, beside the form — and the default action for a missed drop is to navigate the tab to
   * the file, which throws the draft away. A drop that does not land on the caller's target is
   * swallowed instead. Removed on unmount, so the rest of the application is untouched.
   */
  useEffect(() => {
    /** Only for a files drag: a dropped link or a selection keeps its normal behaviour. */
    const isFileDrag = (event: globalThis.DragEvent) =>
      Array.from(event.dataTransfer?.types ?? []).includes('Files');

    const onDragOver = (event: globalThis.DragEvent) => {
      if (!isFileDrag(event)) return;
      // The target's own handler runs first and prevents the default; here it has not, so the
      // pointer is over something that cannot take the file and the cursor is told so.
      if (!event.defaultPrevented) {
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
      }
    };

    const onDrop = (event: globalThis.DragEvent) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      // Nothing was accepted (otherwise the target's own handler would have stopped this), so the
      // highlight must come off: a drag that ends anywhere must never leave the overlay standing.
      endDrag();
    };

    /** Dragged out of the window and let go over another application: no `drop` arrives at all. */
    const onDragLeave = (event: globalThis.DragEvent) => {
      if (!isFileDrag(event)) return;
      if (event.relatedTarget === null) endDrag();
    };

    /** A drag cancelled in place (Escape, or the source withdrawn): nothing will be dropped. */
    const onDragEnd = (event: globalThis.DragEvent) => {
      if (!isFileDrag(event)) return;
      endDrag();
    };

    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('dragend', onDragEnd);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('dragend', onDragEnd);
    };
  }, [endDrag]);

  return {
    files,
    error,
    dragging,
    totalBytes: files.reduce((sum, file) => sum + file.size, 0),
    inputRef: inputRef as RefObject<HTMLInputElement | null>,
    addFiles,
    removeFile,
    dropProps,
    /**
     * What the input's own `onChange` hands over. Picking replaces the browser's selection rather
     * than adding to it, so the list is appended to and then written back in full.
     */
    pickFiles: (event: { currentTarget: HTMLInputElement }) =>
      addFiles(Array.from(event.currentTarget.files ?? [])),
  };
}

/**
 * The field itself: the button, the hidden input, the list and the counters.
 *
 * The input is `sr-only` rather than `hidden` because a `hidden` input keeps its label from being
 * usable; the label is the button, so one click opens the picker and whatever arrives goes through
 * `pickFiles`.
 */
export function AttachmentField({
  files,
  error,
  totalBytes,
  removeFile,
  inputRef,
  pickFiles,
  disabled = false,
}: {
  files: File[];
  error: string | null;
  totalBytes: number;
  removeFile: (index: number) => void;
  inputRef: RefObject<HTMLInputElement | null>;
  pickFiles: (event: { currentTarget: HTMLInputElement }) => void;
  disabled?: boolean;
}) {
  const inputId = useId();

  return (
    <div className="space-y-2">
      <label
        htmlFor={inputId}
        className={`inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 px-2.5 py-1.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-900 ${
          disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
        }`}
      >
        <Paperclip aria-hidden="true" size={14} />
        Attach files
      </label>
      <input
        ref={inputRef}
        id={inputId}
        name="attachments"
        type="file"
        multiple
        disabled={disabled}
        className="sr-only"
        onChange={pickFiles}
      />

      {error ? (
        <p role="alert" className="text-xs text-red-700 dark:text-red-300">
          {error}
        </p>
      ) : null}

      {files.length > 0 ? (
        <>
          <ul className="space-y-1">
            {files.map((file, index) => (
              <li
                key={`${file.name}-${index}`}
                className="flex items-center gap-2 rounded-lg border border-zinc-200 px-2 py-1 text-xs dark:border-zinc-800"
              >
                <Paperclip aria-hidden="true" size={12} className="shrink-0 text-zinc-400" />
                <span className="min-w-0 flex-1 truncate text-zinc-800 dark:text-zinc-200">
                  {file.name}
                </span>
                <span className="shrink-0 text-zinc-500 dark:text-zinc-400">
                  {formatBytes(file.size)}
                </span>
                <button
                  type="button"
                  onClick={() => removeFile(index)}
                  disabled={disabled}
                  title={`Remove ${file.name}`}
                  aria-label={`Remove ${file.name}`}
                  className="shrink-0 rounded-md p-0.5 text-zinc-500 transition hover:bg-red-50 hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-red-950/60 dark:hover:text-red-300"
                >
                  <X aria-hidden="true" size={13} />
                </button>
              </li>
            ))}
          </ul>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            {formatBytes(totalBytes)} attached, up to {megabytes(ATTACHMENT_TOTAL_MAX)} MB in total.
          </p>
        </>
      ) : (
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          Drop files on the window, or use the button. Up to {megabytes(ATTACHMENT_ONE_MAX)} MB
          each, {megabytes(ATTACHMENT_TOTAL_MAX)} MB in total, {ATTACHMENTS_MAX} files.
        </p>
      )}
    </div>
  );
}

/**
 * The "you can let go" state: drawn over the compose window while a file is held above it.
 *
 * `pointer-events-none` is not decoration — an overlay that took the pointer would fire
 * `dragleave` on the element underneath and the highlight would blink out from under the file.
 */
export function AttachmentDropOverlay({ show, label }: { show: boolean; label: string }) {
  if (!show) return null;

  return (
    <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-xl border-2 border-emerald-500/60 bg-emerald-50/70 dark:bg-emerald-950/60">
      <p className="inline-flex items-center gap-2 rounded-full border border-emerald-300 bg-white px-3 py-1.5 text-sm font-medium text-emerald-900 shadow-sm dark:border-emerald-700 dark:bg-zinc-900 dark:text-emerald-200">
        <Paperclip aria-hidden="true" size={15} />
        {label}
      </p>
    </div>
  );
}
