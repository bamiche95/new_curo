'use client';

import { useEffect, useId, useRef } from 'react';
import type { DragEvent, ReactNode } from 'react';
import { X } from 'lucide-react';

/** The three modal widths, as the class strings Tailwind can see at build time. */
const WIDTHS = {
  md: 'w-[min(40rem,calc(100vw-2rem))]',
  lg: 'w-[min(56rem,calc(100vw-2rem))]',
  xl: 'w-[min(72rem,calc(100vw-2rem))]',
} as const;

/**
 * A modal built on the native `<dialog>` element.
 *
 * Render it only while it should be on screen: on mount it opens itself with
 * `showModal()`, which lifts it into the top layer (the dashboard's scrollable
 * `<main>` would clip a hand-rolled overlay), traps focus and closes on Escape.
 * Escape and a backdrop click both report through `onClose`, so the caller
 * unmounts it the one way. The close button is deliberately last in the DOM:
 * `showModal()` focuses the first focusable element, which is then the content's
 * own first field or button rather than the ✕.
 */
export function Dialog({
  title,
  description,
  onClose,
  children,
  width = 'md',
  dropProps,
  closeLabel = 'Close',
  footer,
}: {
  title: string;
  description?: string;
  onClose: () => void;
  children: ReactNode;
  /**
   * How wide the modal opens. `md` fits a form, `lg` a table, `xl` a previewed file —
   * the smallest that does the job, because a dialog is a detour, not a page.
   */
  width?: 'md' | 'lg' | 'xl';
  /**
   * Handlers for a drag that ends anywhere on the dialog, spread onto the `<dialog>` itself.
   *
   * Typed for this element so a caller passing the attachment field's handlers (typed for a plain
   * element) still fits, and declared here without importing them: a dialog is used by forms that
   * have nothing to do with files, and it should not grow a dependency on the one that does.
   */
  dropProps?: {
    onDragEnter?: (event: DragEvent<HTMLDialogElement>) => void;
    onDragOver?: (event: DragEvent<HTMLDialogElement>) => void;
    onDragLeave?: (event: DragEvent<HTMLDialogElement>) => void;
    onDrop?: (event: DragEvent<HTMLDialogElement>) => void;
  };
  /**
   * What the ✕ is called for a screen reader. The default is right for a form; a dialog that
   * is a reminder says what closing it means instead.
   */
  closeLabel?: string;
  /**
   * A row of actions under the content, separated by a rule. Optional, because most dialogs
   * end with the buttons their form draws; a reminder has no form and needs its own.
   */
  footer?: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      {...dropProps}
      // A backdrop click targets the dialog element itself; the content sits in
      // its own padded box, so a click inside it never reaches this handler.
      onClick={(event) => {
        if (event.target === dialogRef.current) onClose();
      }}
      aria-labelledby={titleId}
      className={`crm-dialog m-auto max-h-[calc(100dvh-2rem)] ${WIDTHS[width]} overflow-y-auto rounded-2xl border p-0 text-zinc-900 dark:text-zinc-50`}
    >
      <div>
        <div className="crm-dialog-heading relative border-b px-6 py-5 pr-16">
          <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-emerald-800 dark:text-emerald-300">
            Curo workspace
          </p>
          <h2 id={titleId} className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">
            {title}
          </h2>
          {description ? <p className="mt-1 text-sm leading-6 text-zinc-600 dark:text-zinc-400">{description}</p> : null}

          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            className="crm-secondary-button absolute right-4 top-4 grid size-9 place-items-center rounded-lg border transition"
          >
            <X aria-hidden="true" size={17} />
          </button>
        </div>

        <div className="p-6">{children}</div>

        {footer ? (
          <div className="border-t border-zinc-200 px-6 py-4 dark:border-zinc-800">{footer}</div>
        ) : null}
      </div>
    </dialog>
  );
}