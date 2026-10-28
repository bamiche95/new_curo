import { ShieldAlert } from 'lucide-react';

import type { CustomerScopeSummary } from '@/lib/data/scope-summary';
import { formatNumber } from '@/lib/format';

/**
 * The line that stops a narrowed account from reading its scope as data loss.
 *
 * Rendered by the four lists the scope silently shortens — customers, contacts, quotes
 * and the dashboard — and by nothing else. It renders nothing at all for an unrestricted
 * account, because administrators are never narrowed and everyone else is still on the
 * open default: a banner there would be a lie, and a banner that sometimes lies stops
 * being read.
 *
 * `role="status"` gives it to a screen reader as an announcement rather than as another
 * paragraph of chrome, which is what it is.
 */
export function CustomerScopeNotice({ summary }: { summary: CustomerScopeSummary }) {
  if (!summary.restricted) return null;

  return (
    <div
      role="status"
      className="crm-panel flex shrink-0 items-start gap-3 rounded-xl border border-amber-300 bg-amber-50/70 px-4 py-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100"
    >
      <span
        aria-hidden="true"
        className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-200/70 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200"
      >
        <ShieldAlert size={14} />
      </span>

      <div className="space-y-0.5">
        <p className="font-medium">
          Restricted access — you see {formatNumber(summary.visible)} of {formatNumber(summary.total)} customers.
        </p>
        <p className="text-xs text-amber-800 dark:text-amber-200">
          Your account only shows customers assigned to you or to a group you belong to. Contacts, quotes, comments
          and reports follow those customers. A customer you expected may be outside this scope rather than deleted —
          ask an administrator if you need it.
        </p>
      </div>
    </div>
  );
}
