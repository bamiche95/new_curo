/**
 * Which IMAP folders hold mail, and which hold something else.
 *
 * A mailbox is not a mail client's idea of a mailbox: Exchange lists `Calendar`, `Contacts`,
 * `Tasks`, `Notes`, `Journal`, `Outbox` and a `Sync Issues` tree beside the folders people
 * actually write mail in, and this server's own account is no exception — nineteen folders,
 * of which six carry correspondence. Copying a calendar into the mail mirror would put
 * appointments in a message list and, worse, make the rail look like the mailbox has twelve
 * folders nobody has ever received a message in.
 *
 * There is no flag to read for this. RFC 6154 defines `\Sent`, `\Drafts`, `\Junk`, `\Trash`,
 * `\Archive` and `\All` — all of them mail — and nothing at all for "this is a calendar", so a
 * server that reports `\HasChildren` and no special use for `Calendar` is saying only that it
 * has children. Classification is therefore by name, and a name that this file gets wrong costs
 * nothing permanent: `npm run mail:sync -- --folder "Notes"` mirrors any folder by name whether
 * or not it is listed here.
 *
 * No `server-only` and no `@/` imports, and no runtime import of `imap-client` at all —
 * `scripts/mail-sync.mjs` loads this file in plain Node, where a relative import without an
 * extension does not resolve. The types below are structural for that reason.
 */

/**
 * The leaf names of folders that hold something other than mail, lower-cased.
 *
 * Matched against every segment of a path, so `Calendar/Birthdays` is recognised by its
 * second half and `Sync Issues/Conflicts` by its parent.
 */
const NON_MAIL_NAMES = new Set([
  'calendar',
  'birthdays',
  'contacts',
  'suggested contacts',
  'quick contacts',
  'journal',
  'notes',
  'tasks',
  'outbox',
  'rss subscriptions',
  'sync issues',
  'conflicts',
  'local failures',
  'server failures',
  'conversation history',
  'files',
  'people i might know',
  'team mailbox',
]);

/** Enough of a folder to answer every question below, whichever side of the wire asks. */
type FolderLike = {
  path: string;
  name?: string;
  delimiter?: string | null;
  specialUse?: string | null;
  selectable?: boolean;
};

/** Segments of `path`, whichever delimiter the server uses. */
function pathSegments(path: string, delimiter?: string | null): string[] {
  // `/` is what this server reports and what nearly every server reports; a mailbox that
  // announces no delimiter has a flat namespace, so the path is one segment.
  const separator = delimiter ?? '/';
  return separator ? path.split(separator) : [path];
}

/** True when the folder is somewhere a person writes mail, not a calendar or a task list. */
export function isMailFolder(path: string, delimiter?: string | null): boolean {
  return !pathSegments(path, delimiter).some((segment) =>
    NON_MAIL_NAMES.has(segment.trim().toLowerCase())
  );
}

/** True for the folder a mailbox's deleted mail is filed to — `\Trash`, never a name. */
export function isTrashFolder(folder: FolderLike): boolean {
  return folder.specialUse?.toLowerCase() === 'trash';
}

/**
 * How deep a folder sits, counting its parent folders.
 *
 * The rail indents by this, so `INBOX/Jake` is shown under `INBOX` rather than beside it —
 * which is both what the server means and the only way a person finds six thousand messages
 * they did not know were being delivered.
 */
export function folderDepth(path: string, delimiter?: string | null): number {
  return pathSegments(path, delimiter).length - 1;
}

/** The path of the folder's parent, or `null` for a top-level folder. */
export function parentPath(path: string, delimiter?: string | null): string | null {
  const separator = delimiter ?? '/';
  if (!separator) return null;
  const cut = path.lastIndexOf(separator);
  return cut <= 0 ? null : path.slice(0, cut);
}

/**
 * The folder deleted mail is moved to.
 *
 * `null` means the mailbox has no `\Trash` folder, which is rare (Exchange always has
 * "Deleted Items") but possible on a namespace without one. The delete action refuses rather
 * than guessing a folder name, because a wrong guess files somebody's mail into a folder they
 * will never open.
 */
export function trashFolderOf<T extends FolderLike>(folders: T[]): T | null {
  return folders.find(isTrashFolder) ?? null;
}

/** Every folder the mirror should list and copy: mail only, and only ones it can open. */
export function mailFoldersOf<T extends FolderLike>(folders: T[]): T[] {
  return folders.filter(
    (folder) => isMailFolder(folder.path, folder.delimiter) && folder.selectable !== false
  );
}
