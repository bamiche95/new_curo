'use client';

import { useEffect, useMemo, useState } from 'react';

import { QuoteCataloguePicker } from '@/components/quote-catalogue-picker';
import {
  catalogueAmountFor,
  emptyQuoteLine,
  quoteAmountValue,
  quoteMoneyColumns,
  type QuoteLayout,
  type QuoteLineValues,
  type QuoteMoneyCell,
} from '@/lib/quote-layout';
import type { CatalogueItemOption } from '@/lib/data/types';

/** A row in the editor: the line it will store, plus a key that survives reordering. */
type DraftLine = QuoteLineValues & { uid: string };

let lineCounter = 0;
function nextUid(): string {
  lineCounter += 1;
  return `quote-line-${lineCounter}`;
}

function draftOf(line: QuoteLineValues = emptyQuoteLine()): DraftLine {
  return { ...line, uid: nextUid() };
}

const cellClasses =
  'crm-input-control w-full rounded-lg border px-2 py-1.5 text-sm outline-none transition';
const rowButtonClasses =
  'crm-secondary-button rounded-md border px-2 py-0.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40';

/**
 * The line-item table of a quote.
 *
 * The columns come from the type's layout — `Bin size · Cost · Transport` for waste,
 * `Price PMT · Transport` for hazardous, `Bin size · Transport · Revenue PMT` for
 * metal — with the item and description cells leading every one of them, exactly as
 * the legacy documents print them.
 *
 * Picking a catalogue item fills the name and any money cell the layout maps to it;
 * typing a name that matches nothing keeps the line as free text (the legacy quotes
 * carry lines such as `Environmental Note`). The rows travel to the Server Action as
 * one JSON field, and the data layer normalises them against the same layout, so a
 * stale column can never be written.
 *
 * `initialLines` is how the edit screen opens on a quote that already exists: the rows
 * arrive already normalised against the type's layout, so they are the cells the
 * document prints, ready to be adjusted.
 */
export function QuoteLinesEditor({
  layout,
  error,
  onTotalChange,
  initialLines,
}: {
  layout: QuoteLayout;
  /** The server's complaint about the lines, shown under the table. */
  error?: string;
  /** The running total of the money cells, so the amount box can offer it. */
  onTotalChange?: (total: number | null) => void;
  /** A saved quote's lines, so the edit screen opens on what it already prints. */
  initialLines?: QuoteLineValues[];
}) {
  const [rows, setRows] = useState<DraftLine[]>(() =>
    initialLines && initialLines.length > 0
      ? initialLines.map((line) => draftOf(line))
      : [draftOf()]
  );

  const update = (uid: string, patch: (row: DraftLine) => DraftLine) =>
    setRows((current) => current.map((row) => (row.uid === uid ? patch(row) : row)));

  const setText = (uid: string, key: string, value: string) =>
    update(uid, (row) => ({ ...row, texts: { ...row.texts, [key]: value } }));

  const setMoney = (uid: string, key: string, patch: Partial<QuoteMoneyCell>) =>
    update(uid, (row) => {
      const cell = row.money[key] ?? { amount: '', note: '' };
      return { ...row, money: { ...row.money, [key]: { ...cell, ...patch } } };
    });

  /** A catalogue pick fills the name, and any money cell the layout maps to it. */
  const pickItem = (uid: string, item: CatalogueItemOption) =>
    update(uid, (row) => {
      const money = { ...row.money };
      for (const column of quoteMoneyColumns(layout)) {
        // Never overwrite a price that was typed or picked before.
        if (money[column.key]?.amount) continue;
        const amount = catalogueAmountFor(column, item);
        if (amount) money[column.key] = { amount, note: money[column.key]?.note ?? '' };
      }

      return {
        ...row,
        itemName: item.name,
        itemType: item.kind,
        productId: item.kind === 'PRODUCT' ? item.id : null,
        serviceId: item.kind === 'SERVICE' ? item.id : null,
        money,
      };
    });

  /** Typing over a picked item turns the line back into free text. */
  const freeText = (uid: string, text: string) =>
    update(uid, (row) =>
      row.itemType === 'FREE' && row.itemName === text
        ? row
        : { ...row, itemName: text, itemType: 'FREE', productId: null, serviceId: null }
    );

  const addRow = () => setRows((current) => [...current, draftOf()]);

  /** Duplicates a row directly under itself, so a repeated line is one click. */
  const duplicateRow = (uid: string) =>
    setRows((current) => {
      const index = current.findIndex((row) => row.uid === uid);
      if (index === -1) return current;
      const copy = { ...current[index], uid: nextUid() };
      return [...current.slice(0, index + 1), copy, ...current.slice(index + 1)];
    });

  const removeRow = (uid: string) =>
    // The last row is emptied rather than removed: a quote needs at least one line.
    setRows((current) =>
      current.length === 1 ? [draftOf()] : current.filter((row) => row.uid !== uid)
    );

  const moveRow = (uid: string, delta: number) =>
    setRows((current) => {
      const index = current.findIndex((row) => row.uid === uid);
      const target = index + delta;
      if (index === -1 || target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });

  /** The sum of the money cells, or null when none of them holds a number. */
  const total = useMemo(() => {
    let sum = 0;
    let found = false;
    for (const row of rows) {
      for (const column of quoteMoneyColumns(layout)) {
        const value = quoteAmountValue(row.money[column.key]?.amount);
        if (value === null) continue;
        sum += value;
        found = true;
      }
    }
    return found ? sum : null;
  }, [rows, layout]);

  useEffect(() => {
    onTotalChange?.(total);
  }, [total, onTotalChange]);

  /**
   * What the Server Action reads: each row without its editor-only key. Cells that
   * belong to a previous layout are still sent, and dropped by the data layer.
   */
  const payload = useMemo(
    () =>
      JSON.stringify(
        rows.map((row) => ({
          itemName: row.itemName,
          itemType: row.itemType,
          productId: row.productId,
          serviceId: row.serviceId,
          description: row.description,
          texts: row.texts,
          money: row.money,
        }))
      ),
    [rows]
  );

  const textColumns = layout.columns.filter((column) => column.kind === 'TEXT');
  const moneyColumns = quoteMoneyColumns(layout);

  return (
    <div className="space-y-3">
      <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
        <table className="w-full min-w-[56rem] border-collapse text-sm">
          <thead className="bg-zinc-50 text-left text-xs font-medium uppercase tracking-wide text-zinc-500 dark:bg-zinc-900 dark:text-zinc-400">
            <tr>
              {layout.columns.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  style={{ width: column.width }}
                  className="border-b border-zinc-200 px-3 py-2 dark:border-zinc-800"
                >
                  {column.label}
                </th>
              ))}
              <th scope="col" className="w-24 border-b border-zinc-200 px-3 py-2 dark:border-zinc-800" />
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {rows.map((row, index) => (
              <tr key={row.uid} className="align-top">
                {layout.columns.map((column) => (
                  <td key={column.key} className="px-3 py-2">
                    {column.kind === 'ITEM' ? (
                      <QuoteCataloguePicker
                        value={row.itemName}
                        invalid={Boolean(error)}
                        onSelect={(item) => pickItem(row.uid, item)}
                        onText={(text) => freeText(row.uid, text)}
                      />
                    ) : null}

                    {column.kind === 'DESCRIPTION' ? (
                      <textarea
                        value={row.description}
                        rows={2}
                        placeholder="Describe the work…"
                        onChange={(event) =>
                          update(row.uid, (current) => ({
                            ...current,
                            description: event.target.value,
                          }))
                        }
                        className={`${cellClasses} resize-y`}
                      />
                    ) : null}

                    {column.kind === 'TEXT' ? (
                      <input
                        value={row.texts[column.key] ?? ''}
                        placeholder={column.label}
                        onChange={(event) => setText(row.uid, column.key, event.target.value)}
                        className={cellClasses}
                      />
                    ) : null}

                    {column.kind === 'MONEY' ? (
                      <div className="space-y-1">
                        <input
                          value={row.money[column.key]?.amount ?? ''}
                          placeholder="£0.00"
                          onChange={(event) =>
                            setMoney(row.uid, column.key, { amount: event.target.value })
                          }
                          className={cellClasses}
                        />
                        <input
                          value={row.money[column.key]?.note ?? ''}
                          placeholder="per tonne disposal (min 3T)"
                          onChange={(event) =>
                            setMoney(row.uid, column.key, { note: event.target.value })
                          }
                          className={`${cellClasses} text-xs`}
                        />
                      </div>
                    ) : null}
                  </td>
                ))}

                <td className="px-3 py-2">
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      className={rowButtonClasses}
                      onClick={() => moveRow(row.uid, -1)}
                      disabled={index === 0}
                      aria-label="Move line up"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className={rowButtonClasses}
                      onClick={() => moveRow(row.uid, 1)}
                      disabled={index === rows.length - 1}
                      aria-label="Move line down"
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className={rowButtonClasses}
                      onClick={() => duplicateRow(row.uid)}
                    >
                      Copy
                    </button>
                    <button
                      type="button"
                      className={rowButtonClasses}
                      onClick={() => removeRow(row.uid)}
                    >
                      Remove
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={addRow}
          className="crm-secondary-button rounded-lg border px-3 py-1.5 text-sm font-medium transition"
        >
          + Add line
        </button>

        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          {moneyColumns.length === 0
            ? `${textColumns.length} text column(s), no prices in this layout.`
            : `One price column pair per row: ${moneyColumns
                .map((column) => column.label)
                .join(', ')}.`}
          {total === null ? '' : ` The money cells add up to ${total.toFixed(2)}.`}
        </p>
      </div>

      {error ? <p className="text-sm text-red-600 dark:text-red-400">{error}</p> : null}

      {/* What the Server Action reads: the rows, minus their editor-only keys. */}
      <input type="hidden" name="lines" value={payload} />
    </div>
  );
}
