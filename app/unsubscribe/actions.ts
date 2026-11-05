'use server';

import { unsubscribeAddress } from '@/lib/email/subscriptions';

/** Shape of the unsubscribe form's result, consumed by `useActionState`. */
export type UnsubscribeState = {
  status?: 'done';
  email?: string;
  error?: string;
};

/**
 * Confirms one unsubscribe.
 *
 * Reached without a session — that is the point of the page — so the only thing this
 * action can do is what its name says. It never reports back whether the address was
 * known to the CRM: an unauthenticated endpoint that answered "yes, we have that
 * person" would be a lookup service for anyone with a list of addresses.
 */
export async function unsubscribeAction(
  _previous: UnsubscribeState,
  formData: FormData
): Promise<UnsubscribeState> {
  const email = String(formData.get('email') ?? '').trim();
  const result = await unsubscribeAddress({ email, source: 'page', reason: 'link' });

  if (!result.ok) return { error: result.error, email };
  return { status: 'done', email: result.email };
}
