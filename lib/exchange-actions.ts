'use server';

import { revalidatePath } from 'next/cache';

import { verifySession } from '@/lib/auth/dal';
import {
  deleteMailbox,
  mailboxCredentials,
  recordMailboxCheck,
  saveMailbox,
  type MailboxInput,
} from '@/lib/data/exchange-mailboxes';
import { checkMailbox } from '@/lib/email/exchange-ews';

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
 * correcting a URL never means re-typing a service account's password.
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
    ewsUrl: String(formData.get('ewsUrl') ?? ''),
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
        ewsUrl: input.ewsUrl,
        verifyTls: input.verifyTls ? 'on' : '',
        isActive: input.isActive ? 'on' : '',
      },
    };
  }

  revalidatePath('/settings/mailboxes');
  revalidatePath('/settings');

  return { success: input.id ? 'Mailbox saved.' : `Mailbox ${input.name.trim()} added.` };
}

/**
 * Runs the EWS health check for one mailbox.
 *
 * Two requests, no message bodies, no changes on the Exchange side — this only proves the
 * URL, the credentials and the Inbox are usable. The outcome is stored so the list can
 * show when it last worked without asking Exchange again.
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

  const result = await checkMailbox(credentials.credentials);
  const message =
    result.ok && result.unreadCount !== null
      ? `${result.message} ${result.unreadCount.toLocaleString('en-GB')} unread in the Inbox.`
      : result.message;

  await recordMailboxCheck({ id, status: result.ok ? 'ok' : 'error', message }).catch(
    () => undefined
  );

  revalidatePath('/settings/mailboxes');

  return { ok: result.ok, message };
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
