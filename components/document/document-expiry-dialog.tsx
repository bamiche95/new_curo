'use client';

import Link from 'next/link';
import { useState } from 'react';
import { AlarmClock, BellRing, CalendarClock, Check, FileClock, FileText } from 'lucide-react';

import { Pill } from '@/components/badges';
import { Dialog } from '@/components/dialog';
import { EXPIRY_SOON_DAYS, expiryState } from '@/lib/document-expiry';
import { formatDateTime } from '@/lib/format';
import type { DocumentExpiryAlert } from '@/lib/data/types';

/** The two answers, spelled out here so a client component never imports the server module. */
type Answer = 'acknowledge' | 'snooze';

/** One line's pending state, so two rows can be answered without blocking each other. */
type Busy = { documentId: string; answer: Answer } | null;

/**
 * The blocking expiry reminder: every document this person owes an answer to, on one screen.
 *
 * One modal for all of them rather than one per document, because a filing cabinet that has not
 * been looked at in a year would otherwise arrive as a stack of dialogs. Each row carries its own
 * two answers, so they can be dealt with in any order, or all at once.
 *
 * Closing is allowed (the ✕, Escape, a click outside) and means "not now": the caller remembers
 * that for this browsing session, so the next navigation is not blocked again, while tomorrow —
 * or the next document that comes due — asks again. Nothing here writes on close, which is why
 * closing is not an answer.
 *
 * The report link is handed down rather than built here: it comes from `lib/report-presets`, the
 * same helper the reports page uses, so **View report** always opens exactly the report the
 * person was promised.
 */
export function DocumentExpiryDialog({
  alerts,
  reportHref,
  onAnswer,
  onClose,
}: {
  alerts: DocumentExpiryAlert[];
  /** The **Expiring documents** report, already resolved for this session. */
  reportHref: string;
  /** Records one answer; resolves to an error to show, or `null` when it was saved. */
  onAnswer: (documentId: string, answer: Answer) => Promise<string | null>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);

  const answer = (documentId: string, choice: Answer) => {
    setBusy({ documentId, answer: choice });
    setError(null);

    void onAnswer(documentId, choice)
      .then((message) => {
        if (message) setError(message);
      })
      .finally(() => setBusy(null));
  };

  const answerAll = (choice: Answer) => {
    setBusy({ documentId: '*', answer: choice });
    setError(null);

    void Promise.all(alerts.map((alert) => onAnswer(alert.documentId, choice)))
      .then((messages) => {
        const failed = messages.find((message) => message !== null);
        if (failed) setError(failed);
      })
      .finally(() => setBusy(null));
  };

  const working = busy !== null;

  return (
    <Dialog
      title={
        alerts.length === 1 ? 'One document needs you' : `${alerts.length} documents need you`
      }
      description="Acknowledge a document to stop being reminded about this expiry, or snooze it until tomorrow."
      width="lg"
      onClose={onClose}
      closeLabel="Not now — hide this until the next visit"
      footer={
        <ExpiryFooter
          working={working}
          onAnswerAll={answerAll}
          onClose={onClose}
          many={alerts.length > 1}
        />
      }
    >
      <div className="space-y-4">
        {error ? (
          <p
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300"
          >
            {error}
          </p>
        ) : null}

        <p className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
          <BellRing aria-hidden="true" size={16} className="mt-0.5 shrink-0" />
          <span>
            These documents are inside {EXPIRY_SOON_DAYS} days of their expiry, or already past it.
            Nothing on this screen changes a document — it only records that you have seen it.{' '}
            <Link href={reportHref} onClick={onClose} className="font-medium underline">
              View report
            </Link>
          </span>
        </p>

        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {alerts.map((alert) => (
            <ExpiryRow
              key={alert.documentId}
              alert={alert}
              busy={busy}
              working={working}
              onAnswer={answer}
              onClose={onClose}
            />
          ))}
        </ul>
      </div>
    </Dialog>
  );
}

/** The actions under the list: everything at once when there is more than one row. */
function ExpiryFooter({
  working,
  onAnswerAll,
  onClose,
  many,
}: {
  working: boolean;
  onAnswerAll: (choice: Answer) => void;
  onClose: () => void;
  many: boolean;
}) {
  if (!many) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onClose}
          className="crm-secondary-button rounded-lg border px-3 py-2 text-sm font-medium transition"
        >
          Not now
        </button>
        <p className="ml-auto text-xs text-zinc-500 dark:text-zinc-400">
          Hiding is not an answer — it asks again next time you open a page.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={() => onAnswerAll('acknowledge')}
        disabled={working}
        className="crm-primary-button inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60"
      >
        <Check aria-hidden="true" size={15} />
        Acknowledge all
      </button>
      <button
        type="button"
        onClick={() => onAnswerAll('snooze')}
        disabled={working}
        className="crm-secondary-button inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium transition disabled:opacity-60"
      >
        <AlarmClock aria-hidden="true" size={15} />
        Snooze all until tomorrow
      </button>
      <button
        type="button"
        onClick={onClose}
        className="crm-secondary-button ml-auto rounded-lg border px-3 py-2 text-sm font-medium transition"
      >
        Not now
      </button>
    </div>
  );
}

/**
 * One document, with the two answers it accepts.
 *
 * The expiry reads in words (`in 2 days 4 hrs`, `3 hrs ago`) with the exact moment beside it,
 * because "expires soon" and "expired at 09:00 this morning" are different problems and the pill
 * alone cannot tell them apart.
 */
function ExpiryRow({
  alert,
  busy,
  working,
  onAnswer,
  onClose,
}: {
  alert: DocumentExpiryAlert;
  busy: Busy;
  working: boolean;
  onAnswer: (documentId: string, choice: Answer) => void;
  onClose: () => void;
}) {
  const state = expiryState(alert.expiresAt);
  const rowBusy = busy?.documentId === alert.documentId || busy?.documentId === '*';
  // `expiryState` can only say `none` for a missing or unreadable value, and every alert carries
  // one — but the pill has no `none` tone, so anything that is not a warning reads as neutral.
  const tone = state.tone === 'danger' || state.tone === 'warning' ? state.tone : 'neutral';

  return (
    <li className="py-3 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <Link
            href={`/documents/${alert.documentId}`}
            onClick={onClose}
            className="text-sm font-semibold text-zinc-900 underline-offset-2 hover:underline dark:text-zinc-50"
          >
            {alert.title}
          </Link>

          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-600 dark:text-zinc-300">
            <span className="inline-flex items-center gap-1">
              <CalendarClock aria-hidden="true" size={13} />
              <Pill tone={tone}>{state.remaining}</Pill>
            </span>
            <span className="inline-flex items-center gap-1">
              <FileClock aria-hidden="true" size={13} />
              {formatDateTime(alert.expiresAt)}
            </span>
            {alert.documentType ? (
              <span className="inline-flex items-center gap-1">
                <FileText aria-hidden="true" size={13} />
                {alert.documentType}
              </span>
            ) : null}
          </p>

          <p className="mt-1 truncate text-xs text-zinc-500 dark:text-zinc-400">
            {alert.customerName}
            {alert.customerAccountNo ? ` · #${alert.customerAccountNo}` : ''}
            {alert.originalName && alert.originalName !== alert.title ? ` · ${alert.originalName}` : ''}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onAnswer(alert.documentId, 'acknowledge')}
            disabled={working}
            className="crm-primary-button inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-60"
          >
            <Check aria-hidden="true" size={13} />
            {rowBusy && busy?.answer === 'acknowledge' ? 'Saving…' : 'Acknowledge'}
          </button>
          <button
            type="button"
            onClick={() => onAnswer(alert.documentId, 'snooze')}
            disabled={working}
            className="crm-secondary-button inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-60"
          >
            <AlarmClock aria-hidden="true" size={13} />
            {rowBusy && busy?.answer === 'snooze' ? 'Saving…' : 'Snooze'}
          </button>
        </div>
      </div>
    </li>
  );
}
