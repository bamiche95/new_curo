'use client';

/**
 * The app-wide expiry reminder: one poll, one modal, one number for the sidebar.
 *
 * WHAT IT IS, AND IS NOT
 *
 * It polls `GET /api/documents/alerts`; it holds no connection open and runs no timer on the
 * server. A document becomes due on a day, not at an instant, so five minutes is far finer than
 * the thing being watched — and the poll also runs on every navigation, on focus and on coming
 * back to the tab, which is when a person is actually looking.
 *
 * WHY ONE REQUEST FEEDS TWO PLACES
 *
 * The same answer fills the modal and the badge beside **Documents** in the sidebar. A second
 * reader of the endpoint would be a second chance for them to disagree, and a second request every
 * five minutes for a number already in hand.
 *
 * DISMISSING IS NOT ANSWERING
 *
 * The ✕, Escape and a backdrop click mean "not now". That is remembered per browser session
 * (`sessionStorage`), keyed by the server's day and by the ids actually shown, so the screen is not
 * re-blocked on the next navigation — while a document that comes due later the same day still
 * asks, and everything asks again tomorrow. Nothing is written to the database on close: only
 * Acknowledge and Snooze are answers.
 *
 * WHY THERE IS NO CHANGED EVENT
 *
 * Uploading, editing or deleting a document all `revalidatePath`, which is a navigation as far as
 * this component is concerned, so the poll after it is current. The calendar needs its own
 * `CALENDAR_CHANGED` signal because ticking an event off does not leave the page; nothing here can
 * change the expiry window without a save that does.
 */
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';

import { DocumentExpiryDialog } from '@/components/document/document-expiry-dialog';
import { answerDocumentExpiryAction } from '@/lib/document-alert-actions';
import { expiringDocumentsHref } from '@/lib/report-presets';
import type { DocumentExpiryFeed } from '@/lib/data/types';

/**
 * How often the floor is asked. An expiry is decided by the clock, but the question is answered
 * by looking at a page — this exists to notice a laptop that has been asleep since yesterday, not
 * to watch a clock.
 */
const POLL_MS = 5 * 60 * 1000;

/** Where "not now" is remembered for this session. */
const DISMISSED_KEY = 'curo.documents.expiry.dismissed';

/** What was dismissed, and on which of the server's days. */
type Dismissed = { day: string; ids: string[] };

const NOTHING_DISMISSED: Dismissed = { day: '', ids: [] };

/** `sessionStorage` throws in a locked-down browser, and does not exist on the server. */
function readDismissed(): Dismissed {
  if (typeof window === 'undefined') return NOTHING_DISMISSED;

  try {
    const raw = window.sessionStorage.getItem(DISMISSED_KEY);
    if (!raw) return NOTHING_DISMISSED;

    const parsed = JSON.parse(raw) as Partial<Dismissed>;
    return {
      day: typeof parsed.day === 'string' ? parsed.day : '',
      ids: Array.isArray(parsed.ids)
        ? parsed.ids.filter((id): id is string => typeof id === 'string')
        : [],
    };
  } catch {
    return NOTHING_DISMISSED;
  }
}

function writeDismissed(value: Dismissed): void {
  try {
    window.sessionStorage.setItem(DISMISSED_KEY, JSON.stringify(value));
  } catch {
    // A browser that refuses to remember means the reminder reappears on the next navigation,
    // which is a nuisance and not a fault.
  }
}

/**
 * The poller and the modal.
 *
 * It needs no configuration: `lib/document-alerts` resolves the person from the session on every
 * answer, so there is nothing for a page to pass down. `isAdmin` is here for one thing only — the
 * **View report** link, which may only offer a report the account can open — and `onCountChange` is
 * a way *out*, handing the same number to the shell, which draws it beside **Documents**.
 */
export function DocumentExpiryAlerts({
  isAdmin,
  onCountChange,
}: {
  isAdmin: boolean;
  onCountChange?: (total: number) => void;
}) {
  const pathname = usePathname();

  const [feed, setFeed] = useState<DocumentExpiryFeed | null>(null);
  /**
   * What this browser has already waved away today. Read in the initialiser rather than in an
   * effect: nothing renders from it until the first poll answers, so the server's HTML and the
   * first client render still agree, and the modal is never drawn once for a reminder that was
   * already dismissed.
   */
  const [dismissed, setDismissed] = useState<Dismissed>(readDismissed);

  /**
   * The last `onCountChange` the shell handed over, in a ref rather than in the poll's dependency
   * list: a caller passing a fresh arrow function on every render would restart the poll on
   * somebody else's keystroke.
   */
  const report = useRef(onCountChange);

  useEffect(() => {
    report.current = onCountChange;
  }, [onCountChange]);

  /**
   * The number goes out here rather than from inside a state updater: an updater can run twice in
   * development, and a parent's setter is not something to call twice.
   */
  useEffect(() => {
    if (feed) report.current?.(feed.total);
  }, [feed]);

  /**
   * The poll. `pathname` is a dependency on purpose: following a link is exactly the moment a
   * person has reason to expect the answer to be current.
   */
  useEffect(() => {
    let stopped = false;
    let inFlight = false;

    const tick = async () => {
      if (stopped || inFlight) return;
      inFlight = true;

      try {
        const response = await fetch('/api/documents/alerts', {
          cache: 'no-store',
          headers: { accept: 'application/json' },
        });

        // The session ended somewhere else. Polling again would only repeat the 401, and the next
        // navigation is what shows the login screen.
        if (response.status === 401) {
          stopped = true;
          return;
        }
        if (!response.ok) return;

        const answer = (await response.json()) as DocumentExpiryFeed;
        if (stopped) return;

        setFeed(answer);
      } catch {
        // A network blip is not worth a dialog of its own; the next poll is five minutes away.
      } finally {
        inFlight = false;
      }
    };

    void tick();
    const timer = window.setInterval(() => void tick(), POLL_MS);

    const wake = () => {
      if (!document.hidden) void tick();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);

    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
    };
  }, [pathname]);

  /** Records one answer, then takes the row out of the list without waiting for a poll. */
  const answer = useCallback(
    async (documentId: string, choice: 'acknowledge' | 'snooze'): Promise<string | null> => {
      const result = await answerDocumentExpiryAction({ documentId, answer: choice });
      if (!result.ok) return result.error;

      setFeed((current) => {
        if (!current) return current;
        const alerts = current.alerts.filter((alert) => alert.documentId !== documentId);
        // `total` is the server's own count and may be larger than the rows shown, so it is
        // decremented rather than remeasured: one answer is one document fewer, whichever part of
        // the list it came from.
        return { ...current, alerts, total: Math.max(0, current.total - 1) };
      });

      return null;
    },
    []
  );

  /** Closing means "not now": these ids stay hidden for the rest of the day's session. */
  const close = useCallback(() => {
    if (!feed) return;

    const next: Dismissed = {
      day: feed.today,
      ids: feed.alerts.map((alert) => alert.documentId),
    };
    writeDismissed(next);
    setDismissed(next);
  }, [feed]);

  if (!feed) return null;

  const visible =
    dismissed.day === feed.today
      ? feed.alerts.filter((alert) => !dismissed.ids.includes(alert.documentId))
      : feed.alerts;

  if (visible.length === 0) return null;

  return (
    <DocumentExpiryDialog
      alerts={visible}
      reportHref={expiringDocumentsHref(isAdmin)}
      onAnswer={answer}
      onClose={close}
    />
  );
}

