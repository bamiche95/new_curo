'use server';

import { revalidatePath } from 'next/cache';

import { verifySession } from '@/lib/auth/dal';
import {
  deleteMailbox,
  mailboxCredentials,
  recordMailboxCheck,
  saveMailbox,
  saveMailboxSignature,
  type MailboxInput,
} from '@/lib/data/exchange-mailboxes';
import { checkMailbox } from '@/lib/email/exchange-ews';
import { probeMailbox } from '@/lib/exchange/imap-client';

/** Shape of the mailbox form's result, consumed by `useActionState`. */
export type MailboxFormState = {
  error?: string;
  success?: string;
  values?: Record<string, string>;
};

/** What a check answers, shown beside the row it belongs to. */
export type MailboxCheckOutcome = { ok: boolean; message: string };

/**
 * Creates or updates a mailbox.
 *
 * The password field is optional when editing: empty means "keep the stored one", so
 * correcting a host or a port never means re-typing a service account's password.
 */
export async function saveMailboxAction(
  _previous: MailboxFormState,
  formData: FormData
): Promise<MailboxFormState> {
  const input: MailboxInput = {
    id: String(formData.get('mailboxId') ?? '').trim() || undefined,
    name: String(formData.get('name') ?? ''),
    email: String(formData.get('email') ?? ''),
    username: String(formData.get('username') ?? ''),
    password: String(formData.get('password') ?? ''),
    imapHost: String(formData.get('imapHost') ?? ''),
    imapPort: String(formData.get('imapPort') ?? ''),
    imapSecure: formData.get('imapSecure') !== null,
    smtpHost: String(formData.get('smtpHost') ?? ''),
    smtpPort: String(formData.get('smtpPort') ?? ''),
    smtpSecure: formData.get('smtpSecure') !== null,
    verifyTls: formData.get('verifyTls') !== null,
    isActive: formData.get('isActive') !== null,
  };

  const result = await saveMailbox(input);

  if (!result.ok) {
    return {
      error: result.error,
      values: {
        mailboxId: input.id ?? '',
        name: input.name,
        email: input.email,
        username: input.username,
        imapHost: input.imapHost,
        imapPort: input.imapPort,
        imapSecure: input.imapSecure ? 'on' : '',
        smtpHost: input.smtpHost,
        smtpPort: input.smtpPort,
        smtpSecure: input.smtpSecure ? 'on' : '',
        verifyTls: input.verifyTls ? 'on' : '',
        isActive: input.isActive ? 'on' : '',
      },
    };
  }

  revalidatePath('/settings/mailboxes');
  revalidatePath('/settings');

  return { success: input.id ? 'Mailbox saved.' : `Mailbox ${input.name.trim()} added.` };
}

/** Shape of the signature form's result, consumed by `useActionState` on one mailbox's row. */
export type SignatureFormState = {
  error?: string;
  success?: string;
};

/**
 * Writes the signature the mail from one mailbox carries.
 *
 * Its own action rather than another field on the mailbox form, because they answer different
 * questions: that form proves a server and a password work, this one writes a page of HTML that
 * leaves with every message. A save here revalidates the mail screen too — the next compose
 * window has to open with what was just saved, and that window is rendered from `/mail`.
 */
export async function saveMailboxSignatureAction(
  _previous: SignatureFormState,
  formData: FormData
): Promise<SignatureFormState> {
  const result = await saveMailboxSignature({
    id: String(formData.get('mailboxId') ?? ''),
    html: String(formData.get('signatureHtml') ?? ''),
  });

  if (!result.ok) return { error: result.error };

  revalidatePath('/settings/mailboxes');
  revalidatePath('/mail');

  return {
    success: result.saved
      ? 'Signature saved. New messages, replies and forwards from this mailbox open with it.'
      : 'Signature removed. Messages from this mailbox open empty again.',
  };
}

/**
 * Runs the health check for one mailbox and remembers the answer.
 *
 * Over IMAP that is one connection: sign in, list the folders, name the folder a sent copy
 * would be filed to. A mailbox still on EWS gets the old pair of SOAP calls until somebody
 * opens it and saves it. Either way the outcome is stored, so the list can show when it last
 * worked without asking the server again.
 */
export async function checkMailboxAction(mailboxId: string): Promise<MailboxCheckOutcome> {
  const user = await verifySession();
  if (!user.isAdmin) {
    return { ok: false, message: 'Only an administrator can check a mailbox.' };
  }

  const id = typeof mailboxId === 'string' ? mailboxId : '';
  if (!id) return { ok: false, message: 'Missing mailbox.' };

  const credentials = await mailboxCredentials(id);
  if (!credentials.ok) {
    await recordMailboxCheck({ id, status: 'error', message: credentials.error }).catch(
      () => undefined
    );
    return { ok: false, message: credentials.error };
  }

  let outcome: MailboxCheckOutcome;
  // Left undefined for a protocol that cannot answer it, so a failure never wipes the folder
  // a previous check discovered.
  let sentFolder: string | null | undefined;

  if (credentials.protocol === 'imap') {
    const probe = await probeMailbox(credentials.settings);

    if (probe.ok) {
      // Only folders that reported a count are summed: a server may answer without them, and
      // "0 messages" would then be a claim the check has not made.
      const counted = probe.folders.filter((folder) => folder.messageCount !== null);
      const messages = counted.reduce((total, folder) => total + (folder.messageCount ?? 0), 0);
      const story = counted.length
        ? `${messages.toLocaleString('en-GB')} messages in ${counted.length} folder${
            counted.length === 1 ? '' : 's'
          }`
        : `${probe.folders.length} folder${probe.folders.length === 1 ? '' : 's'}`;

      sentFolder = probe.sentFolder;
      outcome = {
        ok: true,
        message: `Signed in over IMAP. ${story}. ${
          probe.sentFolder
            ? `Sent copies will be filed to ${probe.sentFolder}.`
            : 'No Sent folder was recognised, so a sent copy has nowhere to go yet.'
        }`,
      };
    } else {
      outcome = { ok: false, message: probe.error };
    }
  } else {
    const result = await checkMailbox(credentials.credentials);
    outcome = {
      ok: result.ok,
      message:
        result.ok && result.unreadCount !== null
          ? `${result.message} ${result.unreadCount.toLocaleString('en-GB')} unread in the Inbox.`
          : result.message,
    };
  }

  await recordMailboxCheck({
    id,
    status: outcome.ok ? 'ok' : 'error',
    message: outcome.message,
    sentFolder,
  }).catch(() => undefined);

  revalidatePath('/settings/mailboxes');

  return outcome;
}

/** Removes one mailbox and the credentials stored with it. */
export async function deleteMailboxAction(
  mailboxId: string
): Promise<{ ok: boolean; error?: string }> {
  const id = typeof mailboxId === 'string' ? mailboxId : '';
  if (!id) return { ok: false, error: 'Missing mailbox.' };

  const result = await deleteMailbox(id);
  if (!result.ok) return { ok: false, error: result.error };

  revalidatePath('/settings/mailboxes');
  revalidatePath('/settings');

  return { ok: true };
}
