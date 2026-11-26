import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';

/**
 * The tail of a dashboard chart's list, folded away behind a "View more" row.
 *
 * A native `<details>` rather than a stateful button: the charts are Server
 * Components and stay that way — a `<summary>` is already focusable and toggles
 * itself, so the fold needs no JavaScript, works before hydration and survives a
 * browser with scripting off. The label swaps with `group-open:` utilities because
 * a `<summary>` cannot change its own text when it opens.
 */
export function ChartViewMore({ count, children }: { count: number; children: ReactNode }) {
  return (
    <details className="group">
      <summary className="mt-3 flex cursor-pointer list-none items-center justify-center gap-1.5 rounded-full border border-[#e7dbcd] bg-white/70 px-3 py-2 text-xs font-medium text-[#765531] transition hover:bg-white hover:text-[#5b4023] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c67f3e]/50 [&::-webkit-details-marker]:hidden">
        <span className="group-open:hidden">View more ({count})</span>
        <span className="hidden group-open:inline">Show less</span>
        <ChevronDown
          aria-hidden="true"
          size={14}
          strokeWidth={2}
          className="shrink-0 transition-transform group-open:rotate-180"
        />
      </summary>

      <div className="mt-3">{children}</div>
    </details>
  );
}
