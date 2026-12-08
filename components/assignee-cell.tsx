/**
 * Who a record is assigned to, as a table cell.
 *
 * An owner is a person *or* a group — Vtiger's `smownerid` holds one or the other — so a
 * group carries a `group` tag: `Amari Holdings group` must never be read as one person's
 * name. An unassigned record shows a dash rather than blank space, so the column still
 * says "nobody" out loud.
 *
 * Shared by the customers table and the duplicates table, so the same account can never
 * describe its owner two ways.
 */
export function AssigneeCell({
  assignedToName,
  assignedGroupName,
}: {
  assignedToName: string | null;
  assignedGroupName: string | null;
}) {
  if (assignedToName) {
    return <span className="text-zinc-700 dark:text-zinc-200">{assignedToName}</span>;
  }

  if (assignedGroupName) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <span className="truncate text-zinc-700 dark:text-zinc-200">{assignedGroupName}</span>
        <span className="shrink-0 rounded-full bg-zinc-100 px-1.5 text-[10px] uppercase tracking-wide text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
          group
        </span>
      </span>
    );
  }

  return <span className="text-xs text-zinc-400 dark:text-zinc-600">—</span>;
}
