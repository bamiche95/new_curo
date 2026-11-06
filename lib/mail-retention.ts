/**
 * How long a message deleted from the CRM can be brought back.
 *
 * Deleting is a `MOVE` to the mailbox's `\Trash` folder, so the message itself is never
 * destroyed here — Outlook's own "keep deleted items for N days" governs that, and this
 * number cannot extend it. What the CRM keeps is a *pointer*: the message row follows the
 * message into the trash folder, with the folder and UID it came from, so restoring it is one
 * more `MOVE` and no download. After this many days the pointer is dropped.
 *
 * Fourteen days rather than thirty, because the pointer exists for the moment somebody
 * realises they deleted the wrong thing, and that moment is nearly always within two weeks;
 * a longer window would only keep rows that nobody will ever ask for. It is deliberately
 * *shorter* than Exchange's thirty-day default so the CRM can never be the reason a message
 * became unrecoverable — it forgets first, and says so.
 *
 * No `server-only` and no relative imports: `scripts/mail-sync.mjs` loads this in plain Node
 * to expire the pointers it can no longer honour.
 */

/** Days a deleted message stays restorable from the CRM's Deleted Items view. */
export const TRASH_HOLD_DAYS = 14;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** The last moment the message can be restored, given when it was deleted. */
export function holdEndsAt(deletedAt: Date): Date {
  return new Date(deletedAt.getTime() + TRASH_HOLD_DAYS * MS_PER_DAY);
}

/** True once the pointer is older than the hold window and the purge may drop it. */
export function isHoldExpired(deletedAt: Date, now: Date = new Date()): boolean {
  return holdEndsAt(deletedAt).getTime() <= now.getTime();
}

const HOLD_FORMAT = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

/** "restorable until 20 Nov 2026" — the date, not a countdown, because dates are checkable. */
export function holdEndsAtLabel(deletedAt: Date): string {
  return `restorable until ${HOLD_FORMAT.format(holdEndsAt(deletedAt))}`;
}

/** The sentence the deleted-message banner and the trash header share. */
export const HOLD_SENTENCE = `Deleted messages can be restored from Deleted Items for ${TRASH_HOLD_DAYS} days.`;
