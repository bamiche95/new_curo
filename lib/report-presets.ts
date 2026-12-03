/**
 * The reports the rest of the app links to, in one place.
 *
 * A preset is not a stored report — it is a report *state*, turned into a link by the same
 * `queryHref(restrictReportState(…))` pair the reports page uses. That is the whole point: the
 * **View report** button in the document expiry dialog and the link at the top of `/reports` are
 * built from one function, so they cannot describe different reports, and a filter the builder
 * would refuse is refused here too.
 *
 * Deliberately free of `server-only` and database imports: the dialog is a Client Component and
 * needs the same link the server renders.
 */

import { EXPIRY_SOON_DAYS } from '@/lib/document-expiry';
import {
  defaultReportState,
  queryHref,
  restrictReportState,
  type ReportFilter,
  type ReportQueryState,
} from '@/lib/report-query';

/** One link into the report builder, ready to render. */
export type ReportPreset = {
  key: string;
  title: string;
  /** What the report answers, for the link's tooltip and the printed header's neighbour. */
  description: string;
  href: string;
};

/**
 * The expiry window as two filters, ORed.
 *
 * Two, because one window has two directions and no single operator spans both: `last_days` is
 * what has already lapsed, `next_days` is what is about to. Together they are exactly the window
 * the blocking reminder watches — `EXPIRY_SOON_DAYS` either side of now — so the report a person
 * is sent to by the dialog lists the rows the dialog was talking about.
 *
 * `logic: 'any'` is what makes them one window rather than an intersection (which would be empty).
 */
function expiryWindowFilters(): ReportFilter[] {
  const days = String(EXPIRY_SOON_DAYS);

  return [
    { key: 'document.expiry', op: 'last_days', values: [days] },
    { key: 'document.expiry', op: 'next_days', values: [days] },
  ];
}

/**
 * The report behind **Expiring documents**: live documents whose expiry is inside the window,
 * soonest first.
 *
 * Everything else is the module's own default — the documents module, its customer joined in, its
 * default columns and its default sort by expiry — so a reader who lands here from the dialog
 * gets a working report they can then narrow, group or export, not a dead end.
 */
export function expiringDocumentsState(isAdmin: boolean): ReportQueryState {
  return restrictReportState(
    {
      ...defaultReportState('documents'),
      filters: expiryWindowFilters(),
      logic: 'any',
    },
    isAdmin
  );
}

/** The same report as a link — what the dialog's **View report** button follows. */
export function expiringDocumentsHref(isAdmin: boolean): string {
  return queryHref(expiringDocumentsState(isAdmin));
}

/** Every preset, in the order `/reports` shows them. */
export function reportPresets(isAdmin: boolean): ReportPreset[] {
  return [
    {
      key: 'expiring-documents',
      title: 'Expiring documents',
      description: `Documents that have expired or will, within ${EXPIRY_SOON_DAYS} days either way.`,
      href: expiringDocumentsHref(isAdmin),
    },
  ];
}
