import { Pill } from '@/components/badges';
import { ACTIVITY_TONES, EmptyRow, Pager, SectionCard } from '@/components/customer-detail/section';
import { formatDateTime } from '@/lib/format';
import type { ActivityRow, PagedResult } from '@/lib/data/types';

/**
 * An edit history, rendered the same way wherever it is shown — a customer's Updates tab
 * and a quote's. One row per change, newest first, the pill saying what kind of change it
 * was.
 *
 * A row carrying a `field_name` is one field's old → new value; a row without one is a
 * sentence about the record as a whole (`RM3001 raised by Sam`). `hrefFor` pages it,
 * because a quote and a customer spell their own URLs differently.
 */
export function ActivityList({
  title,
  activity,
  hrefFor,
}: {
  title: string;
  activity: PagedResult<ActivityRow>;
  hrefFor: (page: number) => string;
}) {
  return (
    <SectionCard title={title} count={activity.total}>
      {activity.rows.length === 0 ? (
        <EmptyRow>No changes recorded yet.</EmptyRow>
      ) : (
        <ul className="divide-y divide-[#f2e8db]">
          {activity.rows.map((entry) => (
            <li key={entry.id} className="crm-record-row px-5 py-4 text-sm">
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#7d6c58]">
                <Pill tone={ACTIVITY_TONES[entry.action] ?? 'neutral'}>{entry.action}</Pill>
                <span>{formatDateTime(entry.created_at)}</span>
                {entry.actor_name ? <span>· {entry.actor_name}</span> : null}
              </div>
              <p className="mt-2 text-[#3d342c]">
                {entry.field_name ? (
                  <>
                    <span className="font-medium text-[#2f2822]">{entry.field_name}</span>
                    {' — '}
                    <span className="text-[#7d6c58] line-through decoration-[#cbb9a4]">
                      {entry.old_value ?? '—'}
                    </span>
                    {' → '}
                    <span>{entry.new_value ?? '—'}</span>
                  </>
                ) : (
                  (entry.description ?? '—')
                )}
              </p>
            </li>
          ))}
        </ul>
      )}

      <Pager page={activity.page} pageCount={activity.pageCount} hrefFor={hrefFor} />
    </SectionCard>
  );
}
