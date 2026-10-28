'use client';

import Link from 'next/link';
import { Pencil, Plus, X } from 'lucide-react';
import { useActionState, useState } from 'react';

import { toSearchParams, type CustomerQueryState } from '@/lib/customer-query';
import type { SavedViewRow } from '@/lib/data/types';
import { deleteViewAction, makeDefaultViewAction, saveViewAction, type ViewActionState } from '@/lib/view-actions';

const inputClasses =
  'crm-input-control w-full rounded-lg border px-2.5 py-1.5 text-sm outline-none transition';
const buttonClasses =
  'crm-secondary-button w-full rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-50';
const headerButtonClasses =
  'crm-secondary-button inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-medium transition';
const iconButtonClasses =
  'crm-secondary-button inline-flex items-center justify-center rounded-lg border p-1.5 transition';
/** Destructive twin of `buttonClasses`: hugs its label instead of filling the row. */
const dangerButtonClasses =
  'crm-danger-button inline-flex items-center rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40';

/**
 * The built-in table: no filters, default columns, default sort. The empty `view=`
 * is the explicit "no view, on purpose" marker, so a default view cannot re-apply
 * itself on arrival (see `parse`/`isPristine` in `lib/table-query.ts`).
 *
 * It is pinned above the saved views instead of being one of them: it is not
 * stored, cannot be renamed, starred or deleted, and is what the table falls back
 * to once every view is gone.
 */
const ALL_CUSTOMERS_HREF = '/customers?view=';

/** Which side of the editor is open: naming a new view, fixing an existing one, or none. */
type EditorMode = 'new' | 'edit' | null;

function itemClasses(active: boolean) {
  return `flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-sm transition ${
    active
      ? 'bg-emerald-700 font-medium text-white dark:bg-emerald-800 dark:text-white'
      : 'text-zinc-700 hover:bg-emerald-50 dark:text-zinc-200 dark:hover:bg-emerald-950/50'
  }`;
}

/**
 * Saved views live here rather than above the table: the sidebar owns the full
 * height, scrolls on its own, and keeps the editor pinned at the bottom.
 *
 * The list is links only (table state travels through the URL), and the naming
 * form appears on demand — `+ New` for an additional view, the pencil for the one
 * that is open — instead of occupying the panel all the time.
 */
export function ViewsSidebar({ views, state }: { views: SavedViewRow[]; state: CustomerQueryState }) {
  const activeView = views.find((view) => view.id === state.viewId) ?? null;
  const [mode, setMode] = useState<EditorMode>(null);
  const [name, setName] = useState('');
  const [result, saveAction, saving] = useActionState<ViewActionState, FormData>(saveViewAction, {});

  // A pending edit with nothing left to edit (the view vanished in another tab)
  // renders as no editor rather than an empty form bound to a missing id.
  const editTarget = mode === 'edit' ? activeView : null;
  const editor = mode === 'edit' && !editTarget ? null : mode;

  /**
   * While a new view is being named nothing is "selected": the table on screen is
   * the origin of the view being created, not an instance of one.
   */
  const selectedId = editor === 'new' ? null : state.viewId;

  const hiddenParams = Array.from(toSearchParams({ ...state, page: 1 }).entries()).map(([key, value], index) => (
    <input key={`${key}-${index}`} type="hidden" name={key} value={value} />
  ));

  function openNew() {
    setName('');
    setMode('new');
  }

  function openEdit() {
    if (!activeView) return;
    setName(activeView.name);
    setMode('edit');
  }

  return (
    <aside className="crm-panel flex w-64 shrink-0 flex-col overflow-hidden rounded-xl border">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-200 px-3 py-2.5 dark:border-zinc-800">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">Views</h2>
        <div className="flex items-center gap-1">
          {activeView ? (
            <button
              type="button"
              onClick={openEdit}
              className={iconButtonClasses}
              aria-label={`Edit the view “${activeView.name}”`}
              aria-expanded={editor === 'edit'}
              aria-controls={editor === 'edit' ? 'view-editor' : undefined}
              title="Edit this view"
            >
              <Pencil aria-hidden="true" size={13} strokeWidth={2.2} />
            </button>
          ) : null}
          <button
            type="button"
            onClick={openNew}
            className={headerButtonClasses}
            aria-expanded={editor === 'new'}
            aria-controls={editor === 'new' ? 'view-editor' : undefined}
            title="Start a new view from the filters and columns on screen"
          >
            <Plus aria-hidden="true" size={13} strokeWidth={2.4} />
            New
          </button>
        </div>
      </div>

      <nav aria-label="Saved views" className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
        <Link
          href={ALL_CUSTOMERS_HREF}
          className={itemClasses(!activeView)}
          aria-current={!activeView ? 'page' : undefined}
          title="Every customer: no filters, default columns and sort"
        >
          <span className="truncate">All customers</span>
        </Link>

        {/* The system row above; the reader's own views below. */}
        <hr className="mx-1 border-t border-zinc-200 dark:border-zinc-800" />

        {views.map((view) => {
          const active = view.id === selectedId;
          return (
            <Link
              key={view.id}
              href={`/customers?view=${view.id}`}
              className={itemClasses(active)}
              aria-current={active ? 'page' : undefined}
            >
              <span className="truncate" title={view.name}>
                {view.name}
              </span>
              {view.is_default ? <span title="Default view">★</span> : null}
            </Link>
          );
        })}

        {views.length === 0 ? (
          <p className="px-2 py-3 text-xs text-zinc-500 dark:text-zinc-400">
            No saved views yet. Use <span className="font-medium">+ New</span> to save this table as a view.
          </p>
        ) : null}
      </nav>

      {editor ? (
        <div id="view-editor" className="shrink-0 space-y-2 border-t border-zinc-200 p-3 dark:border-zinc-800">
          <div className="flex items-center justify-between gap-2">
            <p className="truncate text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              {editTarget ? 'Edit view' : 'New view'}
            </p>
            <button
              type="button"
              onClick={() => setMode(null)}
              className="rounded-md p-1 text-zinc-500 transition hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
              aria-label="Close the view editor"
            >
              <X aria-hidden="true" size={14} />
            </button>
          </div>

          {/* The form carries the table state as hidden fields, so what is on the
              screen is exactly what gets saved: filters, columns, sort and size. */}
          <form action={saveAction} className="space-y-2">
            {hiddenParams}
            <input type="hidden" name="viewId" value={editTarget?.id ?? ''} />
            <input
              name="viewName"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Name this view…"
              aria-label="View name"
              autoFocus
              className={inputClasses}
            />
            <button type="submit" className={buttonClasses} disabled={saving}>
              {saving ? 'Saving…' : editTarget ? 'Save changes' : 'Save view'}
            </button>
          </form>

          {editTarget ? (
            <div className="flex gap-2">
              <form action={makeDefaultViewAction} className="flex-1">
                {hiddenParams}
                <input type="hidden" name="viewId" value={editTarget.id} />
                <button type="submit" className={buttonClasses} disabled={editTarget.is_default === 1}>
                  {editTarget.is_default === 1 ? '★ Default' : 'Make default'}
                </button>
              </form>

              <form
                action={deleteViewAction}
                onSubmit={(event) => {
                  if (!window.confirm(`Delete the view “${editTarget.name}”?`)) event.preventDefault();
                }}
              >
                <input type="hidden" name="viewId" value={editTarget.id} />
                <button type="submit" className={dangerButtonClasses}>
                  Delete
                </button>
              </form>
            </div>
          ) : null}

          {result.error ? <p className="text-xs text-red-600 dark:text-red-400">{result.error}</p> : null}
        </div>
      ) : null}
    </aside>
  );
}
