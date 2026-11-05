import { ActivityList } from '@/components/activity-list';
import type { ActivityRow, PagedResult } from '@/lib/data/types';
import { withFrom } from '@/lib/return-to';

/**
 * The customer's edit history: one row per change, whoever made it.
 *
 * A quote's field-level rows are the quote's own history and are left out here, so a save
 * shows up once (see `getCustomerActivity`) — open the quote itself for the detail.
 */
export function UpdatesTab({
  customerId,
  activity,
  from = '',
}: {
  customerId: string;
  activity: PagedResult<ActivityRow>;
  /** The customers table this record was opened from; paging keeps it. */
  from?: string;
}) {
  return (
    <ActivityList
      title="Updates"
      activity={activity}
      hrefFor={(page) =>
        withFrom(`/customers/${customerId}?tab=updates&activityPage=${page}`, from)
      }
    />
  );
}
