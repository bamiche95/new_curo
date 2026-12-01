'use client';

/**
 * The mail bell: the unread count in the top bar, a toast for each message that arrived while the
 * app is open, and — when the browser has been asked — an operating-system notification for one
 * that arrived while the tab was in the background.
 *
 * WHAT IT IS, AND IS NOT
 *
 * It polls `GET /api/mail/alerts`; it does not hold a connection open. `lib/mail-alerts.ts` says why:
 * the thing that actually knows about new mail is the listener process, and the freshest a browser
 * can honestly be is "as fresh as the last poll". So the clock here is the poll interval, and the
 * one place that says how often mail is noticed is `POLL_MS` — not a socket, and not a magic number
 * in three files.
 *
 * Repeats are handled on this side, twice over: the server reaches slightly back past the cursor to
 * cover a sync that landed late, and the ids it has already announced are remembered here — in
 * memory, and in `sessionStorage` so that reloading the page does not repeat them. That memory is
 * deliberately *not* shared between browsers: the cursor and the announced ids describe one person
 * at one keyboard, and the endpoint that answers them already knows who that is.
 *
 * THE CURSOR IS THE WHOLE STATE
 *
 * `localStorage['curo.mail.alerts.cursor']` is the instant of the last answer. It is device state and
 * not account state on purpose: a cursor kept on the server would be moved by whichever tab polled
 * first, so the message would toast in that tab and be gone for the other, and two PCs would fight
 * over a number that describes neither of them. Here two tabs share it — a message is announced in
 * whichever tab asked first, and the bell's count is right in both. A cursor that is missing, in the
 * future, or older than half an hour is sent as no cursor at all, and the server answers a baseline
 * rather than a backlog: coming back in the morning should not replay the night's mail as twenty
 * toasts.
 */
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Bell, Inbox, X } from 'lucide-react';

import { formatDateTime } from '@/lib/format';

/** One message, as `/api/mail/alerts` reports it. */
type MailAlert = {
  id: string;
  mailbox: string;
  folder: string;
  fromName: string | null;
  fromEmail: string | null;
  subject: string | null;
  at: string;
  href: string;
};

type AlertFeed = {
  cursor: string;
  baseline: boolean;
  unreadTotal: number;
  messages: MailAlert[];
};

/**
 * How often the floor is asked. Forty-five seconds is below the minute a person counts as "now" and
 * well above the three seconds the listener takes to notice a message, so the poll is never the
 * thing that makes mail look late.
 */
const POLL_MS = 45_000;

/** A cursor older than this is not replayed: the server re-baselines instead. */
const CURSOR_MAX_AGE_MS = 30 * 60 * 1000;

const CURSOR_KEY = 'curo.mail.alerts.cursor';
const SEEN_KEY = 'curo.mail.alerts.seen';

/** Toasts on screen at once. The rest are counted and linked to `/mail`. */
const TOAST_LIMIT = 3;

/** How long one toast stays. Hovering pauses it, and leaving restarts the clock. */
const TOAST_MS = 8_000;

/** Messages the bell's panel keeps. Older ones are in `/mail`, which is one click away. */
const RECENT_LIMIT = 8;

/** Ids remembered to stop a reload from announcing the same message again. */
const SEEN_LIMIT = 100;

/** `localStorage` and `sessionStorage` throw in a locked-down browser; the bell must not. */
function store(kind: 'local' | 'session'): Storage | null {
  try {
    return kind === 'local' ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

function readStorage(kind: 'local' | 'session', key: string): string | null {
  try {
    return store(kind)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeStorage(kind: 'local' | 'session', key: string, value: string): void {
  try {
    store(kind)?.setItem(key, value);
  } catch {
    // A browser that refuses to remember means a baseline on the next load, which is safe.
  }
}

/** The last answer's instant, or `null` when there is none worth trusting. */
function readCursor(): string | null {
  const raw = readStorage('local', CURSOR_KEY);
  if (!raw) return null;

  const at = Date.parse(raw);
  if (Number.isNaN(at)) return null;

  const age = Date.now() - at;
  // A negative age is a clock that moved backwards: the cursor would hide everything newer.
  if (age < 0 || age > CURSOR_MAX_AGE_MS) return null;

  return raw;
}

function readSeen(): Set<string> {
  const raw = readStorage('session', SEEN_KEY);
  if (!raw) return new Set();

  try {
    const parsed: unknown = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

function writeSeen(seen: Set<string>): void {
  const ids = [...seen].slice(-SEEN_LIMIT);
  writeStorage('session', SEEN_KEY, JSON.stringify(ids));
}

/** The sender, as a notification headline wants it: a name if there is one, an address otherwise. */
function senderLabel(alert: MailAlert): string {
  const name = alert.fromName?.trim();
  if (name) return name;
  const email = alert.fromEmail?.trim();
  return email || 'Unknown sender';
}

function subjectLabel(alert: MailAlert): string {
  return alert.subject?.trim() || '(no subject)';
}

/**
 * The state of desktop alerts in this browser profile.
 *
 *   unknown      not asked yet — the registration check has not finished
 *   unsupported  no service worker or no PushManager: the bell and the toasts still work
 *   unconfigured the server has no VAPID keys, so there is nothing to subscribe to
 *   off          permission may be given, but no subscription is held
 *   on           subscribed: this browser will be pushed to
 *   blocked      the person refused notifications, and a browser only asks once
 */
type PushState = 'unknown' | 'unsupported' | 'unconfigured' | 'off' | 'on' | 'blocked';

/**
 * The VAPID public key, as the bytes `pushManager.subscribe` insists on.
 *
 * Base64url with the padding stripped, which is what a URL-safe key looks like on the wire, decoded
 * by hand because `atob` is the only base64 decoder a browser has. Browsers accept the string form
 * too, but only some of them, and a subscription that silently fails in one browser is a support
 * call nobody can reproduce.
 */
function applicationServerKey(base64: string): ArrayBuffer {
  const normalised = (base64 + '='.repeat((4 - (base64.length % 4)) % 4))
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const raw = window.atob(normalised);

  const buffer = new ArrayBuffer(raw.length);
  const bytes = new Uint8Array(buffer);
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return buffer;
}

/** Does this browser have the two things a push subscription needs? */
function pushSupported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window;
}

/**
 * Re-rendering a page under somebody's hands is worse than a stale badge, so the few moments when
 * the server-rendered counts must be left alone are named here: a compose window that is open, and
 * a cursor that is in a field.
 */
function mayRefresh(): boolean {
  if (window.location.search.includes('compose=')) return false;

  const active = document.activeElement;
  return !(
    active instanceof HTMLInputElement ||
    active instanceof HTMLTextAreaElement ||
    active instanceof HTMLSelectElement ||
    (active instanceof HTMLElement && active.isContentEditable)
  );
}

/**
 * One message, offered in the corner of the screen.
 *
 * The timer lives in the toast and not in the stack, so dismissing one cannot cancel another's.
 * `role="status"` with `aria-live="polite"` is the polite announcement a screen reader makes without
 * interrupting what it was reading; the stack around it is click-through, which is why the card puts
 * `pointer-events-auto` back.
 */
function AlertToast({ alert, onDismiss }: { alert: MailAlert; onDismiss: (id: string) => void }) {
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const timer = window.setTimeout(() => onDismiss(alert.id), TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [alert.id, onDismiss, paused]);

  return (
    <div
      role="status"
      aria-live="polite"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className="crm-panel crm-toast pointer-events-auto flex items-start gap-3 rounded-xl border p-3 shadow-lg"
    >
      <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
        <Inbox aria-hidden="true" size={16} />
      </span>

      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
          New mail · {alert.mailbox}
        </p>
        <Link
          href={alert.href}
          onClick={() => onDismiss(alert.id)}
          className="block truncate text-sm font-semibold text-zinc-900 hover:underline dark:text-zinc-50"
        >
          {senderLabel(alert)}
        </Link>
        <Link
          href={alert.href}
          onClick={() => onDismiss(alert.id)}
          className="block truncate text-sm text-zinc-600 hover:underline dark:text-zinc-300"
        >
          {subjectLabel(alert)}
        </Link>
      </div>

      <button
        type="button"
        onClick={() => onDismiss(alert.id)}
        aria-label="Dismiss alert"
        className="crm-nav-link -mr-1 -mt-1 shrink-0 rounded-lg p-1 transition"
      >
        <X aria-hidden="true" size={14} />
      </button>
    </div>
  );
}

/**
 * Renders `children` as a direct child of `<body>` instead of inside the header.
 *
 * The bell sits in `.crm-header`, and that rule carries `backdrop-filter`: a filter (and a
 * `transform`, and `contain: paint`) makes an element the *containing block* for `position: fixed`
 * descendants. A `fixed bottom-4 right-4` toast rendered there was therefore measured against the
 * sixty-pixel header rather than the window, which pinned the stack to the top of the screen and
 * left the click-outside backdrop covering only the header. Nothing outside this component may
 * decide where a toast floats, so the floating layers are portalled past the chrome entirely.
 *
 * Both callers only render this once there is something to show — a toast from a poll, a panel from
 * a click — which is always after hydration, so the server pass never reaches `document`.
 */
function ViewportPortal({ children }: { children: ReactNode }) {
  if (typeof document === 'undefined') return null;

  return createPortal(children, document.body);
}

/**
 * The bell itself: a count, a panel, the toasts, and the polling that feeds all three.
 *
 * It needs no configuration: `lib/mail-alerts` resolves the person from the session on every answer,
 * so there is nothing for a page to pass down and nothing that could be passed wrongly. The one prop
 * is a way *out* — `onUnreadChange` hands the same number to the shell, which draws it beside **Mail**
 * in the sidebar. That is deliberate: this poll is the only thing in the browser that knows the total,
 * so a second reader of `/api/mail/alerts` would be a second chance for the bell and the sidebar to
 * disagree, and a second request every forty-five seconds for a number already in hand.
 */
export function MailAlerts({ onUnreadChange }: { onUnreadChange?: (total: number) => void }) {
  const router = useRouter();
  const pathname = usePathname();

  const [unreadTotal, setUnreadTotal] = useState(0);
  const [recent, setRecent] = useState<MailAlert[]>([]);
  const [toasts, setToasts] = useState<MailAlert[]>([]);
  const [overflow, setOverflow] = useState(0);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  // Read from the browser, never during render: `Notification` and `navigator.serviceWorker` are
  // browser APIs, and asking them while rendering would make the server's HTML and the first client
  // render disagree.
  const [pushState, setPushState] = useState<PushState>('unknown');

  /** True while this browser has a live push subscription, so a push is not also shown inline. */
  const pushOn = useRef(false);
  /** The bell, measured while the panel is open: the panel is `fixed`, so it needs a rectangle. */
  const bellRef = useRef<HTMLButtonElement | null>(null);
  /** Where the panel hangs, in viewport coordinates. `null` until the bell has been measured. */
  const [panelAt, setPanelAt] = useState<{ top: number; right: number } | null>(null);
  /** Ids already announced, in this tab. Loaded from `sessionStorage` on first use. */
  const seenIds = useRef<Set<string> | null>(null);
  /**
   * The last `onUnreadChange` the shell handed over, in a ref rather than in the poll's dependency
   * list. Re-running that effect resets its `lastTotal` and fires an extra request, and a caller that
   * passed a fresh arrow function on every render would restart the poll on somebody else's keystroke.
   */
  const reportUnread = useRef(onUnreadChange);

  useEffect(() => {
    reportUnread.current = onUnreadChange;
  }, [onUnreadChange]);

  /** One way to change both, so the two cannot disagree. */
  const applyPushState = useCallback((state: PushState) => {
    pushOn.current = state === 'on';
    setPushState(state);
  }, []);

  /** The announced ids, read once and shared by the poll and by anything the worker sends. */
  const announced = useCallback(() => {
    seenIds.current ??= readSeen();
    return seenIds.current;
  }, []);

  const dismiss = useCallback((id: string) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  /**
   * One alert, shown once.
   *
   * Both a poll and a push can deliver the same message — a push usually first, because it does not
   * wait for the next tick — and this is the single place that decides whether that message has been
   * announced already. The bell's count is not touched here: the poll owns that number, and it is
   * about to read it anyway.
   */
  const receive = useCallback(
    (alert: MailAlert) => {
      const seen = announced();
      if (seen.has(alert.id)) return;

      seen.add(alert.id);
      writeSeen(seen);
      setRecent((current) => [alert, ...current].slice(0, RECENT_LIMIT));
      setToasts([alert]);
      setOverflow(0);
    },
    [announced]
  );

  /**
   * Register the worker, then hand it to whoever is signed in — or take it away.
   *
   * The claim is the interesting half. A push subscription belongs to the *browser profile*, so on a
   * shared PC it is the shell — the one component that knows both the browser and the session — that
   * has to say which person is at this keyboard now. `enabled` is the browser's own answer: if it
   * will not show a notification, the server deletes the row rather than delivering mail to a screen
   * that has said it does not want it.
   */
  useEffect(() => {
    let stopped = false;

    void (async () => {
      if (!pushSupported()) {
        if (!stopped) applyPushState('unsupported');
        return;
      }

      try {
        const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        await navigator.serviceWorker.ready;
        const subscription = await registration.pushManager.getSubscription();
        if (stopped) return;

        const allowed = Notification.permission === 'granted';
        applyPushState(
          allowed && subscription ? 'on' : Notification.permission === 'denied' ? 'blocked' : 'off'
        );

        if (subscription) {
          const answer = await fetch('/api/mail/push/claim', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ endpoint: subscription.endpoint, enabled: allowed }),
          })
            .then((response) => (response.ok ? response.json() : null))
            .catch(() => null);

          // `known: false` means the server holds no row for this subscription: alerts were turned
          // off somewhere else, from `/account/alerts` or by somebody else on this PC. The local
          // subscription is dropped rather than left behind, so a browser cannot show "on" while
          // nothing is being sent to it.
          if (answer && answer.known === false) {
            await subscription.unsubscribe().catch(() => undefined);
            if (!stopped) applyPushState('off');
          }
        }
      } catch {
        // A worker that will not register (an insecure origin, a proxy serving `/sw.js` as text
        // rather than JavaScript) leaves the bell and the toasts working and desktop alerts off.
        if (!stopped) applyPushState('unsupported');
      }
    })();

    return () => {
      stopped = true;
    };
  }, [applyPushState]);

  /**
   * What the worker sends when a push arrives while a window is visible: the same alert shape the
   * poll answers with, so it goes through the same de-duplication and the same toast.
   */
  useEffect(() => {
    if (!pushSupported()) return;

    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; alert?: MailAlert } | null;
      if (!data || data.type !== 'mail-alert' || !data.alert) return;
      receive(data.alert);
    };

    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [receive]);

  /**
   * The poll. `pathname` is a dependency on purpose: following a link is exactly the moment a person
   * has reason to expect the count to be right, and one extra request per navigation is cheaper than
   * a badge that lags.
   */
  useEffect(() => {
    let stopped = false;
    let inFlight = false;
    let lastTotal: number | null = null;

    const announce = (alert: MailAlert) => {
      // A visible window is already showing the toast; an operating-system notification as well
      // would be the same news twice.
      if (!document.hidden) return;
      // A subscribed browser is pushed to by the service worker, which shows its own notification
      // when nothing is visible. Doing it here as well would be the same mail twice.
      if (pushOn.current) return;
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;

      try {
        const shown = new Notification(`New mail from ${senderLabel(alert)}`, {
          body: subjectLabel(alert),
          tag: alert.id,
        });
        shown.onclick = () => {
          window.focus();
          shown.close();
          router.push(alert.href);
        };
      } catch {
        // Android Chrome refuses `new Notification` from a page; it wants a service worker, which is
        // what the push path above uses. The count and the toast still arrive.
      }
    };

    const tick = async () => {
      if (stopped || inFlight) return;
      inFlight = true;

      try {
        const cursor = readCursor();
        const response = await fetch(
          cursor ? `/api/mail/alerts?since=${encodeURIComponent(cursor)}` : '/api/mail/alerts',
          { cache: 'no-store', headers: { accept: 'application/json' } }
        );

        // The session ended somewhere else. Polling again would only repeat the 401, and the next
        // navigation is what shows the login screen.
        if (response.status === 401) {
          stopped = true;
          return;
        }

        if (!response.ok) {
          setFailed(true);
          return;
        }

        const feed = (await response.json()) as AlertFeed;
        if (stopped) return;

        writeStorage('local', CURSOR_KEY, feed.cursor);
        setFailed(false);
        setUnreadTotal(feed.unreadTotal);
        // The shell draws the sidebar's badge from this same answer, so the bell and the **Mail** row
        // cannot report different totals and neither of them has to ask twice.
        reportUnread.current?.(feed.unreadTotal);

        // The same ids a push would have announced: a message that has already been toasted is not
        // toasted again, whichever of the two arrived first.
        const seen = announced();
        const fresh = feed.baseline ? [] : feed.messages.filter((alert) => !seen.has(alert.id));
        if (fresh.length > 0) {
          for (const alert of fresh) {
            seen.add(alert.id);
            announce(alert);
          }
          writeSeen(seen);
          setRecent((current) => [...fresh, ...current].slice(0, RECENT_LIMIT));

          // A new arrival replaces the stack rather than queueing behind it: a toast nobody has read
          // yet is still true, but fifteen of them arriving one after another is not news any more.
          const shown = fresh.slice(0, TOAST_LIMIT);
          setToasts(shown);
          setOverflow(fresh.length - shown.length);
        }

        const changed = lastTotal !== null && lastTotal !== feed.unreadTotal;
        lastTotal = feed.unreadTotal;

        // The rail's unread counts and the dots on the rows are rendered on the server, so a toast
        // alone would leave them stale until the next navigation. A refresh is bounded and safe here:
        // only when the total actually moved, only on `/mail`, and never over somebody's typing.
        if (changed && !document.hidden && pathname.startsWith('/mail') && mayRefresh()) {
          router.refresh();
        }
      } catch {
        // A network blip is not worth a toast of its own; the next poll is forty-five seconds away.
        if (!stopped) setFailed(true);
      } finally {
        inFlight = false;
      }
    };

    void tick();
    const timer = window.setInterval(() => void tick(), POLL_MS);

    // A hidden tab keeps polling. A browser clamps its timers, which is fine — the point of polling
    // in the background is the operating-system notification. Coming back into view asks at once, so
    // nobody returning to the window reads a count from four minutes ago.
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
  }, [announced, pathname, router]);

  // Escape closes the panel, the way it closes the mobile drawer.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  /**
   * Turning desktop alerts on.
   *
   * The order matters and is the whole design: ask the server for its public key first (so a
   * deployment without one says so instead of showing a permission prompt that leads nowhere), then
   * ask the browser for permission, then subscribe, then tell the server. A permission prompt nobody
   * asked for is refused and the refusal is remembered for the site, so this only ever runs from a
   * button that says what it does.
   */
  const enableDesktop = async () => {
    if (!pushSupported()) {
      applyPushState('unsupported');
      return;
    }

    try {
      const keyResponse = await fetch('/api/mail/push/key', { cache: 'no-store' });
      if (!keyResponse.ok) {
        setFailed(true);
        return;
      }

      const key = (await keyResponse.json()) as { publicKey: string | null; enabled: boolean };
      if (!key.enabled || !key.publicKey) {
        applyPushState('unconfigured');
        return;
      }

      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        applyPushState(permission === 'denied' ? 'blocked' : 'off');
        return;
      }

      const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      const subscription =
        (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: applicationServerKey(key.publicKey),
        }));

      const saved = await fetch('/api/mail/push/subscribe', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(subscription.toJSON()),
      });
      if (!saved.ok) {
        setFailed(true);
        return;
      }

      applyPushState('on');
    } catch {
      // A browser that refuses to subscribe (a blocked push service, a policy) leaves alerts off and
      // the bell working; nothing here is worth an error the person cannot act on.
      applyPushState(Notification.permission === 'denied' ? 'blocked' : 'off');
    }
  };

  /**
   * Turning them off: the server first, because it needs the endpoint to find the row, then the
   * browser. A row left behind would keep a dead endpoint and log a failure on every send.
   */
  const disableDesktop = async () => {
    try {
      const registration = await navigator.serviceWorker.getRegistration('/');
      const subscription = await registration?.pushManager.getSubscription();

      if (subscription) {
        await fetch('/api/mail/push/unsubscribe', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ endpoint: subscription.endpoint }),
        }).catch(() => undefined);
        await subscription.unsubscribe().catch(() => undefined);
      }
    } catch {
      // Nothing to do: the state below is what the panel shows either way.
    }

    applyPushState(Notification.permission === 'denied' ? 'blocked' : 'off');
  };

  /**
   * Opening the panel re-reads the browser's permission, because that is the one thing that can change
   * without this page being told: somebody may have blocked notifications in the browser's own
   * settings, and a button that still says "Enable" would ask for something already refused.
   */
  const togglePanel = () => {
    if (!open && typeof Notification !== 'undefined' && Notification.permission === 'denied') {
      applyPushState('blocked');
    }

    // The panel is portalled out of the header (see `ViewportPortal`), so it is positioned against
    // the window and needs the bell's own rectangle: 8px below it, and never closer than 12px to the
    // right edge, so a narrow window keeps it on screen. Measured on open rather than in an effect,
    // because an effect that writes state to place a box React is about to render is a render loop
    // with extra steps.
    if (!open) {
      const rect = bellRef.current?.getBoundingClientRect();
      setPanelAt(
        rect ? { top: rect.bottom + 8, right: Math.max(12, window.innerWidth - rect.right) } : null
      );
    }

    setOpen((value) => !value);
  };

  return (
    <>
      <div className="relative">
        <button
          ref={bellRef}
          type="button"
          onClick={togglePanel}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-label={unreadTotal > 0 ? `Mail alerts, ${unreadTotal} unread` : 'Mail alerts'}
          title="Mail alerts"
          className="crm-icon-button relative grid size-10 place-items-center rounded-full transition"
        >
          <Bell aria-hidden="true" size={18} strokeWidth={1.75} />
          {unreadTotal > 0 ? (
            <span className="absolute -right-0.5 -top-0.5 grid min-w-[1.1rem] place-items-center rounded-full bg-[#a5652c] px-1 text-[10px] font-semibold leading-[1.1rem] text-white">
              {unreadTotal > 99 ? '99+' : unreadTotal}
            </span>
          ) : null}
        </button>

        {open && panelAt ? (
          <ViewportPortal>
            {/* A backdrop rather than a document listener: clicking anywhere outside closes, and it
                costs one element that the keyboard already skips. It is portalled with the panel,
                because inside the header it would only cover the header. */}
            <button
              type="button"
              aria-label="Close mail alerts"
              onClick={() => setOpen(false)}
              className="fixed inset-0 z-40 cursor-default"
            />
            <div
              role="dialog"
              aria-label="Mail alerts"
              style={{ top: panelAt.top, right: panelAt.right }}
              className="crm-panel fixed z-50 w-80 max-w-[calc(100vw-2rem)] rounded-xl border p-3 shadow-xl"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Mail alerts</p>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label="Close mail alerts"
                  className="crm-nav-link rounded-lg p-1 transition"
                >
                  <X aria-hidden="true" size={14} />
                </button>
              </div>

              <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                {unreadTotal > 0 ? `${unreadTotal} unread in the inbox` : 'Nothing unread in the inbox'}
              </p>

              <div className="mt-3 rounded-lg border border-zinc-200 p-2 dark:border-zinc-800">
                {pushState === 'on' ? (
                  <>
                    <p className="text-xs text-zinc-600 dark:text-zinc-300">
                      Desktop alerts are on for this browser: they arrive even when the CRM is closed, and
                      only on this profile — a shared PC alerts whoever is signed in on it.
                    </p>
                    <button
                      type="button"
                      onClick={() => void disableDesktop()}
                      className="crm-secondary-button mt-2 rounded-lg border px-2 py-1 text-xs font-medium transition"
                    >
                      Turn off desktop alerts
                    </button>
                  </>
                ) : pushState === 'blocked' ? (
                  <p className="text-xs text-zinc-600 dark:text-zinc-300">
                    Desktop alerts are blocked for this site. Allow notifications in the browser&apos;s own
                    settings, then reload.
                  </p>
                ) : pushState === 'unsupported' ? (
                  <p className="text-xs text-zinc-600 dark:text-zinc-300">
                    This browser cannot receive desktop alerts. The bell and the toasts still work while the
                    CRM is open.
                  </p>
                ) : pushState === 'unconfigured' ? (
                  <p className="text-xs text-zinc-600 dark:text-zinc-300">
                    Desktop alerts are not set up on this server yet — an administrator has to add the push
                    keys. The bell and the toasts still work.
                  </p>
                ) : pushState === 'unknown' ? (
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">Checking desktop alerts…</p>
                ) : (
                  <>
                    <p className="text-xs text-zinc-600 dark:text-zinc-300">
                      Get a notification when mail arrives, even with the CRM closed.
                    </p>
                    <button
                      type="button"
                      onClick={() => void enableDesktop()}
                      className="crm-secondary-button mt-2 rounded-lg border px-2 py-1 text-xs font-medium transition"
                    >
                      Enable desktop alerts
                    </button>
                  </>
                )}
              </div>

              <p className="mt-3 text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                Since this window opened
              </p>
              {recent.length === 0 ? (
                <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                  Nothing new yet. Mail is checked every forty-five seconds.
                </p>
              ) : (
                <ul className="mt-1 max-h-64 space-y-0.5 overflow-y-auto">
                  {recent.map((alert) => (
                    <li key={alert.id}>
                      <Link
                        href={alert.href}
                        onClick={() => setOpen(false)}
                        className="block rounded-lg px-2 py-1.5 transition hover:bg-[#f6e7d5] dark:hover:bg-zinc-800"
                      >
                        <span className="block truncate text-xs font-medium text-zinc-900 dark:text-zinc-50">
                          {senderLabel(alert)}
                        </span>
                        <span className="block truncate text-xs text-zinc-600 dark:text-zinc-300">
                          {subjectLabel(alert)}
                        </span>
                        <span className="block truncate text-[11px] text-zinc-400 dark:text-zinc-500">
                          {alert.mailbox} · {formatDateTime(alert.at)}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}

              {failed ? (
                <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">
                  The CRM is not answering. Trying again every minute.
                </p>
              ) : null}

              <Link
                href="/mail"
                onClick={() => setOpen(false)}
                className="crm-secondary-button mt-2 inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs font-medium transition"
              >
                <Inbox aria-hidden="true" size={13} />
                Open Mail
              </Link>
            </div>
          </ViewportPortal>
        ) : null}
      </div>

      {toasts.length > 0 ? (
        <ViewportPortal>
          <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2">
            {toasts.map((alert) => (
              <AlertToast key={alert.id} alert={alert} onDismiss={dismiss} />
            ))}
            {overflow > 0 ? (
              <Link
                href="/mail"
                onClick={() => setToasts([])}
                className="crm-panel crm-toast pointer-events-auto rounded-xl border px-3 py-2 text-center text-xs font-medium text-zinc-700 dark:text-zinc-200"
              >
                and {overflow} more in Mail
              </Link>
            ) : null}
          </div>
        </ViewportPortal>
      ) : null}
    </>
  );
}
