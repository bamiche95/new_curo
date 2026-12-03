/**
 * Which of this person's documents are about to expire, and how they answer that.
 *
 * The whole feature is one predicate, and it needs no scheduler:
 *
 *     acknowledged_at IS NULL AND (snoozed_until IS NULL OR snoozed_until < CURDATE())
 *
 * A document is *due* once its expiry is inside `EXPIRY_SOON_DAYS` either side of now — either
 * side, because a lapsed certificate is more urgent than a due one, and the person who was on
 * holiday when it lapsed still has to be told.
 *
 * Three rules keep the reminder honest:
 *
 *   * The window and the floor are the server's own clock, and the answer is computed from rows
 *     every time it is asked for. There is no catch-up, no backlog and no cursor that can go
 *     stale: a laptop that has been shut for a week asks once, about what is true now.
 *   * An answer is only believed while it still describes the document. The row carries the
 *     `expiry_at` it was given against, and the join only matches the document's current
 *     `document_expiry_date` — so correcting an expiry re-arms the reminder by itself, with no
 *     cleanup job and no second place holding the truth.
 *   * Only what this person may see: documents follow their customers, so a narrowed account is
 *     never interrupted about paperwork it cannot open.
 *
 * Answering writes rows rather than moving a marker, so it is per person (two people at two
 * keyboards answer separately), idempotent (the unique key), and permanent across restarts. A
 * snooze is "ask me tomorrow" and needs nothing to put it back: tomorrow the row's
 * `snoozed_until` is in the past, and the reminder is outstanding again by itself.
 */
import 'server-only';

import { verifySession, type AuthUser } from '@/lib/auth/dal';
import { customerScopeOf, type CustomerScope } from '@/lib/customer-scope';
import { queryOne, queryRows, run } from '@/lib/db';
import { getDocument } from '@/lib/data/documents';
import type { DocumentExpiryAlert, DocumentExpiryFeed } from '@/lib/data/types';
import { EXPIRY_SOON_DAYS } from '@/lib/document-expiry';

/** The two things a person may say to a reminder. */
export type DocumentExpiryAnswer = 'acknowledge' | 'snooze';

/**
 * How many documents one answer carries.
 *
 * The badge is a separate `COUNT`, so this cap never hides how much is outstanding — it only
 * keeps one modal to one screen. A person with forty lapsed certificates answers twenty of them,
 * and the next poll offers the rest.
 */
const ALERT_LIMIT = 20;

/** The row shape the query below answers with, before it is tidied into an alert. */
type AlertRow = {
  documentId: string;
  title: string;
  originalName: string | null;
  documentType: string | null;
  customerId: string;
  customerName: string;
  customerAccountNo: string | null;
  expiresAt: string;
};

/**
 * The part of the statement both the count and the rows share.
 *
 * `x` is joined on three conditions, and the third is the one that matters: the answer has to
 * have been given against *this* expiry. A renewed document therefore matches no row at all, and
 * the `acknowledged_at IS NULL` below reads it as unanswered — which is exactly what "it has been
 * renewed, look at it again" means.
 */
function feedSource(scope: CustomerScope | null): { from: string; where: string; params: string[] } {
  return {
    from: `FROM documents d
      JOIN customers cu ON cu.id = d.customer_id
      LEFT JOIN document_expiry_acks x
             ON x.document_id = d.id
            AND x.user_id = ?
            AND x.expiry_at = d.document_expiry_date`,
    where: `WHERE d.delete_requested_at IS NULL
        AND cu.deleted_at IS NULL
        AND d.document_expiry_date IS NOT NULL
        AND d.document_expiry_date BETWEEN NOW() - INTERVAL ? DAY AND NOW() + INTERVAL ? DAY
        AND x.acknowledged_at IS NULL
        AND (x.snoozed_until IS NULL OR x.snoozed_until < CURDATE())${scope ? `\n        AND ${scope.sql}` : ''}`,
    params: scope?.params ?? [],
  };
}

/**
 * Every document this person owes an answer to, most urgent first.
 *
 * Two statements, deliberately: the rows are capped and the badge is not, so the number beside
 * **Documents** is the truth about how much is outstanding even when the modal can only show
 * twenty of them. Both are built from `feedSource`, so they cannot drift apart, and they run
 * together rather than one after the other.
 *
 * `NOW() - INTERVAL` rather than `CURDATE()`: an expiry carries an hour, and a document that ran
 * out this morning has to be in the window this afternoon.
 */
export async function documentExpiryFeed(user: AuthUser): Promise<DocumentExpiryFeed> {
  // The reader's customer visibility, the same clause `getDocument` applies: an interrupted
  // reminder is a screen that links to the document, so it may only name documents that open.
  const scope = customerScopeOf(user, 'cu');
  const source = feedSource(scope);
  const params = [user.id, EXPIRY_SOON_DAYS, EXPIRY_SOON_DAYS, ...source.params];

  const [counted, rows] = await Promise.all([
    queryOne<{ total: number | string; today: string }>(
      `SELECT COUNT(*) AS total, DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS today
         ${source.from}
         ${source.where}`,
      params
    ),
    queryRows<AlertRow>(
      `SELECT d.id AS documentId,
              COALESCE(NULLIF(TRIM(d.title), ''), NULLIF(TRIM(d.original_name), ''), 'Untitled document') AS title,
              d.original_name AS originalName,
              d.document_type AS documentType,
              d.customer_id AS customerId,
              cu.name AS customerName,
              cu.account_no AS customerAccountNo,
              DATE_FORMAT(d.document_expiry_date, '%Y-%m-%dT%H:%i') AS expiresAt
         ${source.from}
         ${source.where}
        ORDER BY d.document_expiry_date ASC, cu.name ASC, d.created_at ASC
        LIMIT ?`,
      [...params, ALERT_LIMIT]
    ),
  ]);

  const alerts: DocumentExpiryAlert[] = rows.map((row) => ({
    documentId: row.documentId,
    title: row.title,
    originalName: row.originalName,
    documentType: row.documentType,
    customerId: row.customerId,
    customerName: row.customerName,
    customerAccountNo: row.customerAccountNo,
    expiresAt: row.expiresAt,
  }));

  return {
    // The server's day, which is what the browser remembers a dismissal against. The count query
    // always answers exactly one row, so the fallback is only there to satisfy the type.
    today: counted?.today ?? '',
    total: Number(counted?.total ?? 0),
    alerts,
  };
}

/**
 * Records one answer to one document — Acknowledge (never mention this expiry again) or Snooze
 * (ask tomorrow).
 *
 * Reading the document first is what re-checks everything a hand-made POST could lie about: the
 * session, the reader's customer scope, and whether the document is still waiting for a deletion
 * decision (`getDocument` hides those, exactly as the table does). A document with no expiry has
 * nothing to answer either, so it is refused rather than written.
 *
 * The expiry is copied from the row inside the `SELECT`, never from the caller and never from a
 * value read a moment earlier: the answer has to name the expiry the feed will compare it with,
 * and the only copy guaranteed to be that one is the column's own.
 *
 * The `ON DUPLICATE KEY` half is what makes pressing the button twice harmless, and it is also
 * where a re-armed answer has its `expiry_at` corrected — a snooze recorded against last month's
 * date would otherwise never match again.
 */
export async function answerDocumentExpiryAck(
  documentId: string,
  answer: DocumentExpiryAnswer
): Promise<{ ok: true } | { ok: false; error: string }> {
  const user = await verifySession();

  const document = await getDocument(documentId);
  if (!document) return { ok: false, error: 'That document is no longer available.' };
  if (!document.document_expiry_date) {
    return { ok: false, error: 'That document does not expire, so there is nothing to answer.' };
  }

  const acknowledge = answer === 'acknowledge';
  const column = acknowledge ? '`acknowledged_at`' : '`snoozed_until`';
  const value = acknowledge ? 'NOW()' : 'CURDATE() + INTERVAL 1 DAY';

  // A snooze leaves `acknowledged_at` alone, so it can never resurrect a document somebody has
  // already acknowledged.
  await run(
    `INSERT INTO document_expiry_acks (id, document_id, user_id, expiry_at, ${column})
     SELECT UUID(), d.id, ?, d.document_expiry_date, ${value}
       FROM documents d
      WHERE d.id = ?
     ON DUPLICATE KEY UPDATE expiry_at = VALUES(expiry_at), ${column} = ${value}`,
    [user.id, document.id]
  );

  return { ok: true };
}
