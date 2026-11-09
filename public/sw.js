/**
 * Curo CRM's service worker: push notifications, and nothing else.
 *
 * WHY THERE IS NO `fetch` HANDLER
 *
 * A service worker that handles `fetch` sits between every navigation and the network, and its
 * answers survive as long as its cache does. This application's pages are all server-rendered and
 * must never be served from a cache somebody forgot about, so this file deliberately intercepts no
 * requests at all — it only exists because a page cannot receive a push, and because a page cannot
 * show a notification that outlives it.
 *
 * WHAT A PUSH DOES
 *
 * The server sends `{ id, mailbox, folder, fromName, fromEmail, subject, at, href }` — the same shape
 * `/api/mail/alerts` answers with. This worker asks one question: is a window of this application
 * visible right now?
 *
 *   * Yes — the alert is handed to the page as a message, and the page shows its own toast. Someone
 *     looking at the CRM must not also get an operating-system notification about the same message.
 *   * No — the notification is shown by the worker, which is the only thing that can show one while
 *     the tab is in the background, minimised, or closed altogether.
 *
 * Clicking it focuses the CRM (opening it if it is not running) and navigates to the message. The
 * notifications are tagged with the message id, so two pushes about one message collapse instead of
 * stacking.
 *
 * `pushsubscriptionchange` is the browser saying it has rotated the subscription by itself. It is
 * handled by re-subscribing with the same public key and telling the server — a `fetch` from the
 * worker is same-origin and carries the session cookie, so the server knows who is asking.
 */

const ICON = '/icons/icon-192.png';
const BADGE = '/icons/icon-192.png';
const FALLBACK_URL = '/mail';

/** The payload, or a plain-text fallback, or `null`. A push with no readable body is ignored. */
function readPayload(event) {
  if (!event.data) return null;

  try {
    return event.data.json();
  } catch {
    const text = event.data.text();
    if (!text) return null;
    return { title: text };
  }
}

function senderOf(payload) {
  const name = typeof payload.fromName === 'string' ? payload.fromName.trim() : '';
  if (name) return name;
  const email = typeof payload.fromEmail === 'string' ? payload.fromEmail.trim() : '';
  return email || 'Unknown sender';
}

function subjectOf(payload) {
  const subject = typeof payload.subject === 'string' ? payload.subject.trim() : '';
  return subject || '(no subject)';
}

async function visibleWindow() {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  return windows.find((client) => client.visibilityState === 'visible') ?? null;
}

async function deliver(payload) {
  const page = await visibleWindow();

  if (page) {
    page.postMessage({ type: 'mail-alert', alert: payload });
    return;
  }

  await self.registration.showNotification(`New mail from ${senderOf(payload)}`, {
    body: subjectOf(payload),
    // Unique per message, so a retried push replaces rather than stacks.
    tag: `mail-${payload.id ?? Date.now()}`,
    icon: ICON,
    badge: BADGE,
    timestamp: payload.at ? Date.parse(payload.at) : Date.now(),
    data: { url: payload.href || FALLBACK_URL },
  });
}

self.addEventListener('push', (event) => {
  const payload = readPayload(event);
  if (!payload) return;
  event.waitUntil(deliver(payload));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const url = event.notification.data?.url || FALLBACK_URL;
  const target = new URL(url, self.location.origin).href;

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const existing = windows.find((client) => new URL(client.url).origin === self.location.origin);

      if (existing) {
        await existing.focus();
        // A `navigate` throws for a client that has gone away between the two calls, which is not a
        // reason to leave the person staring at the page they were already on.
        try {
          return await existing.navigate(target);
        } catch {
          return undefined;
        }
      }

      return self.clients.openWindow(target);
    })()
  );
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const key = await fetch('/api/mail/push/key', { cache: 'no-store' }).then((res) =>
          res.ok ? res.json() : null
        );
        if (!key?.enabled || !key.publicKey) return;

        const subscription = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: key.publicKey,
        });

        await fetch('/api/mail/push/subscribe', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(subscription.toJSON()),
        });
      } catch {
        // The page re-subscribes the next time somebody turns alerts on; nothing here is worth
        // throwing an unhandled rejection over.
      }
    })()
  );
});

/**
 * Take over as soon as possible. There is no cached shell to mismatch, so waiting would only mean the
 * first push after an update is handled by the previous worker.
 */
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});
