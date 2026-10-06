'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';

import { searchCatalogueAction } from '@/lib/quote-actions';
import type { CatalogueItemOption } from '@/lib/data/types';

const inputClasses =
  'crm-input-control w-full rounded-lg border px-2 py-1.5 text-sm outline-none transition';
const errorInputClasses = 'border-red-400 dark:border-red-700';

/** The list's own ceiling, the gap under the field, and the margin to the window edge. */
const listMaxHeight = 256;
const listGap = 4;
const listEdge = 8;
const listMinWidth = 320;

/** Where the list sits while it is open: viewport coordinates, in pixels. */
type DropPosition = { top: number; left: number; width: number; maxHeight: number };

/**
 * Where the list has to sit for the field that opened it.
 *
 * The picker lives in the line-item table, whose `overflow-x-auto` box clips anything
 * that leaves a cell — a list laid out inside the cell is cut off at the table's edge.
 * The list is therefore portalled to the document and pinned to the field's viewport
 * rectangle instead: it drops below the field whenever there is room, flips above it
 * when there is not, and is never allowed past the edge of the window.
 */
function dropPositionFor(anchor: HTMLElement): DropPosition {
  const rect = anchor.getBoundingClientRect();
  const below = window.innerHeight - rect.bottom - listGap - listEdge;
  const above = rect.top - listGap - listEdge;
  const flip = below < listMaxHeight && above > below;
  // The list takes the room the better side has, and stays at least a few rows tall.
  const maxHeight = Math.max(96, Math.min(listMaxHeight, flip ? above : below));
  const width = Math.max(rect.width, listMinWidth);
  const preferredTop = flip ? rect.top - listGap - maxHeight : rect.bottom + listGap;

  return {
    // Clamped, so even a window shorter than the list shows its first rows.
    top: Math.max(listEdge, Math.min(preferredTop, window.innerHeight - maxHeight - listEdge)),
    left: Math.min(
      Math.max(listEdge, rect.left),
      Math.max(listEdge, window.innerWidth - width - listEdge)
    ),
    width,
    maxHeight,
  };
}

/**
 * The line's item picker: a catalogue product or service, or free text.
 *
 * The catalogue holds thousands of rows, so this searches on demand (a 200 ms
 * debounce, 20 rows at a time) exactly like the customer picker — nothing is shipped
 * into the page. Unlike that picker it also accepts text that matches nothing, which
 * is how the legacy quotes wrote one-off lines such as `Environmental Note`: type
 * and leave the field, and the line is stored as free text.
 *
 * The list itself is portalled out of the table and pinned to the field, so the
 * line-item scroller can never clip it (see `dropPositionFor`).
 */
export function QuoteCataloguePicker({
  value,
  onSelect,
  onText,
  invalid,
}: {
  /** The item name currently on the line (a catalogue name, or typed text). */
  value: string;
  /** A catalogue row was chosen: it takes over the name and the money cells. */
  onSelect: (item: CatalogueItemOption) => void;
  /** The text was edited by hand: the line becomes free text. */
  onText: (text: string) => void;
  invalid?: boolean;
}) {
  const [term, setTerm] = useState(value);
  const [options, setOptions] = useState<CatalogueItemOption[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [highlight, setHighlight] = useState(0);
  /** Only the newest search may write its results, so a slow reply cannot win. */
  const requestId = useRef(0);
  const boxRef = useRef<HTMLDivElement | null>(null);
  /** The field the list is pinned to, and the portalled list itself. */
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const [drop, setDrop] = useState<DropPosition | null>(null);
  /** One list per row, so the input can point at its own listbox. */
  const listboxId = useId();

  // The parent can change the name without this field being touched (a pick, a
  // reset). React's own pattern for that is to adjust the state while rendering:
  // the echoed value always equals what is typed, so this never fights the keyboard
  // — it only catches a change the field did not make itself.
  const [lastValue, setLastValue] = useState(value);
  if (lastValue !== value) {
    setLastValue(value);
    setTerm(value);
  }

  /**
   * Opens the list under the field. The position is read from the field at the moment
   * it opens, then kept in step by the listeners below while anything scrolls.
   */
  const openList = () => {
    const anchor = inputRef.current;
    if (anchor) setDrop(dropPositionFor(anchor));
    setOpen(true);
  };

  // Debounced on-demand search. An empty term lists the first page of the catalogue.
  useEffect(() => {
    if (!open) return;

    const id = ++requestId.current;

    const timer = setTimeout(() => {
      setLoading(true);
      void searchCatalogueAction(term)
        .then((results) => {
          if (id !== requestId.current) return;
          setOptions(results);
          setHighlight(0);
        })
        .finally(() => {
          if (id === requestId.current) setLoading(false);
        });
    }, 200);

    return () => clearTimeout(timer);
  }, [term, open]);

  // A click anywhere else closes the list; what was typed stays on the line.
  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      // The list is portalled out of this box, so it counts as "inside" as well.
      if (boxRef.current?.contains(target) || listRef.current?.contains(target)) return;
      setOpen(false);
    };

    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  // Follow the field while the page or the table travels under it — the table has its own
  // scroller, which is why the listener is on the capture phase.
  useEffect(() => {
    if (!open) return;

    const reposition = () => {
      const anchor = inputRef.current;
      if (anchor) setDrop(dropPositionFor(anchor));
    };

    window.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);
    return () => {
      window.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', reposition);
    };
  }, [open]);

  const choose = (option: CatalogueItemOption) => {
    setTerm(option.name);
    setOpen(false);
    onSelect(option);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) openList();
      setHighlight((index) => Math.min(index + 1, Math.max(0, options.length - 1)));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlight((index) => Math.max(0, index - 1));
      return;
    }
    if (event.key === 'Enter') {
      const option = options[highlight];
      if (open && option) {
        // Enter picks an item instead of submitting the half-filled form.
        event.preventDefault();
        choose(option);
      }
      return;
    }
    if (event.key === 'Escape') setOpen(false);
  };

  return (
    <div ref={boxRef} className="relative">
      <input
        ref={inputRef}
        value={term}
        placeholder="Search the catalogue…"
        autoComplete="off"
        role="combobox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-autocomplete="list"
        aria-invalid={invalid || undefined}
        onFocus={openList}
        onChange={(event) => {
          setTerm(event.target.value);
          openList();
          // Typing means a free-text line until a catalogue row is picked.
          onText(event.target.value);
        }}
        onKeyDown={onKeyDown}
        className={`${inputClasses} ${invalid ? errorInputClasses : ''}`}
      />

      {/*
        The list is portalled to the document and pinned to the field, so the line-item
        table's scroller — which clips anything leaving a cell — cannot hide it.
      */}
      {open && drop
        ? createPortal(
            <ul
              ref={listRef}
              id={listboxId}
              role="listbox"
              aria-label="Matching catalogue items"
              style={{
                top: drop.top,
                left: drop.left,
                width: drop.width,
                maxHeight: drop.maxHeight,
              }}
              className="fixed z-50 overflow-y-auto rounded-lg border border-zinc-200 bg-white py-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
            >
              {loading && options.length === 0 ? (
                <li className="px-3 py-2 text-sm text-zinc-500 dark:text-zinc-400">Searching…</li>
              ) : null}

              {!loading && options.length === 0 ? (
                <li className="px-3 py-2 text-sm text-zinc-500 dark:text-zinc-400">
                  No catalogue match — what you type is kept as free text.
                </li>
              ) : null}

              {options.map((option, index) => (
                <li
                  key={`${option.kind}-${option.id}`}
                  role="option"
                  aria-selected={index === highlight}
                  // Keep focus in the input so the click lands before the list closes.
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setHighlight(index)}
                  onClick={() => choose(option)}
                  className={`flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-sm ${
                    index === highlight ? 'bg-zinc-100 dark:bg-zinc-800' : ''
                  }`}
                >
                  <span className="truncate text-zinc-900 dark:text-zinc-100">{option.name}</span>
                  <span className="shrink-0 text-xs text-zinc-500 dark:text-zinc-400">
                    {option.kind === 'PRODUCT' ? 'Product' : 'Service'}
                    {option.reference ? ` #${option.reference}` : ''}
                  </span>
                </li>
              ))}
            </ul>,
            document.body
          )
        : null}
    </div>
  );
}
