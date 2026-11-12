'use server';

/**
 * Sending a quote to the customer, with the document attached.
 *
 * The parts already existed and none of them had to be rewritten: the print route renders the
 * document, `lib/quote-pdf` prints it, `lib/mail-send` delivers it, and `lib/data/mail-mirror`
 * files the copy and links it to the customer. This module is the order they go in, and the
 * decisions that only make sense once they are all in one place.
 *
 * WHAT IS TRUSTED, AND WHAT IS NOT
 *
 * The recipients, the subject and the words are the sender's, posted from the window — a person
 * is allowed to say anything to their own customer. The *document* is not: it is rendered from the
 * stored quote by this installation itself, so it cannot be made to say something the quote does
 * not. That is why the PDF is printed from the print route rather than assembled from the posted
 * form: the attachment is the same file the customer gets from the Print button, down to the
 * last line item.
 *
 * WHY A FAILED PDF STOPS THE SEND
 *
 * A quote email without the quote is worse than no email: it arrives, it is read, and somebody has
 * to send a second one. So the PDF is printed before anything is sent, and a browser that will not
 * print comes back as a sentence in the window (`lib/quote-pdf` says why) with the draft intact.
 *
 * The success path redirects to the quote with `?emailed=1`, the same way the builder redirects to
 * the print route with `?created=1`: the flag is a short code, never free text, so the URL cannot
 * put words on the screen.
 */
import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { verifySession } from '@/lib/auth/dal';
import { linkMailMessage, listMirrorMailboxes } from '@/lib/data/mail-mirror';
import { getQuoteDocument } from '@/lib/data/quotes';
import { queryOne } from '@/lib/db';
import { appInternalOrigin } from '@/lib/env';
import { bareAddress, entriesOf, textAlternative } from '@/lib/mail-compose';
import { sendMail } from '@/lib/mail-send';
import { renderQuotePdf } from '@/lib/quote-pdf';

/** What the window shows after a send was attempted. Nothing to say is the normal case. */
export type QuoteMailSendState = { error: string | null };

/** Kept under the `mediumtext` the mirror stores and the reader will render. */
const BODY_MAX = 1_000_000;

/**
 * The name the customer's copy is saved under.
 *
 * A filename is a filename: the quote number and the customer's name, with everything Windows
 * refuses in a name taken out. It is also what the customer sees in their inbox before opening
 * the message, so it is worth being readable rather than a UUID.
 */
function pdfFilename(quote: { quote_no: string | null; customer: { name: string } }): string {
  const parts = [quote.quote_no?.trim() || 'Quote', quote.customer.name.trim()]
    .filter(Boolean)
    .join(' - ');
  const clean = parts.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  return `${clean.slice(0, 120) || 'Quote'}.pdf`;
}

/**
 * The contact the message is really going to.
 *
 * The sender picks from the customer's contacts, so the answer is nearly always the first thing
 * they clicked — but the field is a text field, and a colleague's address typed into it is still
 * a message to that colleague. Matching on the addresses that were actually used is what keeps a
 * customer's Emails tab and each contact's card honest about who was written to.
 */
async function contactFor(
  quote: { contact: { id: string } | null; customer: { id: string } },
  addresses: string[]
): Promise<string | null> {
  const bare = addresses
    .map((entry) => bareAddress(entry))
    .filter((address): address is string => address !== null);

  if (bare.length > 0) {
    const row = await queryOne<{ id: string }>(
      `SELECT id FROM contacts
        WHERE customer_id = ? AND email IS NOT NULL AND email <> ''
          AND LOWER(email) IN (${bare.map(() => '?').join(', ')})
        ORDER BY id ASC
        LIMIT 1`,
      [quote.customer.id, ...bare.map((address) => address.toLowerCase())]
    );
    if (row) return row.id;
  }

  return quote.contact?.id ?? null;
}

/**
 * Sends the quote, with the document attached, to whoever the window named.
 *
 * Every refusal is a sentence and leaves the draft where it is: the window is a modal over the
 * quote, so throwing the person back to a redirect would undo their edits and hide the reason.
 * Only a message the mail server accepted redirects, and it redirects to the quote rather than to
 * Sent Items — the question "did it go?" is asked from the quote, not from the mail screen.
 */
export async function sendQuoteMailAction(
  _previous: QuoteMailSendState,
  formData: FormData
): Promise<QuoteMailSendState> {
  const refuse = (error: string): QuoteMailSendState => ({ error });

  const user = await verifySession();

  const quoteId = String(formData.get('quote') ?? '').trim();
  if (!quoteId) return refuse('No quote was named, so there is nothing to send.');

  // Read through the document, so a quote marked for deletion is as unsendable as it is unprintable.
  const quote = await getQuoteDocument(quoteId);
  if (!quote) {
    return refuse('That quote is no longer available, so its email was not sent.');
  }

  const mailboxId = String(formData.get('mailbox') ?? '').trim();
  const mailboxes = await listMirrorMailboxes(user);
  const mailbox = mailboxes.find((row) => row.id === mailboxId);
  if (!mailbox) return refuse('That mailbox is not one you can send from.');

  const to = entriesOf(String(formData.get('to') ?? ''));
  const cc = entriesOf(String(formData.get('cc') ?? ''));
  if (to.length === 0 && cc.length === 0) {
    return refuse('A message needs at least one recipient.');
  }

  const invalid = [...to, ...cc].filter((entry) => bareAddress(entry) === null);
  if (invalid.length > 0) {
    return refuse(`This is not an email address: ${invalid.slice(0, 3).join(', ')}.`);
  }

  // A newline in a Subject would let a browser split the header, so it is flattened first.
  const subject =
    String(formData.get('subject') ?? '')
      .replace(/[\r\n]+/g, ' ')
      .trim()
      .slice(0, 300) ||
    `Quote ${quote.quote_no ?? quote.quote_name}`.slice(0, 300);

  const html = String(formData.get('html') ?? '').slice(0, BODY_MAX);
  const text = textAlternative(html);
  if (!text.trim()) return refuse('There is nothing to send yet: write a message first.');

  // The attachment is printed from the print route, as the signed-in person, before anything is
  // sent: a quote email that arrives without its quote is worse than one that never arrives.
  const jar = await cookies();
  const pdf = await renderQuotePdf({
    url: `${appInternalOrigin()}/quotes/${quote.id}/print`,
    cookies: jar.getAll().map((cookie) => ({ name: cookie.name, value: cookie.value })),
  });
  if (!pdf.ok) {
    return refuse(`The quote could not be attached as a PDF, so nothing was sent. ${pdf.error}`);
  }

  const result = await sendMail({
    mailboxId: mailbox.id,
    to,
    cc,
    subject,
    text,
    html,
    attachments: [
      {
        filename: pdfFilename(quote),
        contentType: 'application/pdf',
        content: pdf.pdf,
      },
    ],
  });
  if (!result.ok) return refuse(result.error);

  // The message is out; what is left is bookkeeping, and none of it is worth telling the sender
  // that the send failed. A link that did not stick is repaired by the next sync's address rule.
  if (result.messageId) {
    try {
      await linkMailMessage({
        id: result.messageId,
        customerId: quote.customer.id,
        contactId: await contactFor(quote, [...to, ...cc]),
        linkedBy: user.id,
      });
    } catch {
      // Nothing to do: the customer still has the email, and the mail screen still has the copy.
    }
  }

  revalidatePath('/quotes');
  revalidatePath(`/quotes/${quote.id}`);
  revalidatePath('/customers');
  revalidatePath(`/customers/${quote.customer.id}`);
  revalidatePath('/mail');

  redirect(`/quotes/${quote.id}?emailed=1`);
}

