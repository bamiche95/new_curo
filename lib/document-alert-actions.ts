'use server';

import { answerDocumentExpiryAck, type DocumentExpiryAnswer } from '@/lib/document-alerts';

/** How the dialog's buttons report back. */
export type DocumentAlertActionResult = { ok: true } | { ok: false; error: string };

/**
 * Acknowledge or snooze one document's expiry reminder.
 *
 * The answer is narrowed here rather than trusted: a hand-made POST may only say one of the two
 * words, and anything else is refused rather than defaulted to a permanent acknowledge.
 *
 * Nothing is revalidated on the way out, unlike the calendar's actions. An answer changes no
 * document and no page: the reminder is read fresh by the poll (`/api/documents/alerts`), never
 * from a cached render, so re-rendering the documents table to say "I have seen this" would be
 * work for nobody.
 */
export async function answerDocumentExpiryAction(input: {
  documentId: string;
  answer: string;
}): Promise<DocumentAlertActionResult> {
  const documentId = typeof input?.documentId === 'string' ? input.documentId.trim() : '';
  if (!documentId) return { ok: false, error: 'Missing document.' };

  if (input?.answer !== 'acknowledge' && input?.answer !== 'snooze') {
    return { ok: false, error: 'Choose an answer.' };
  }

  return answerDocumentExpiryAck(documentId, input.answer as DocumentExpiryAnswer);
}
