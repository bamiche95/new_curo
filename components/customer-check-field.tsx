'use client';

import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';

import { findCustomerDuplicatesAction } from '@/lib/customer-actions';
import {
  TIER_LABELS,
  isBlockingTier,
  signalSummary,
  tierRank,
  type DuplicateMatch,
} from '@/lib/customer-duplicates';

const labelClasses = 'block text-sm font-medium text-zinc-700 dark:text-zinc-300';
const inputClasses =
  'crm-input-control mt-1 w-full rounded-lg border px-3 py-2 text-sm outline-none transition';
const errorInputClasses = 'border-red-400 dark:border-red-700';

/** How long typing settles before the check runs. */
const DEBOUNCE_MS = 250;

/** The form fields that change the answer; anything else is not worth a round trip. */
const CHECK_FIELDS = new Set(['name', 'email', 'phone', 'postcode']);

/**
 * The live matches, plus the ones the server rejected the last submit with.
 *
 * The server's candidates win on a shared id: they are the ones that actually blocked,
 * so their tier and reasons are the ones the form must keep showing.
 */
function mergeMatches(live: DuplicateMatch[], blocked: DuplicateMatch[]): DuplicateMatch[] {
  if (blocked.length === 0) return live;

  const byId = new Map<string, DuplicateMatch>();
  for (const match of live) byId.set(match.id, match);
  for (const match of blocked) byId.set(match.id, match);

  return [...byId.values()].sort(
    (left, right) =>
      tierRank(left.tier) - tierRank(right.tier) || left.name.localeCompare(right.name)
  );
}

/**
 * The account-name field on the create form, with the duplicate check built in.
 *
 * It is the name input plus the panel under it, and it is deliberately one component:
 * the check needs the name, email, phone *and* postcode, which live in sibling fields it
 * does not own. Rather than lifting all four into React state (they are plain uncontrolled
 * inputs, as everywhere else in this form), the component listens for `input` events on
 * the form it sits in and reads the current values with `FormData` when the debounce
 * fires. That keeps the rest of the form exactly as it was.
 *
 * Matching is the shared rule in `lib/customer-duplicates.ts`, run server-side, so this
 * panel and the guard inside `createCustomerRecord` cannot disagree. Tier A blocks the
 * submit until the reader ticks "this is a separate account"; B–E only inform.
 */
export function CustomerCheckField({
  defaultValue,
  invalid = false,
  candidates,
  confirmed = false,
}: {
  defaultValue: string;
  /** Highlights the field when the server rejected it. */
  invalid?: boolean;
  /** Tier A matches the server rejected the last submit with. */
  candidates?: DuplicateMatch[];
  /** Whether that rejected submit carried the confirmation tick. */
  confirmed?: boolean;
}) {
  /** Results of the live check; `null` until one has run. */
  const [liveMatches, setLiveMatches] = useState<DuplicateMatch[] | null>(null);
  const [hasChecked, setHasChecked] = useState(false);
  const [loading, setLoading] = useState(false);
  /** True once the reader has said "none of these" for the values on screen. */
  const [dismissed, setDismissed] = useState(false);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  /** Only the newest check may write its results, so a slow reply cannot win. */
  const requestId = useRef(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);

  // Debounced on-demand check, driven by the form's own input events. Every state update
  // happens inside the timer or the promise callback, never in the effect body.
  useEffect(() => {
    const input = inputRef.current;
    const form = input?.form;
    if (!form) return;

    let timer: number | undefined;

    const runCheck = () => {
      const data = new FormData(form);
      const values = {
        name: String(data.get('name') ?? ''),
        email: String(data.get('email') ?? ''),
        phone: String(data.get('phone') ?? ''),
        postcode: String(data.get('postcode') ?? ''),
      };

      // Nothing worth asking about yet; the server guard would answer the same. Clearing
      // the old answer matters when the name is emptied again, or the panel lies.
      if (values.name.trim().length < 2 && values.email.trim() === '' && values.phone.trim() === '') {
        // Bump the id so an in-flight answer is ignored, and drop its spinner with it.
        requestId.current += 1;
        setLoading(false);
        setLiveMatches([]);
        setHasChecked(false);
        setOpen(false);
        return;
      }

      const id = ++requestId.current;
      setLoading(true);

      void findCustomerDuplicatesAction(values)
        .then((results) => {
          if (id !== requestId.current) return;
          setLiveMatches(results);
          setHasChecked(true);
          setDismissed(false);
          setHighlight(0);
          // Offer the list only while the name is being typed, not after moving on.
          setOpen(results.length > 0 && document.activeElement === inputRef.current);
        })
        .catch(() => {
          // A failed check must never stop the form being filled in: the submit guard
          // runs the same rule server-side and is the one that cannot be skipped.
        })
        .finally(() => {
          if (id === requestId.current) setLoading(false);
        });
    };

    const onInput = (event: Event) => {
      const target = event.target as HTMLInputElement | null;
      if (!target || !CHECK_FIELDS.has(target.name)) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(runCheck, DEBOUNCE_MS);
    };

    form.addEventListener('input', onInput);
    return () => {
      form.removeEventListener('input', onInput);
      window.clearTimeout(timer);
    };
  }, []);

  // A click anywhere else closes the list.
  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) setOpen(false);
    };

    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  const matches = mergeMatches(liveMatches ?? [], candidates ?? []);
  const blocking = matches.filter((match) => isBlockingTier(match.tier));
  const shown = matches.slice(0, 6);
  /** Remounts the tick when a different set of accounts blocks, clearing a stale tick. */
  const blockingKey = blocking.map((match) => match.id).join(',');

  const carryOn = () => {
    setDismissed(true);
    setOpen(false);
    inputRef.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!dismissed && shown.length > 0) setOpen(true);
      setHighlight((index) => Math.min(index + 1, Math.max(0, shown.length - 1)));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlight((index) => Math.max(index - 1, 0));
      return;
    }
    if (event.key === 'Enter') {
      const match = shown[highlight];
      // Enter opens the highlighted account instead of submitting the half-filled form.
      if (open && match) {
        event.preventDefault();
        window.open(`/customers/${match.id}`, '_blank', 'noopener,noreferrer');
      }
      return;
    }
    if (event.key === 'Escape') setOpen(false);
  };

  return (
    <div ref={boxRef} className="relative">
      <label className={labelClasses} htmlFor="name">
        Account name <span className="text-red-600 dark:text-red-400">*</span>
      </label>

      <input
        id="name"
        name="name"
        ref={inputRef}
        defaultValue={defaultValue}
        maxLength={255}
        required
        autoComplete="off"
        role="combobox"
        aria-expanded={open}
        aria-controls="customer-duplicate-listbox"
        aria-autocomplete="list"
        aria-invalid={invalid || undefined}
        onFocus={() => {
          if (!dismissed) setOpen(shown.length > 0);
        }}
        onChange={() => setDismissed(false)}
        onKeyDown={onKeyDown}
        className={`${inputClasses} ${invalid ? errorInputClasses : ''}`}
      />

      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
        Checked as you type against every account’s name, email, phone and postcode.
      </p>

      {open ? (
        <ul
          id="customer-duplicate-listbox"
          role="listbox"
          aria-label="Possible duplicate customers"
          className="absolute z-40 mt-1 max-h-72 w-full overflow-y-auto rounded-lg border border-zinc-200 bg-white py-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
        >
          {shown.map((match, index) => (
            <li
              key={match.id}
              role="option"
              aria-selected={index === highlight}
              // Keep focus in the input so the click lands before the list closes.
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setHighlight(index)}
              className={index === highlight ? 'bg-zinc-100 dark:bg-zinc-800' : ''}
            >
              <a
                href={`/customers/${match.id}`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium text-zinc-900 dark:text-zinc-100">
                    {match.name}
                  </span>
                  <span className="block text-xs text-zinc-500 dark:text-zinc-400">
                    {TIER_LABELS[match.tier]} · {signalSummary(match.signals)}
                  </span>
                </span>
                <span className="shrink-0 text-xs text-zinc-500 dark:text-zinc-400">
                  #{match.account_no}
                </span>
              </a>
            </li>
          ))}

          <li>
            <button
              type="button"
              onClick={carryOn}
              className="w-full border-t border-zinc-200 px-3 py-2 text-left text-xs text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              None of these — carry on
            </button>
          </li>
        </ul>
      ) : null}

      {blocking.length > 0 ? (
        <div
          role="status"
          className="mt-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100"
        >
          <p className="font-medium">This looks like an existing account.</p>
          <ul className="mt-1 space-y-0.5">
            {blocking.slice(0, 3).map((match) => (
              <li key={match.id}>
                <a
                  href={`/customers/${match.id}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium underline"
                >
                  {match.name}
                </a>{' '}
                <span className="text-xs">
                  #{match.account_no} · {signalSummary(match.signals)}
                </span>
              </li>
            ))}
          </ul>
          <label key={blockingKey} className="mt-2 flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              name="confirmDuplicate"
              value="1"
              defaultChecked={confirmed}
              className="mt-0.5 h-4 w-4 shrink-0"
            />
            <span>I’ve checked — this is a separate account.</span>
          </label>
        </div>
      ) : matches.length > 0 ? (
        <div
          role="status"
          className="mt-2 rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-sm text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
        >
          <p className="font-medium">Possible matches — check before creating.</p>
          <ul className="mt-1 space-y-0.5">
            {matches.slice(0, 3).map((match) => (
              <li key={match.id}>
                <a
                  href={`/customers/${match.id}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline"
                >
                  {match.name}
                </a>{' '}
                <span className="text-xs text-zinc-500 dark:text-zinc-400">
                  #{match.account_no} · {signalSummary(match.signals)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : loading ? (
        <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">Checking for duplicates…</p>
      ) : hasChecked ? (
        <p className="mt-2 text-xs text-green-700 dark:text-green-400">
          No possible duplicates found.
        </p>
      ) : null}
    </div>
  );
}




