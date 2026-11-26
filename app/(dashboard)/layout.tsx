import type { ReactNode } from 'react';

import { AppShell } from '@/components/app-shell';
import { verifySession } from '@/lib/auth/dal';

/**
 * Shell for every protected screen. `verifySession()` runs on each request, so
 * this layout (and everything nested inside it) is unreachable when signed out.
 *
 * The chrome itself — the full-height sidebar (brand, the workspace lists, the
 * rest of the navigation and sign out) and the content column beside it with its
 * top bar of search, mail alerts and avatar — lives in the `AppShell` client
 * component, because the sidebar's open/collapsed state is shared between the
 * toggle in the sidebar's brand row and the panel. The shell is exactly one
 * viewport tall and never scrolls itself: the top bar is pinned, and only the
 * content area scrolls.
 * Pages that need their own panes (like the customer table with its views sidebar)
 * fill the area and scroll internally instead.
 */
export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const user = await verifySession();

  return (
    <AppShell
      user={{  email: user.email, isAdmin: user.isAdmin, first_name: user.firstName, last_name: user.lastName, job_title: user.jobTitle }}
      mustChangePassword={user.mustChangePassword}
    >
      {children}
    </AppShell>
  );
}
