import Link from 'next/link';
import {
  Archive,
  FilePenLine,
  Folder,
  Inbox,
  RefreshCw,
  Send,
  ShieldAlert,
  Star,
  Trash2,
  type LucideIcon,
} from 'lucide-react';

import type { MirrorFolder } from '@/lib/data/mail-mirror';
import { formatDateTime, formatNumber } from '@/lib/format';
import { syncMailAction } from '@/lib/mail-actions';
import { mailHref } from '@/lib/mail-links';

/**
 * A folder's icon comes from its role, never its name: Exchange calls junk "Junk Email", the
 * bin is "Deleted Items", and a mailbox in another language renames both.
 */
const FOLDER_ICONS: Record<string, LucideIcon> = {
  inbox: Inbox,
  drafts: FilePenLine,
  sent: Send,
  archive: Archive,
  junk: ShieldAlert,
  trash: Trash2,
  flagged: Star,
  all: Folder,
};

function itemClasses(active: boolean): string {
  return `flex items-center gap-2 rounded-lg px-2.5 py-2 text-sm transition ${
    active
      ? 'bg-emerald-700 font-medium text-white dark:bg-emerald-800 dark:text-white'
      : 'text-zinc-700 hover:bg-emerald-50 dark:text-zinc-200 dark:hover:bg-emerald-950/50'
  }`;
}

/**
 * The folder rail.
 *
 * Only folders the mirror knows about are listed, and the count on the right is what the mirror
 * holds: the unread count (set by the sync from the server's flags, and moved by opening a message
 * or marking it unread again), or a warning dot for a folder the server has messages in and the
 * sync has not copied yet. Deleted Items is a third state — listed, never copied — and says so
 * rather than showing a number that is not the mirror's.
 *
 * Nested folders are indented by the depth the server reported, so `INBOX/Jake` reads as a child
 * of INBOX. A folder that holds no mail at all (a calendar somebody mirrored by hand) is hidden
 * unless it is the one being shown.
 */
export function MailFolderRail({
  mailboxEmail,
  mailboxId,
  folders,
  activePath,
  lastSyncAt,
  lastSyncError,
  search,
  page,
}: {
  mailboxEmail: string;
  mailboxId: string;
  folders: MirrorFolder[];
  /** Empty when the mailbox has no folders at all. */
  activePath: string;
  /** When the mirror last finished a run against this mailbox, or null if never. */
  lastSyncAt: Date | null;
  /** The server's sentence from the last failed run, kept until a run succeeds. */
  lastSyncError: string | null;
  /** Carried through the form so pressing Sync now does not lose the list's state. */
  search: string;
  page: number;
}) {
  const visible = folders.filter((folder) => folder.isMail || folder.path === activePath);

  // Below `lg` this rail is the panel of the drawer (`mail-folder-drawer.tsx`), so it fills it —
  // full height, square corners — rather than sitting in the page as a card; above `lg` it is the
  // card it has always been.
  return (
    <aside className="crm-panel flex h-full shrink-0 flex-col overflow-hidden rounded-none border lg:h-auto lg:w-60 lg:rounded-xl">
      <div className="shrink-0 border-b border-zinc-200 px-3 py-2.5 dark:border-zinc-800">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
          Folders
        </h2>
        <p className="mt-0.5 truncate text-xs text-zinc-500 dark:text-zinc-400" title={mailboxEmail}>
          {mailboxEmail}
        </p>
      </div>

      <nav
        aria-label="Mail folders"
        className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2"
      >
        {visible.map((folder) => {
          const Icon = FOLDER_ICONS[folder.specialUse ?? ''] ?? Folder;
          const active = folder.path === activePath;
          const unread = folder.unreadCount ?? 0;
          const total = folder.messageCount ?? folder.mirroredCount;
          // Not "nothing here": the server has messages and the mirror has none of them.
          const waiting = !folder.listedOnly && folder.mirroredCount === 0 && total > 0;

          const hint = folder.listedOnly
            ? `${folder.path} — listed only, its ${formatNumber(total)} message(s) stay in Outlook`
            : `${folder.path} — ${formatNumber(total)} on the server, ${formatNumber(
                folder.mirroredCount
              )} mirrored`;

          return (
            <Link
              key={folder.id}
              href={mailHref({ mailboxId, folderPath: folder.path })}
              aria-current={active ? 'page' : undefined}
              title={hint}
              className={itemClasses(active)}
              // Inline rather than a class: `px-2.5` and an indent utility both set padding-left,
              // and which one wins would depend on stylesheet order.
              style={folder.depth > 0 ? { paddingLeft: `${0.625 + folder.depth * 0.75}rem` } : undefined}
            >
              <Icon aria-hidden="true" size={16} strokeWidth={1.9} className="shrink-0" />
              <span className="min-w-0 flex-1 truncate">{folder.name}</span>

              {waiting ? (
                <span
                  title={`${formatNumber(total)} message(s) on the server, none copied into the CRM yet`}
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500"
                >
                  <span className="sr-only">Not copied yet</span>
                </span>
              ) : unread > 0 ? (
                <span
                  className={`shrink-0 rounded-full px-1.5 text-xs font-semibold ${
                    active
                      ? 'bg-white/20 text-white'
                      : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                  }`}
                  title={`${formatNumber(unread)} unread in the mailbox`}
                >
                  {formatNumber(unread)}
                </span>
              ) : null}
            </Link>
          );
        })}

        {folders.length === 0 ? (
          <p className="px-2 py-3 text-xs text-zinc-500 dark:text-zinc-400">
            No folder has been mirrored from this mailbox yet.
          </p>
        ) : null}

        {folders.length > visible.length ? (
          <p className="px-2 pt-1 text-xs text-zinc-500 dark:text-zinc-400">
            {formatNumber(folders.length - visible.length)} folder
            {folders.length - visible.length === 1 ? '' : 's'} holding no mail are hidden.
          </p>
        ) : null}
      </nav>

      {/*
        The mirror is only ever as fresh as its last run, and until this existed that run was
        something somebody remembered to do in a terminal. A form with server-action target, not a
        client component: it works before hydration and needs no JavaScript to submit.
      */}
      <form
        action={syncMailAction}
        className="shrink-0 space-y-1.5 border-t border-zinc-200 px-2 py-2 dark:border-zinc-800"
      >
        <input type="hidden" name="mailbox" value={mailboxId} />
        <input type="hidden" name="folder" value={activePath} />
        <input type="hidden" name="page" value={page} />
        <input type="hidden" name="q" value={search} />
        <button
          type="submit"
          className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-emerald-700 px-2 py-1.5 text-xs font-medium text-emerald-800 transition hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-300 dark:hover:bg-emerald-950/50"
        >
          <RefreshCw aria-hidden="true" size={13} strokeWidth={2} />
          Sync now
        </button>
        <p className="text-center text-xs text-zinc-500 dark:text-zinc-400">
          {lastSyncAt ? `Synced ${formatDateTime(lastSyncAt)}` : 'Never synced'}
        </p>
        {lastSyncError ? (
          <p
            title={lastSyncError}
            className="line-clamp-2 text-center text-xs text-amber-700 dark:text-amber-400"
          >
            {lastSyncError}
          </p>
        ) : null}
      </form>
    </aside>
  );
}
