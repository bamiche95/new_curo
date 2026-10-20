'use server';

import { revalidatePath } from 'next/cache';

import { setCustomerAccess, type AccessWriteResult } from '@/lib/data/access';

/**
 * Flips one account's customer visibility.
 *
 * The argument is treated as untrusted — a Server Action is reachable by direct POST —
 * and the data layer re-checks `isAdmin` and writes the audit row in the same
 * transaction as the update. Only the screens that quote the switch are refreshed: the
 * change itself reaches the affected account on its next request, because the flag is
 * read with the session rather than carried inside the token.
 */
export async function setCustomerAccessAction(input: {
  userId: string;
  canViewAllCustomers: boolean;
}): Promise<AccessWriteResult> {
  const userId = typeof input?.userId === 'string' ? input.userId : '';
  if (!userId) return { ok: false, error: 'Missing user.' };

  const result = await setCustomerAccess({
    userId,
    canViewAllCustomers: input?.canViewAllCustomers === true,
  });
  if (!result.ok) return result;

  revalidatePath('/settings/access');
  revalidatePath('/settings');

  return result;
}
