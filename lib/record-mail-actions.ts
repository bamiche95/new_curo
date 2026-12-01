'use server';

/**
 * Sending a message from a customer's or a contact's own page.
 *
 * There is no document behind this one, which is the whole difference from sending a quote
 * (`lib/quote-mail-actions`): the words are the sender's, the recipients are the sender's, and the
 * only work left is deciding which record the copy belongs to and where to send them back to.
 *
 * WHAT IS TRUSTED, AND WHAT IS NOT
 *
 * The recipients, the subject and the words are posted from the window — a person is allowed to
 * write to their own customer. The record is not: the customer is re-read through `getCustomer`
 * and a posted contact id only steers the redirect after it has been shown to belong to that
 * customer, so neither can be used to file a message against somebody else's card.
 */
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { tabKey } from '@/components/customer-detail/tabs';
import { verifySession } from '@/lib/auth/dal';
import { getCustomer } from '@/lib/data/customers';
import { contactForCustomer } from '@/lib/data/mail-linking';
import { listMirrorMailboxes, mailboxSignature } from '@/lib/data/mail-mirror';
import { queryOne } from '@/lib/db';
import { bareAddress, entriesOf, isSignatureOnly, textAlternative } from '@/lib/mail-compose';
import { readPostedAttachments } from '@/lib/mail-posted-files';
import { sendMail } from '@/lib/mail-send';
import { fromParam } from '@/lib/return-to';

/** What the window shows after a send was attempted. Nothing to say is the normal case. */
export type RecordMailSendState = { error: string | null };

/** Kept under the `mediumtext` the mirror stores and the reader will render. */
const BODY_MAX = 1_000_000;

/**
 * Sends the message to whoever the window named, from the mailbox it named.
 *
 * Every refusal is a sentence and leaves the draft where it is: the window is a modal over the
 * record, so a redirect would undo the person's edits and hide the reason. Only a message the mail
 * server accepted redirects — back to the record, with `?emailed=1`, and on the tab it was on.
 */
export async function sendRecordMailAction(
  _previous: RecordMailSendState,
  formData: FormData
): Promise<RecordMailSendState> {
  const refuse = (error: string): RecordMailSendState => ({ error });

  const user = await verifySession();

  const customerId = String(formData.get('customer') ?? '').trim();
  if (!customerId) return refuse('No customer was named, so there is nothing to send.');

  // Read through the record, so a customer this account may not open cannot be emailed either.
  const customer = await getCustomer(customerId);
  if (!customer) {
    return refuse('That customer is no longer available, so the email was not sent.');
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
  const subject = String(formData.get('subject') ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 300);

  const html = String(formData.get('html') ?? '').slice(0, BODY_MAX);
  const text = textAlternative(html);

  /**
   * The files, read once and weighed before anything is sent.
   *
   * Read here rather than beside the send because the two "is there anything to say?" refusals
   * below both need to know whether a file came with the message: a message may be a file with a
   * line of greeting, or nothing but a file at all.
   */
  const attached = await readPostedAttachments(formData);
  if (!attached.ok) return refuse(attached.error);

  if (!text.trim() && attached.files.length === 0) {
    return refuse('There is nothing to send yet: write a message first.');
  }

  // The window opens with the greeting and the mailbox's signature already written, so "is there
  // any text?" is not the question — an untouched window must not send. Judged against the same
  // signature the window was seeded with, exactly as the mail composer judges its own drafts.
  //
  // A file is a message, though: sending one with nothing typed but the greeting and the signature
  // is a normal thing to do, and refusing it would make the window lie about the file it is
  // showing.
  const signature = await mailboxSignature(mailbox.id, {
    firstName: user.firstName,
    lastName: user.lastName,
    jobTitle: user.jobTitle,
  });

  if (isSignatureOnly(text, signature) && attached.files.length === 0) {
    return refuse('There is nothing to send yet: write a message first.');
  }

  // Which contact the copy belongs to: the first recipient who is one of this customer's people,
  // else the contact whose page the window was opened from — but only if that contact really is
  // one of theirs, because the id is posted from a form.
  const named = String(formData.get('contact') ?? '').trim();
  const namedContact = named
    ? await queryOne<{ id: string }>('SELECT id FROM contacts WHERE id = ? AND customer_id = ? LIMIT 1', [
        named,
        customer.id,
      ])
    : undefined;

  const contactId =
    (await contactForCustomer(customer.id, [...to, ...cc])) ?? namedContact?.id ?? null;

  const result = await sendMail({
    mailboxId: mailbox.id,
    to,
    cc,
    subject,
    text,
    html,
    attachments: attached.files,
    // The record knows exactly who it is for, so the copy is filed under that customer and contact
    // rather than guessed from the recipients (`linkSentMessage` in `lib/data/mail-linking`).
    linkedBy: user.id,
    customerId: customer.id,
    contactId,
  });
  if (!result.ok) return refuse(result.error);

  // Nothing left to file: the send path linked the copy, and a link that did not stick is repaired
  // by the next sync's address rule. None of which is worth telling the sender that the send failed.
  revalidatePath('/customers');
  revalidatePath(`/customers/${customer.id}`);
  revalidatePath('/contacts');
  revalidatePath('/mail');
  if (namedContact) revalidatePath(`/contacts/${namedContact.id}`);
  if (contactId) revalidatePath(`/contacts/${contactId}`);

  // Back where the window was opened, on the tab it was opened from: the question "did it go?" is
  // asked from the record, not from Sent Items.
  const query = new URLSearchParams({ emailed: '1' });

  const from = fromParam(String(formData.get('from') ?? '') || undefined);
  if (from) query.set('from', from);

  const tab = String(formData.get('tab') ?? '').trim();
  if (tab) query.set('tab', tabKey(tab));

  const record = namedContact ? `/contacts/${namedContact.id}` : `/customers/${customer.id}`;

  redirect(`${record}?${query.toString()}`);
}
