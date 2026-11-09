/**
 * Deciding who to tell that mail arrived, and telling them.
 *
 * THREE QUESTIONS, IN ORDER
 *
 *   1. **What is new?** The Inbox of each mailbox just synced, still unread, not a draft, not
 *      something this CRM moved to Deleted Items, not a copy of something the owner sent
 *      themselves, received inside the last `MAIL_NOTIFY_WINDOW_MINUTES`, and not already in the
 *      outbox. This is the same rule as `lib/mail-alerts` (which the bell reads), deliberately: an
 *      announcement and a badge that disagree are worse than either alone.
 *   2. **Who should hear about it?** The inverse of `listMirrorMailboxes`: a `shared` mailbox is
 *      everybody's, a mailbox with an owner is that owner's, a mailbox whose address is somebody's
 *      own address is theirs, and one with no owner belongs to administrators. Then narrowed to the
 *      people who actually have a browser subscribed — a row in the outbox for somebody who cannot
 *      be reached is a row nobody will ever tidy up.
 *   3. **Can it be delivered?** Only with a VAPID key pair configured. Without one this module does
 *      nothing at all and says so: the bell still works, because it asks the database itself.
 *
 * WHY THE OUTBOX IS A TABLE
 *
 * Two processes discover the same message. The listener learns about it in seconds; the
 * fifteen-minute task learns about it when it walks the folders, possibly at the same moment. Both
 * call `notifyNewMail`, both write with `INSERT IGNORE`, and the unique key on
 * `(mail_message_id, user_id)` decides: the second writer inserts nothing. Nothing has to be locked
 * and no message is announced twice.
 *
 * WHY THIS FILE IS SHAPED THIS WAY
 *
 * It is imported by the Next application *and* by `scripts/mail-listen.mjs`, a plain Node process.
 * So: no `server-only`, no `@/` aliases, no import of `lib/db` (the caller passes its own connection
 * or pool), and relative imports spell out `.ts` — exactly the rules `lib/exchange/mail-sync-runner.ts`
 * and `lib/crypto/secret-box-core.ts` follow, for the same reason.
 *
 * WHAT IS NOT HERE
 *
 * The visible wording. The payload carries the same shape `/api/mail/alerts` answers with, so the
 * service worker and the in-page toast read one structure and cannot describe the same message two
 * ways.
 */
import { createHash, randomUUID } from 'node:crypto';

import { sendNotification, setVapidDetails, WebPushError } from 'web-push';

import { shortError, type SqlValue } from './exchange/mail-mirror-sql.ts';

/** Anything with mysql2's `query()` shape: the app's pool, or a script's connection. */
export type NotifyDb = {
  query: (sql: string, params?: SqlValue[]) => Promise<[unknown, unknown]>;
};

/** Exactly what `/api/mail/alerts` returns for one message, so both ends agree. */
export type MailNotifyPayload = {
  id: string;
  mailbox: string;
  folder: string;
  fromName: string | null;
  fromEmail: string | null;
  subject: string | null;
  at: string;
  href: string;
};

export type VapidConfig = {
  publicKey: string;
  privateKey: string;
  subject: string;
};

/** Mail older than this at queue time is not announced: it is not news by the time it is found. */
const DEFAULT_WINDOW_MINUTES = 15;

/** Messages one run may announce. A flood collapses to the newest of them, never to all of them. */
const MAX_MESSAGES_PER_RUN = 10;

/** Deliveries one run attempts, including retries of earlier ones. */
const MAX_SENDS_PER_RUN = 40;

/** How many times a failed send is retried before the row is left alone. */
const MAX_ATTEMPTS = 3;

/** Consecutive failures after which a subscription is switched off. */
const FAILURE_LIMIT = 5;

/** How long the push service should hold a notification for a browser that is switched off. */
const PUSH_TTL_SECONDS = 12 * 60 * 60;

/* ------------------------------------------------------------------------------------------
 * Configuration
 * ---------------------------------------------------------------------------------------- */

/**
 * The VAPID pair, or `null` when push is not configured.
 *
 * Read from the environment on every call rather than cached at import: the app loads `.env` at
 * start-up and a script loads it explicitly, so a module-level constant would be `null` in whichever
 * of the two imported it first. `MAIL_PUSH_ENABLED=0` keeps the keys and turns sending off, which is
 * what to reach for when a push service is unreachable and the log is full of it.
 */
export function vapidConfig(): VapidConfig | null {
  const flag = (process.env.MAIL_PUSH_ENABLED ?? '').trim().toLowerCase();
  if (flag === '0' || flag === 'false' || flag === 'off') return null;

  const publicKey = (process.env.MAIL_VAPID_PUBLIC_KEY ?? '').trim();
  const privateKey = (process.env.MAIL_VAPID_PRIVATE_KEY ?? '').trim();
  const subject = (process.env.MAIL_PUSH_SUBJECT ?? '').trim();

  if (!publicKey || !privateKey) return null;
  // A subject is what Apple wants before it will accept a push, and it is the only way a push
  // service can reach whoever runs this server. Defaulting it would put somebody else's address in
  // their logs, so it is required and never guessed.
  if (!subject) return null;

  return { publicKey, privateKey, subject };
}

/** How far back a run may look for mail it has not announced. */
export function notifyWindowMinutes(): number {
  const raw = Number(process.env.MAIL_NOTIFY_WINDOW_MINUTES ?? DEFAULT_WINDOW_MINUTES);
  return Number.isFinite(raw) && raw > 0 ? Math.min(raw, 24 * 60) : DEFAULT_WINDOW_MINUTES;
}

let vapidReady = false;

/** `setVapidDetails` configures the library for the whole process, so it is done once. */
function ensureVapid(config: VapidConfig): void {
  if (vapidReady) return;
  setVapidDetails(config.subject, config.publicKey, config.privateKey);
  vapidReady = true;
}

/* ------------------------------------------------------------------------------------------
 * Small helpers
 * ---------------------------------------------------------------------------------------- */

type Row = Record<string, unknown>;

async function rows<T>(db: NotifyDb, sql: string, params: SqlValue[] = []): Promise<T[]> {
  const [result] = await db.query(sql, params);
  return result as T[];
}

function text(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return null;
  return String(value);
}

function isoOf(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return new Date().toISOString();
}

/** The hex identity of one endpoint: the unique key of `mail_push_subscriptions`. */
export function endpointHashOf(endpoint: string): string {
  return createHash('sha256').update(endpoint).digest('hex');
}

/** The URL of one message in the CRM, as the service worker's click handler needs it. */
function mailHrefOf(mailboxId: string, folderPath: string, messageId: string): string {
  const params = new URLSearchParams({ mailbox: mailboxId, folder: folderPath, message: messageId });
  return `/mail?${params.toString()}`;
}

/** 'INBOX' for every mailbox has one meaning, and every query here spells it once. */
const INBOX_ONLY = `f.special_use = 'inbox'
        AND m.is_draft = 0
        AND m.deleted_at IS NULL
        AND m.is_seen = 0`;

/* ------------------------------------------------------------------------------------------
 * Who hears about a mailbox
 * ---------------------------------------------------------------------------------------- */

export type NotifyMailbox = {
  id: string;
  name: string;
  email: string;
  owner_user_id: string | null;
  visibility: string | null;
};

export type NotifyUser = {
  id: string;
  email: string;
  is_admin: boolean;
};

/**
 * The people a message in this mailbox is for.
 *
 * The inverse of `listMirrorMailboxes`, and it has to stay one: whoever can open the mailbox is who
 * gets told about its mail. Three rules, in this order — `shared` is everybody; an owner, or the
 * person whose own address the mailbox carries, is that person; a mailbox with no owner belongs to
 * administrators until somebody is given it. The last rule is not a guess: the only alternative
 * would be announcing mail from an unowned mailbox to nobody, which is how a shared inbox goes
 * unread.
 */
export function recipientsOf(
  mailbox: NotifyMailbox,
  users: NotifyUser[],
  addressOf: (user: NotifyUser) => string = (user) => user.email
): string[] {
  if ((mailbox.visibility ?? '').toLowerCase() === 'shared') return users.map((user) => user.id);

  const wanted = new Set<string>();
  if (mailbox.owner_user_id) wanted.add(mailbox.owner_user_id);

  const address = mailbox.email.trim().toLowerCase();
  for (const user of users) {
    if (addressOf(user).trim().toLowerCase() === address) wanted.add(user.id);
  }

  if (wanted.size > 0) return [...wanted];
  return users.filter((user) => user.is_admin).map((user) => user.id);
}

/* ------------------------------------------------------------------------------------------
 * The outbox
 * ---------------------------------------------------------------------------------------- */

export type QueueResult = {
  /** Messages that were new enough to announce. */
  messages: number;
  /** Rows written to the outbox — one per (message, person who can be reached). */
  queued: number;
  /** Why nothing happened, when nothing happened. */
  skipped?: 'no-subscriptions' | 'nothing-new';
};

/**
 * Records what arrived, for the people who have a browser that could show it.
 *
 * `INSERT IGNORE` and the unique key do the collapsing, so this is safe to call from two processes
 * at once and safe to call twice for the same folder. Nothing is sent here: `flushNotifications` is
 * the only thing that talks to a push service.
 *
 * The newest `maxMessages` candidates are taken and the rest are dropped rather than queued late.
 * Ten messages are news; forty are a mailbox that has been ignored, and announcing them one by one
 * on a phone at nine in the morning is a worse welcome back than a bell that says forty.
 */
export async function queueNotifications(
  db: NotifyDb,
  options: { mailboxIds: string[]; now?: Date; windowMinutes?: number; maxMessages?: number }
): Promise<QueueResult> {
  const mailboxIds = options.mailboxIds.filter(Boolean);
  if (mailboxIds.length === 0) return { messages: 0, queued: 0, skipped: 'nothing-new' };

  const now = options.now ?? new Date();
  const windowMinutes = options.windowMinutes ?? notifyWindowMinutes();
  const maxMessages = options.maxMessages ?? MAX_MESSAGES_PER_RUN;

  // Somebody has to be reachable. Checked first, on its own, because it is the common case on a
  // fresh deployment — nobody has turned desktop alerts on — and every run would otherwise read the
  // Inbox to discover that and write nothing.
  const subscribed = await rows<{ user_id: string }>(
    db,
    'SELECT DISTINCT user_id FROM mail_push_subscriptions WHERE is_active = 1'
  );
  if (subscribed.length === 0) return { messages: 0, queued: 0, skipped: 'no-subscriptions' };
  const reachable = new Set(subscribed.map((row) => row.user_id));

  const users = await rows<NotifyUser>(db, 'SELECT id, email, is_admin FROM users');
  const placeholders = mailboxIds.map(() => '?').join(', ');
  const since = new Date(now.getTime() - windowMinutes * 60_000);

  const candidates = await rows<Row & { id: string }>(
    db,
    `SELECT m.id, m.mailbox_id, m.from_name, m.from_email, m.subject, m.internal_at,
            f.path AS folder_path,
            mb.name AS mailbox_name, mb.email AS mailbox_email,
            mb.owner_user_id, mb.visibility
       FROM mail_messages m
       JOIN mail_folders f ON f.id = m.folder_id
       JOIN exchange_mailboxes mb ON mb.id = m.mailbox_id
      WHERE m.mailbox_id IN (${placeholders})
        AND ${INBOX_ONLY}
        AND m.internal_at >= ?
        AND (m.from_email IS NULL OR LOWER(m.from_email) <> LOWER(mb.email))
        AND NOT EXISTS (SELECT 1 FROM mail_notifications n WHERE n.mail_message_id = m.id)
      ORDER BY m.internal_at DESC, m.uid DESC
      LIMIT ?`,
    [...mailboxIds, since, maxMessages]
  );

  if (candidates.length === 0) return { messages: 0, queued: 0, skipped: 'nothing-new' };

  let queued = 0;

  for (const candidate of candidates) {
    const mailbox: NotifyMailbox = {
      id: String(candidate.mailbox_id),
      name: text(candidate.mailbox_name) ?? '',
      email: text(candidate.mailbox_email) ?? '',
      owner_user_id: text(candidate.owner_user_id),
      visibility: text(candidate.visibility),
    };

    const recipients = recipientsOf(mailbox, users).filter((userId) => reachable.has(userId));
    if (recipients.length === 0) continue;

    const href = mailHrefOf(mailbox.id, text(candidate.folder_path) ?? 'INBOX', candidate.id);

    for (const userId of recipients) {
      const [header] = (await db.query(
        `INSERT IGNORE INTO mail_notifications
           (id, mail_message_id, user_id, mailbox_id, from_name, from_email, subject,
            internal_at, href, queued_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          randomUUID(),
          candidate.id,
          userId,
          mailbox.id,
          text(candidate.from_name),
          text(candidate.from_email),
          text(candidate.subject),
          candidate.internal_at instanceof Date ? candidate.internal_at : now,
          href,
          now,
        ]
      )) as [{ affectedRows?: number }, unknown];

      queued += header?.affectedRows ? 1 : 0;
    }
  }

  return { messages: candidates.length, queued };
}

/* ------------------------------------------------------------------------------------------
 * Who can be reached
 * ---------------------------------------------------------------------------------------- */

export type SubscriptionInput = {
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string | null;
};

/**
 * Records a browser's subscription, or refreshes the one it already had.
 *
 * Keyed on the hashed endpoint and not on the user, because the endpoint is the subscription: the
 * same browser signing in as somebody else must *move* the row rather than create a second one that
 * delivers the old person's mail to the new person's screen.
 */
export async function saveSubscription(
  db: NotifyDb,
  input: SubscriptionInput,
  now: Date = new Date()
): Promise<void> {
  await db.query(
    `INSERT INTO mail_push_subscriptions
       (id, user_id, endpoint_hash, endpoint, p256dh, auth, user_agent, is_active,
        failure_count, last_seen_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       user_id = VALUES(user_id),
       endpoint = VALUES(endpoint),
       p256dh = VALUES(p256dh),
       auth = VALUES(auth),
       user_agent = VALUES(user_agent),
       is_active = 1,
       failure_count = 0,
       last_seen_at = VALUES(last_seen_at),
       updated_at = VALUES(updated_at)`,
    [
      randomUUID(),
      input.userId,
      endpointHashOf(input.endpoint),
      input.endpoint,
      input.p256dh,
      input.auth,
      input.userAgent ? input.userAgent.slice(0, 255) : null,
      now,
      now,
      now,
    ]
  );
}

/**
 * Hands this browser's subscription to whoever is signed in — or takes it away.
 *
 * Run on every page load of the shell, from the browser that holds the subscription, because that is
 * the only moment anything knows which of the two facts is true:
 *
 *   * `enabled: true` — the browser has a subscription and permission to show notifications, so the
 *     person at this keyboard gets the mail. Re-pointing `user_id` is what makes a shared PC work:
 *     the subscription belongs to the profile, and the profile belongs to whoever signed in.
 *   * `enabled: false` — the profile has a subscription but notifications are not allowed, which
 *     means somebody else turned them off here. The row is deleted so the previous user's mail
 *     cannot arrive on this screen.
 */
export async function claimSubscription(
  db: NotifyDb,
  input: { endpoint: string; enabled: boolean; userId?: string },
  now: Date = new Date()
): Promise<{ claimed: boolean; known: boolean }> {
  const hash = endpointHashOf(input.endpoint);

  // `known` is the answer to a question the browser cannot ask itself: does the server still hold
  // this subscription? A row is deleted when alerts are turned off from another machine (or from
  // `/account/alerts`), and a browser that is not told would keep a subscription that nothing sends
  // to — showing "on" in the panel while no mail ever arrives.
  const existing = await rows<{ user_id: string }>(
    db,
    'SELECT user_id FROM mail_push_subscriptions WHERE endpoint_hash = ? LIMIT 1',
    [hash]
  );
  if (existing.length === 0) return { claimed: false, known: false };

  if (!input.enabled || !input.userId) {
    await db.query('DELETE FROM mail_push_subscriptions WHERE endpoint_hash = ?', [hash]);
    return { claimed: false, known: false };
  }

  await db.query(
    `UPDATE mail_push_subscriptions
        SET user_id = ?, is_active = 1, failure_count = 0, last_seen_at = ?, updated_at = ?
      WHERE endpoint_hash = ?`,
    [input.userId, now, now, hash]
  );

  return { claimed: true, known: true };
}

/** Turns alerts off for one browser. Scoped to the person, so an endpoint cannot be unsubscribed by others. */
export async function removeSubscription(
  db: NotifyDb,
  input: { userId: string; endpoint: string }
): Promise<{ removed: boolean }> {
  const [header] = (await db.query(
    'DELETE FROM mail_push_subscriptions WHERE endpoint_hash = ? AND user_id = ?',
    [endpointHashOf(input.endpoint), input.userId]
  )) as [{ affectedRows?: number }, unknown];

  return { removed: Boolean(header?.affectedRows) };
}

/**
 * Turns alerts off for one row by its id — what `/account/alerts` offers.
 *
 * The row is deleted, and the browser it belonged to finds out on its next page load: the claim
 * answers `known: false`, and the page drops its own subscription instead of believing it is still
 * subscribed. That is what makes "turn it off on the PC I left at the office" work at all.
 */
export async function revokeSubscription(
  db: NotifyDb,
  input: { userId: string; id: string }
): Promise<{ removed: boolean }> {
  const [header] = (await db.query(
    'DELETE FROM mail_push_subscriptions WHERE id = ? AND user_id = ?',
    [input.id, input.userId]
  )) as [{ affectedRows?: number }, unknown];

  return { removed: Boolean(header?.affectedRows) };
}

export type SubscriptionRow = {
  id: string;
  endpoint: string;
  user_agent: string | null;
  is_active: number;
  failure_count: number;
  last_seen_at: Date;
  last_success_at: Date | null;
};

/** The browsers one person has alerts switched on in — what `/account/alerts` lists. */
export async function listSubscriptions(db: NotifyDb, userId: string): Promise<SubscriptionRow[]> {
  return rows<SubscriptionRow>(
    db,
    `SELECT id, endpoint, user_agent, is_active, failure_count, last_seen_at, last_success_at
       FROM mail_push_subscriptions
      WHERE user_id = ?
      ORDER BY last_seen_at DESC`,
    [userId]
  );
}

/* ------------------------------------------------------------------------------------------
 * Delivery
 * ---------------------------------------------------------------------------------------- */

export type FlushResult = {
  /** Notifications looked at. */
  attempted: number;
  /** Delivered to at least one of that person's browsers. */
  sent: number;
  /** Tried and not delivered; see `mail_notifications.error` for why. */
  failed: number;
  /** Subscriptions the push service has declared dead. */
  deactivated: number;
};

/** A subscription the push service has declared finished: gone, not merely failing. */
function isGone(error: unknown): boolean {
  return error instanceof WebPushError && (error.statusCode === 404 || error.statusCode === 410);
}

/** A month is longer than any profile that is actually in use stays unopened. */
const STALE_DAYS = 30;

/**
 * Sends every queued notification whose attempts have not run out, and retires the dead.
 *
 * One `sendNotification` per (notification, subscription): a person with a laptop and a phone gets
 * two pushes for the same message, which is correct — they are two devices. The notification is
 * marked sent when *any* of them accepted it, so a broken laptop subscription does not make the phone
 * retry for ever.
 *
 * Nothing here throws for a failure the push service *reported*. A 404 or 410 means the browser is
 * gone and the subscription is switched off; anything else counts against the subscription and the
 * next run tries again. What does throw — and should — is a database that is not there.
 */
export async function flushNotifications(
  db: NotifyDb,
  options: { now?: Date } = {}
): Promise<FlushResult> {
  const config = vapidConfig();
  if (!config) return { attempted: 0, sent: 0, failed: 0, deactivated: 0 };

  ensureVapid(config);
  const now = options.now ?? new Date();

  // A profile nobody has opened for a month is a browser that was wiped or abandoned, and its
  // subscription will never be claimed again. One indexed statement, on every flush.
  await db.query(
    `UPDATE mail_push_subscriptions
        SET is_active = 0, updated_at = ?
      WHERE is_active = 1
        AND last_seen_at < ?`,
    [now, new Date(now.getTime() - STALE_DAYS * 86_400_000)]
  );

  const pending = await rows<Row>(
    db,
    `SELECT id, user_id, mail_message_id, mailbox_id, from_name, from_email, subject,
            internal_at, href
       FROM mail_notifications
      WHERE sent_at IS NULL
        AND failed_at IS NULL
        AND attempts < ?
      ORDER BY queued_at
      LIMIT ?`,
    [MAX_ATTEMPTS, MAX_SENDS_PER_RUN]
  );

  if (pending.length === 0) return { attempted: 0, sent: 0, failed: 0, deactivated: 0 };

  const userIds = [...new Set(pending.map((row) => String(row.user_id)))];
  const subscriptions = await rows<Row>(
    db,
    `SELECT id, user_id, endpoint, p256dh, auth
       FROM mail_push_subscriptions
      WHERE is_active = 1 AND user_id IN (${userIds.map(() => '?').join(', ')})`,
    userIds
  );

  const byUser = new Map<string, Row[]>();
  for (const subscription of subscriptions) {
    const key = String(subscription.user_id);
    byUser.set(key, [...(byUser.get(key) ?? []), subscription]);
  }

  let sent = 0;
  let failed = 0;
  let deactivated = 0;

  for (const notification of pending) {
    const id = String(notification.id);
    const mine = byUser.get(String(notification.user_id)) ?? [];

    if (mine.length === 0) {
      // Queued while a subscription existed, and it is gone now. Recorded as a failure so the row
      // stops being retried, with a reason that says what actually happened.
      await recordFailure(db, id, 'no active push subscription', now);
      failed += 1;
      continue;
    }

    const href = text(notification.href) ?? '/mail';
    const payload: MailNotifyPayload = {
      id: String(notification.mail_message_id),
      mailbox: text(notification.mailbox_id) ?? '',
      folder: new URLSearchParams(href.split('?')[1] ?? '').get('folder') ?? 'INBOX',
      fromName: text(notification.from_name),
      fromEmail: text(notification.from_email),
      subject: text(notification.subject),
      at: isoOf(notification.internal_at),
      href,
    };
    const body = JSON.stringify(payload);

    let delivered = 0;
    let lastError: unknown = null;

    for (const subscription of mine) {
      try {
        await sendNotification(
          {
            endpoint: String(subscription.endpoint),
            keys: { p256dh: String(subscription.p256dh), auth: String(subscription.auth) },
          },
          body,
          { TTL: PUSH_TTL_SECONDS, urgency: 'high' }
        );
        delivered += 1;
        await db.query(
          'UPDATE mail_push_subscriptions SET last_success_at = ?, failure_count = 0 WHERE id = ?',
          [now, String(subscription.id)]
        );
      } catch (error) {
        lastError = error;
        if (isGone(error)) {
          await db.query(
            'UPDATE mail_push_subscriptions SET is_active = 0, updated_at = ? WHERE id = ?',
            [now, String(subscription.id)]
          );
          deactivated += 1;
        } else {
          await db.query(
            `UPDATE mail_push_subscriptions
                SET failure_count = failure_count + 1,
                    is_active = IF(failure_count + 1 >= ?, 0, is_active),
                    updated_at = ?
              WHERE id = ?`,
            [FAILURE_LIMIT, now, String(subscription.id)]
          );
        }
      }
    }

    if (delivered > 0) {
      await db.query(
        'UPDATE mail_notifications SET sent_at = ?, attempts = attempts + 1, error = NULL WHERE id = ?',
        [now, id]
      );
      sent += 1;
    } else {
      await recordFailure(db, id, shortError(lastError ?? 'the push service accepted nothing'), now);
      failed += 1;
    }
  }

  return { attempted: pending.length, sent, failed, deactivated };
}

/**
 * Notes a failed delivery, and gives up after `MAX_ATTEMPTS`.
 *
 * `failed_at` is set by the same statement that counts the attempt, so a row is either waiting to be
 * retried (`failed_at IS NULL`) or finished with — never both, and never retried for ever because
 * two runs disagreed about the count.
 */
async function recordFailure(db: NotifyDb, id: string, reason: string, now: Date): Promise<void> {
  await db.query(
    `UPDATE mail_notifications
        SET error = ?,
            failed_at = IF(attempts + 1 >= ?, ?, NULL),
            attempts = attempts + 1
      WHERE id = ?`,
    [reason, MAX_ATTEMPTS, now, id]
  );
}

export type NotifyResult = {
  /** False when no VAPID keys are configured: nothing was read, queued or sent. */
  enabled: boolean;
  messages: number;
  queued: number;
  sent: number;
  failed: number;
  skipped?: QueueResult['skipped'];
};

/**
 * What every caller actually wants: notice the mail that just arrived in these mailboxes, then
 * deliver whatever is waiting.
 *
 * The flush is not limited to what this call queued — it drains the outbox — which is what makes the
 * five-minute sweep a retry for the listener as well as a safety net for the mirror.
 */
export async function notifyNewMail(
  db: NotifyDb,
  options: { mailboxIds: string[]; now?: Date; windowMinutes?: number; maxMessages?: number }
): Promise<NotifyResult> {
  if (!vapidConfig()) {
    return { enabled: false, messages: 0, queued: 0, sent: 0, failed: 0 };
  }

  const now = options.now ?? new Date();
  const queue = await queueNotifications(db, {
    mailboxIds: options.mailboxIds,
    now,
    windowMinutes: options.windowMinutes,
    maxMessages: options.maxMessages,
  });
  const flush = await flushNotifications(db, { now });

  return {
    enabled: true,
    messages: queue.messages,
    queued: queue.queued,
    sent: flush.sent,
    failed: flush.failed,
    skipped: queue.skipped,
  };
}
