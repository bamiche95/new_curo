import Link from 'next/link';
import type { ReactNode } from 'react';

/*
 * Chips wear the shell's warm palette rather than the page green, so a quote's status
 * reads the same in the quotes table, on the dashboard and on its record. Each pair of
 * text on background below clears 5:1, which the 11–12px labels need.
 */

const STATUS_CHIP =
  'inline-flex items-center gap-1.5 rounded-full bg-[#f3ece2] px-2 py-0.5 text-xs font-medium text-[#765531] ring-1 ring-inset ring-[#e9dbc7]';

/** Status dot + label, using the colour stored on the status lookup. */
export function StatusBadge({
  name,
  colour,
  href,
}: {
  name: string | null;
  colour?: string | null;
  href?: string;
}) {
  if (!name) {
    return (
      <span className="inline-flex items-center rounded-full border border-dashed border-[#d8c6ac] px-2 py-0.5 text-xs text-[#7d6c58]">
        No status
      </span>
    );
  }

  const dot = (
    <span
      aria-hidden
      className="h-2 w-2 shrink-0 rounded-full border border-black/10 ring-1 ring-white/70"
      style={{ backgroundColor: colour || '#a1a1aa' }}
    />
  );

  if (href) {
    return (
      <Link href={href} className={`${STATUS_CHIP} transition hover:bg-[#ece0d0] hover:text-[#5b4023]`}>
        {dot}
        {name}
      </Link>
    );
  }

  return (
    <span className={STATUS_CHIP}>
      {dot}
      {name}
    </span>
  );
}

/** Neutral pill for an industry. */
export function IndustryBadge({ name }: { name: string | null }) {
  if (!name) return <span className="text-xs text-[#7d6c58]">—</span>;

  return (
    <span className="inline-flex items-center rounded-full border border-[#e5d7c5] bg-[#fffdf9] px-2 py-0.5 text-xs text-[#6b5f54]">
      {name}
    </span>
  );
}

/**
 * A quote's business number (`RM3000`) as a chip, so a number reads as a number in
 * a table of names. Monospaced on purpose: the digits line up down the column.
 * A row without one — a legacy quote, a draft — shows a dash instead.
 */
export function QuoteNoBadge({ value }: { value: string | null }) {
  if (!value) return <span className="text-xs text-[#7d6c58]">—</span>;

  return (
    <span className="inline-flex items-center rounded-md border border-[#e6d8c6] bg-[#fdf8f1] px-1.5 py-0.5 font-mono text-xs font-medium tracking-tight text-[#5b4023]">
      {value}
    </span>
  );
}

const TONES = {
  neutral: 'bg-[#f3ece2] text-[#765531]',
  positive: 'bg-[#e8f1e3] text-[#3c6b3f]',
  warning: 'bg-[#fbeed2] text-[#8a5a1f]',
  danger: 'bg-[#fae0dd] text-[#9c3d32]',
};

/** Small label for quote statuses, document types, activity actions, etc. */
export function Pill({
  children,
  tone = 'neutral',
}: {
  children: ReactNode;
  tone?: 'neutral' | 'positive' | 'warning' | 'danger';
}) {
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${TONES[tone]}`}>
      {children}
    </span>
  );
}

