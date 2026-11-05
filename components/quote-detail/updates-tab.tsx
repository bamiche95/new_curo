import { ActivityList } from '@/components/activity-list';
import type { ActivityRow, PagedResult } from '@/lib/data/types';
import { withFrom } from '@/lib/return-to';

/**
 * The quote's own history: when it was raised, every save since, and each field those
 * saves changed — who changed it, what it was, what it is now.
 *
 * Its customer's Updates tab carries this record's summary rows only; the detail lives
 * here, with the quote it describes.
 */
export function QuoteUpdatesTab({
  quoteId,
  activity,
  from = '',
}: {
  quoteId: string;
  activity: PagedResult<ActivityRow>;
  /** The quotes table this quote was opened from; paging keeps it. */
  from?: string;
}) {
  return (
    <ActivityList
      title="Updates"
      activity={activity}
      hrefFor={(page) =>
        withFrom(`/quotes/${quoteId}?tab=updates&activityPage=${page}`, from)
      }
    />
  );
}
