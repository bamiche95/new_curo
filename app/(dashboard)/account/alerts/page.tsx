import type { Metadata } from 'next';
import Link from 'next/link';

import { verifySession } from '@/lib/auth/dal';
import { revokeMailAlertsAction } from '@/lib/mail-alert-actions';
import { listMailPushSubscriptions, mailPushKey } from '@/lib/mail-notify';
import { formatDateTime } from '@/lib/format';

export const metadata: Metadata = {
  title: 'Mail alerts',
};

/**
 * Every browser this person has desktop alerts switched on in, with the way to switch one off.
 *
 * The list exists because a subscription belongs to a browser profile and not to a person: the PC in
 * the meeting room, the laptop at home and a phone all have their own, and the only way to stop mail
 * arriving on one you no longer use is to see it listed somewhere. Each row names what the browser
 * said it was — the user agent it subscribed with — and the push service it talks to, which is what
 * tells two Chrome profiles on one PC apart.
 *
 * `last_seen_at` is refreshed by the bell's own poll, so this list stays honest without a heartbeat of
 * its own: a row nobody has been near for a month is switched off automatically (see
 * `lib/mail-notify-core.ts`).
 */
function browserLabel(userAgent: string | null): string {
  const ua = userAgent ?? '';

  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : 'A browser';

  const system = /Windows/.test(ua)
    ? 'Windows'
    : /Android/.test(ua)
      ? 'Android'
      : /iPhone|iPad|iPod/.test(ua)
        ? 'iOS'
        : /Mac OS X/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : '';

  return system ? `${browser} on ${system}` : browser;
}

/** The push service, which is the only part of the endpoint that means anything to a person. */
function serviceLabel(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return 'unknown service';
  }
}

export default async function AccountAlertsPage() {
  const user = await verifySession();
  const subscriptions = await listMailPushSubscriptions(user.id);
  const push = mailPushKey();

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">Mail alerts</h1>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          Signed in as {user.name} ({user.email})
        </p>
      </div>

      <div className="rounded-xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-950">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Browsers that get them</h2>

        {!push.enabled ? (
          <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
            Desktop alerts are not set up on this server yet — an administrator has to add the push keys.
            The bell in the top bar and the toasts in the corner work either way.
          </p>
        ) : subscriptions.length === 0 ? (
          <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
            Nothing yet. Open the bell in the top bar and press <strong>Enable desktop alerts</strong>, and
            this browser will appear here.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-zinc-200 dark:divide-zinc-800">
            {subscriptions.map((row) => (
              <li key={row.id} className="flex items-center justify-between gap-4 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-50">
                    {browserLabel(row.user_agent)}
                    {row.is_active ? null : (
                      <span className="ml-2 rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-600 dark:bg-zinc-900 dark:text-zinc-400">
                        switched off
                      </span>
                    )}
                  </p>
                  <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                    {serviceLabel(row.endpoint)} · last seen {formatDateTime(row.last_seen_at)}
                    {row.last_success_at ? ` · last delivered ${formatDateTime(row.last_success_at)}` : ''}
                  </p>
                </div>

                <form action={revokeMailAlertsAction}>
                  <input type="hidden" name="id" value={row.id} />
                  <button
                    type="submit"
                    className="crm-secondary-button shrink-0 rounded-lg border px-2 py-1 text-xs font-medium transition"
                  >
                    Turn off
                  </button>
                </form>
              </li>
            ))}
          </ul>
        )}

        <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">
          Alerts belong to the browser profile, not to the account: a shared PC notifies whoever is signed
          in on it, and turning one off here takes effect the next time that browser loads a page.
        </p>
      </div>

      <Link href="/account/password" className="text-sm font-medium text-emerald-700 hover:underline dark:text-emerald-300">
        Account security
      </Link>
    </div>
  );
}
