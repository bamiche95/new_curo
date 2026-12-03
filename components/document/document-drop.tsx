'use client';

/**
 * Dropping a file onto a documents surface.
 *
 * The customer's Documents tab, the upload form and the documents index all accept a
 * dropped file, and they must behave identically: nothing happens unless the drag is
 * carrying *files*, one file is taken (a document is one file), and a drag that misses
 * the target never navigates the tab to the file — which would lose whatever was typed.
 *
 * The same arrangement as the mail composer's `useAttachments`: the caller spreads
 * `dropProps` on the element that should accept the drop and draws
 * `<DocumentDropOverlay />` over it while `dragging` is true. The overlay is
 * `pointer-events-none` on purpose — one that took the pointer would fire `dragleave` on
 * the element underneath and the highlight would blink out from under the file.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { Upload } from 'lucide-react';

/** What the caller spreads on its drop target. */
export type DocumentDropProps = {
  onDragEnter: (event: DragEvent<HTMLElement>) => void;
  onDragOver: (event: DragEvent<HTMLElement>) => void;
  onDragLeave: (event: DragEvent<HTMLElement>) => void;
  onDrop: (event: DragEvent<HTMLElement>) => void;
};

/** A drag is only about files; dragging a selection around is left to the browser. */
function carriesFiles(event: DragEvent<HTMLElement>): boolean {
  const types = event.dataTransfer?.types;
  if (!types) return false;
  // A `DOMStringList` in older Safari, an array elsewhere; both answer to `indexOf`.
  return Array.prototype.indexOf.call(types, 'Files') !== -1;
}

export function useDocumentDrop(
  onFile: (file: File) => void,
  { enabled = true }: { enabled?: boolean } = {}
) {
  const [dragging, setDragging] = useState(false);

  /**
   * `dragenter` and `dragleave` fire for every child the pointer crosses, so one boolean
   * flickers the highlight off and on while the pointer moves across a table. Counting
   * them is the usual fix: the highlight ends when the count returns to zero.
   */
  const depth = useRef(0);

  /** The handler of the latest render, so the props below never have to change. */
  const handler = useRef(onFile);
  useEffect(() => {
    handler.current = onFile;
  });

  const endDrag = useCallback(() => {
    depth.current = 0;
    setDragging(false);
  }, []);

  const dropProps: DocumentDropProps = {
    onDragEnter: (event) => {
      if (!enabled || !carriesFiles(event)) return;
      event.preventDefault();
      depth.current += 1;
      setDragging(true);
    },
    onDragOver: (event) => {
      if (!enabled || !carriesFiles(event)) return;
      // Without this the browser opens the file instead of dropping it.
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    },
    onDragLeave: (event) => {
      if (!carriesFiles(event)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setDragging(false);
    },
    onDrop: (event) => {
      if (!enabled || !carriesFiles(event)) return;
      event.preventDefault();
      // If the handlers sit on nested elements (a drop zone inside the page wrapper), the
      // file must be taken once, by the innermost one.
      event.stopPropagation();
      endDrag();
      const file = event.dataTransfer.files[0];
      if (file) handler.current(file);
    },
  };

  /**
   * The window-level guard. A drop is easy to miss by a few pixels, and the browser's
   * default for a missed drop is to navigate the tab to the file — losing a half-typed
   * form. A drag that does not land on the caller's target is swallowed instead, and the
   * cursor says so before the person lets go. Removed on unmount.
   */
  useEffect(() => {
    const isFileDrag = (event: globalThis.DragEvent) =>
      Array.from(event.dataTransfer?.types ?? []).includes('Files');

    const onDragOver = (event: globalThis.DragEvent) => {
      if (!isFileDrag(event) || event.defaultPrevented) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
    };

    const onDrop = (event: globalThis.DragEvent) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      // Nothing was accepted — the target's own handler stops that case — so the
      // highlight must come off: a drag that ends anywhere may not leave it standing.
      endDrag();
    };

    /** Dragged out of the window and let go over another application: no `drop` at all. */
    const onDragLeave = (event: globalThis.DragEvent) => {
      if (isFileDrag(event) && event.relatedTarget === null) endDrag();
    };

    /** A drag cancelled in place (Escape, or the source withdrawn): nothing will drop. */
    const onDragEnd = (event: globalThis.DragEvent) => {
      if (isFileDrag(event)) endDrag();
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

  return { dragging, dropProps, endDrag };
}

/** The "you can let go" state, drawn over whatever accepts the drop. */
export function DocumentDropOverlay({ show, label }: { show: boolean; label: string }) {
  if (!show) return null;

  return (
    <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center rounded-xl border-2 border-emerald-500/60 bg-emerald-50/70 dark:bg-emerald-950/60">
      <p className="inline-flex items-center gap-2 rounded-full border border-emerald-300 bg-white px-3 py-1.5 text-sm font-medium text-emerald-900 shadow-sm dark:border-emerald-700 dark:bg-zinc-900 dark:text-emerald-200">
        <Upload aria-hidden="true" size={15} />
        {label}
      </p>
    </div>
  );
}
