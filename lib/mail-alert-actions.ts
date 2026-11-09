'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { getCurrentUser } from '@/lib/auth/dal';
import { revokeMailPushSubscription } from '@/lib/mail-notify';

/**
 * Turns one browser's desktop alerts off, from the list at `/account/alerts`.
 *
 * The row is named by its id and the delete is scoped to the signed-in person, so a form cannot be
 * posted to remove somebody else's subscription — the same rule the unsubscribe route follows, and
 * the reason both take an id or an endpoint from the session's owner only.
 *
 * The browser itself finds out on its next page load: the claim answers `known: false`, and the page
 * drops its own subscription. Nothing here can reach into another machine.
 */
export async function revokeMailAlertsAction(formData: FormData): Promise<void> {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const id = String(formData.get('id') ?? '').trim();
  if (!id) return;

  await revokeMailPushSubscription({ userId: user.id, id });
  revalidatePath('/account/alerts');
}
