'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import {
  Archive,
  CalendarDays,
  ContactRound,
  FileBarChart,
  FileMinus,
  FileText,
  FolderOpen,
  Inbox,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Mail,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  PanelsTopLeft,
  Search,
  Settings2,
  Trash2,
  UsersRound,
  X,
  type LucideIcon,
} from 'lucide-react';

import { EventReminders } from '@/components/calendar/event-reminders';
import { DocumentExpiryAlerts } from '@/components/document/document-expiry-alerts';
import { MailAlerts } from '@/components/mail/mail-alerts';
import { logoutAction } from '@/lib/auth/actions';

/** One destination in the shell's navigation. */
type NavItem = { href: string; label: string; icon: LucideIcon };

/**
 * The three lists opened most often sit at the top of the sidebar, under their
 * own heading, so the top bar can stay a quiet strip of search and controls.
 */
const WORKSPACE_LINKS: NavItem[] = [
  { href: '/customers', label: 'Customers', icon: UsersRound },
  { href: '/contacts', label: 'Contacts', icon: ContactRound },
  { href: '/quotes', label: 'Quotes', icon: FileText },
  { href: '/documents', label: 'Documents', icon: FolderOpen },
  { href: '/calendar', label: 'Calendar', icon: CalendarDays },
];

/** Everything else in the sidebar's main group. */
const SIDEBAR_LINKS: NavItem[] = [
  { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { href: '/mail', label: 'Mail', icon: Inbox },
  { href: '/reports', label: 'Reports', icon: FileBarChart },
  { href: '/campaigns', label: 'Campaigns', icon: Mail },
  { href: '/settings', label: 'Settings', icon: Settings2 },
  { href: '/account/password', label: 'Account', icon: KeyRound },
];

/** Appended to the sidebar for administrators only, under a divider. */
const ADMIN_LINKS: NavItem[] = [
  { href: '/quotes/to-be-deleted', label: 'To be deleted', icon: Trash2 },
  { href: '/documents/to-be-deleted', label: 'Documents to delete', icon: FileMinus },
  { href: '/customers/archived', label: 'Archived', icon: Archive },
];

/** A link is current when the path is exactly its `href`, or sits underneath it. */
function isCurrent(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * What waits behind one workspace row, and the noun that number counts.
 *
 * Kept here rather than inline in the map below, because every row now asks the same question and
 * the old inline ternary — one row, one condition — stopped saying the truth the moment a second
 * row had a count of its own. A link with nothing waiting answers `0`, and the badge draws nothing.
 *
 * The labels are singular or plural to match the number: they are read out in the row's own
 * `aria-label`, so a screen reader hears "Documents, 2 documents expiring" rather than "2 item".
 */
function workspaceCount(
  href: string,
  counts: { reminders: number; documents: number }
): { count: number; countLabel: string } {
  if (href === '/calendar') {
    return {
      count: counts.reminders,
      countLabel: counts.reminders === 1 ? 'reminder due' : 'reminders due',
    };
  }

  if (href === '/documents') {
    return {
      count: counts.documents,
      countLabel: counts.documents === 1 ? 'document expiring' : 'documents expiring',
    };
  }

  return { count: 0, countLabel: '' };
}

/**
 * One sidebar row: icon plus label, collapsing to the icon alone on desktop.
 *
 * `count` is whatever waits behind the row — unread mail, reminders due — and `countLabel` is
 * how that number reads out loud ("3 unread", "2 reminders due"). Nothing is drawn at zero:
 * an empty Inbox should not leave a small permanent "0" on the navigation. Beside the label
 * the count is a pill; on the icon rail there is no room for one, so it sits on the icon's
 * corner.
 */
function SidebarLink({
  item,
  active,
  collapsed,
  count = 0,
  countLabel = 'unread',
  onNavigate,
}: {
  item: NavItem;
  active: boolean;
  collapsed: boolean;
  /** What waits behind this link. Zero draws nothing. */
  count?: number;
  /** The noun that number counts, for the label a screen reader reads. */
  countLabel?: string;
  /** Fired when the row is followed, so the mobile drawer can close itself. */
  onNavigate?: () => void;
}) {
  const Icon = item.icon;
  const badge = count > 99 ? '99+' : String(count);

  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      // The badge is decoration on top of this, so the number is said once, in the label's own words.
      aria-label={count > 0 ? `${item.label}, ${count} ${countLabel}` : undefined}
      title={collapsed ? (count > 0 ? `${item.label} — ${count} ${countLabel}` : item.label) : undefined}
      className={`relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition-[background-color,color,box-shadow] duration-150 ${
        collapsed ? 'md:justify-center md:px-2' : ''
      } ${active ? 'crm-nav-active font-medium' : 'crm-nav-link font-medium'}`}
    >
      <span className="relative shrink-0">
        <Icon aria-hidden="true" size={18} strokeWidth={1.75} className="shrink-0" />
        {collapsed && count > 0 ? (
          // Only the folded rail, never the drawer: below `md` the row is expanded even when the
          // sidebar is "collapsed", and the pill beside the label is what shows there.
          <span
            aria-hidden="true"
            className="absolute -right-1.5 -top-1.5 hidden min-w-[0.95rem] rounded-full bg-[#a5652c] px-1 text-center text-[9px] font-semibold leading-[0.95rem] tabular-nums text-white md:block"
          >
            {badge}
          </span>
        ) : null}
      </span>
      <span className={`truncate ${collapsed ? 'md:hidden' : ''}`}>{item.label}</span>
      {count > 0 ? (
        <span
          aria-hidden="true"
          className={`ml-auto mr-1 shrink-0 rounded-full bg-[#a5652c] px-1.5 text-[11px] font-semibold tabular-nums leading-[1.15rem] text-white ${
            collapsed ? 'md:hidden' : ''
          }`}
        >
          {badge}
        </span>
      ) : null}
      {active ? (
        <span
          aria-hidden="true"
          className={`absolute right-2 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-full bg-[color:var(--shell-accent)] ${
            collapsed ? 'md:hidden' : ''
          }`}
        />
      ) : null}
    </Link>
  );
}

/**
 * The chrome every protected screen renders inside: a full-height sidebar that
 * carries the brand, the workspace lists (Customers, Contacts, Quotes), the rest
 * of the navigation and sign out, plus the content column beside it with a quiet
 * top bar of customer search, mail alerts and the signed-in user's avatar.
 *
 * The **Mail** row's unread badge is drawn from the bell's own count, which the
 * bell reports up through `onUnreadChange` — see `MailAlerts`. The shell does not
 * poll for it, so there is one answer for the whole chrome and one request behind
 * it. **Calendar**'s badge works the same way from `EventReminders`, which also
 * renders the app-wide reminder dialog: whatever screen somebody is on, an
 * appointment that comes due blocks it. **Documents** is the third: its count comes
 * from `DocumentExpiryAlerts`, whose dialog interrupts for a document inside its
 * expiry window, and `workspaceCount` below is what turns either number into the
 * noun a screen reader reads.
 *
 * It is one client component because the sidebar's state has to be shared between
 * the toggle at the top of the sidebar and the panel itself. `children` (the page)
 * is passed straight through, so it stays a Server Component.
 */
export function AppShell({
  user,
  mustChangePassword,
  children,
}: {
  user: { email: string; isAdmin: boolean; first_name: string; last_name: string; job_title: string | null };
  mustChangePassword: boolean;
  children: ReactNode;
}) {
  const pathname = usePathname();
  // The avatar's two letters and the label the screen reader reads for it.
  const fullName = `${user.first_name} ${user.last_name}`.trim() || user.email;
  const initials =
    `${user.first_name.trim().charAt(0)}${user.last_name.trim().charAt(0)}`.toUpperCase() ||
    user.email.charAt(0).toUpperCase() ||
    '?';
  // Desktop only: fold the sidebar down to an icon rail.
  const [collapsed, setCollapsed] = useState(false);
  // Below `md` the sidebar is off-canvas; this lifts it over the page.
  const [mobileOpen, setMobileOpen] = useState(false);
  // Unread mail, as the bell in the top bar last heard it. The bell owns the number — it is the one
  // that polls `/api/mail/alerts` — and the sidebar's **Mail** row only redraws it, so the two can
  // never show different totals. Zero on the server pass as well, which is why the markup the browser
  // hydrates has no badge in it.
  const [unreadMail, setUnreadMail] = useState(0);
  // Reminders due, as `<EventReminders />` last heard them. The same arrangement, for the same
  // reason: one poll, one number, drawn beside **Calendar**.
  const [dueReminders, setDueReminders] = useState(0);
  // Documents inside the expiry window that nobody has answered yet, as `<DocumentExpiryAlerts />`
  // last heard them — the third reader of that one idea, drawn beside **Documents**.
  const [expiringDocuments, setExpiringDocuments] = useState(0);

  // Escape closes the drawer, the way a native <dialog> would.
  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen]);

  return (
    <div className="crm-shell flex h-dvh overflow-hidden">
      {mobileOpen ? (
        <button
          type="button"
          aria-label="Close navigation"
          onClick={() => setMobileOpen(false)}
          className="fixed inset-0 z-40 bg-black/30 backdrop-blur-sm md:hidden"
        />
      ) : null}

      <aside
        className={`crm-sidebar fixed inset-y-0 left-0 z-50 flex w-72 shrink-0 flex-col overflow-hidden border-r transition-[width,transform] duration-200 md:static md:z-auto md:translate-x-0 ${
          collapsed ? 'md:w-[4.75rem]' : 'md:w-64'
        } ${mobileOpen ? 'translate-x-0' : '-translate-x-full'}`}
      >
        <div
          className={`flex h-[4.5rem] shrink-0 items-center justify-between px-4 ${
            collapsed ? 'md:justify-center md:px-2' : ''
          }`}
        >
          <Link
            href="/dashboard"
            aria-label="Curo CRM — dashboard"
            className="flex min-w-0 items-center gap-2.5"
          >
            <span className="crm-brand-mark grid size-9 shrink-0 place-items-center rounded-xl">
              <PanelsTopLeft aria-hidden="true" size={18} strokeWidth={2.2} />
            </span>
            <span
              className={`truncate text-lg font-semibold tracking-tight text-[color:var(--shell-ink)] ${
                collapsed ? 'md:hidden' : ''
              }`}
            >
              Curo
            </span>
          </Link>

          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            aria-label="Close navigation"
            className="crm-nav-link ml-auto rounded-lg p-2 transition md:hidden"
          >
            <X aria-hidden="true" size={18} />
          </button>

          {!collapsed ? (
            <button
              type="button"
              onClick={() => setCollapsed(true)}
              aria-label="Collapse navigation"
              aria-expanded
              className="crm-nav-link hidden rounded-lg p-1.5 transition md:inline-flex"
            >
              <PanelLeftClose aria-hidden="true" size={18} strokeWidth={1.75} />
            </button>
          ) : null}
        </div>

        <nav aria-label="Main navigation" className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
          <p
            className={`px-3 pb-1.5 pt-1 text-[11px] font-semibold uppercase tracking-[0.09em] text-[color:var(--shell-muted)] ${
              collapsed ? 'md:hidden' : ''
            }`}
          >
            Workspace
          </p>
          <div className="space-y-1">
            {WORKSPACE_LINKS.map((link) => {
              // Only Calendar and Documents carry a count here: the reminders that are due
              // (including the ones this person wrote today — see `lib/calendar-reminders`) and
              // the documents inside the expiry window (see `lib/document-alerts`).
              const badge = workspaceCount(link.href, {
                reminders: dueReminders,
                documents: expiringDocuments,
              });

              return (
                <SidebarLink
                  key={link.href}
                  item={link}
                  active={isCurrent(pathname, link.href)}
                  collapsed={collapsed}
                  count={badge.count}
                  countLabel={badge.countLabel}
                  onNavigate={() => setMobileOpen(false)}
                />
              );
            })}
          </div>

          <div className="mx-1 my-3 border-t border-[color:var(--shell-line)]" />

          <div className="space-y-1">
            {SIDEBAR_LINKS.map((link) => (
              <SidebarLink
                key={link.href}
                item={link}
                active={isCurrent(pathname, link.href)}
                collapsed={collapsed}
                // Only Mail has a count to show: it is the one destination with unread mail behind it.
                count={link.href === '/mail' ? unreadMail : 0}
                countLabel="unread"
                onNavigate={() => setMobileOpen(false)}
              />
            ))}
          </div>

          {user.isAdmin ? (
            <>
              <div className="mx-1 my-3 border-t border-[color:var(--shell-line)]" />
              <p
                className={`px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.09em] text-[color:var(--shell-muted)] ${
                  collapsed ? 'md:hidden' : ''
                }`}
              >
                Administration
              </p>
              <div className="space-y-1">
                {ADMIN_LINKS.map((link) => (
                  <SidebarLink
                    key={link.href}
                    item={link}
                    active={isCurrent(pathname, link.href)}
                    collapsed={collapsed}
                    onNavigate={() => setMobileOpen(false)}
                  />
                ))}
              </div>
            </>
          ) : null}
        </nav>

        <div className="shrink-0 border-t border-[color:var(--shell-line)] p-3">
          {collapsed ? (
            <button
              type="button"
              onClick={() => setCollapsed(false)}
              aria-label="Expand navigation"
              aria-expanded={false}
              className="crm-nav-link mb-2 hidden w-full items-center justify-center rounded-xl p-2 transition md:flex"
            >
              <PanelLeftOpen aria-hidden="true" size={18} strokeWidth={1.75} />
            </button>
          ) : null}
          <form action={logoutAction}>
            <button
              type="submit"
              aria-label="Log out"
              title={collapsed ? 'Log out' : undefined}
              className={`crm-logout-button flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                collapsed ? 'md:justify-center md:px-2' : ''
              }`}
            >
              <LogOut aria-hidden="true" size={18} strokeWidth={1.75} className="shrink-0" />
              <span className={`truncate ${collapsed ? 'md:hidden' : ''}`}>Log out</span>
            </button>
          </form>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="crm-header sticky top-0 z-30 flex h-[4.5rem] shrink-0 items-center gap-2 border-b px-4 sm:px-6">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            aria-label="Open navigation"
            aria-expanded={mobileOpen}
            className="crm-nav-link -ml-1 rounded-lg p-2 transition md:hidden"
          >
            <Menu aria-hidden="true" size={20} />
          </button>

          <div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-2.5 md:flex-none">
            <form
              action="/customers"
              role="search"
              className="crm-search-field hidden w-full max-w-md items-center gap-2 rounded-full px-4 py-2.5 sm:flex md:w-80"
            >
              <Search
                aria-hidden="true"
                size={16}
                className="shrink-0 text-[color:var(--shell-muted)]"
              />
              <input
                type="search"
                name="f.name"
                placeholder="Search customers…"
                aria-label="Search customers by account name"
                className="min-w-0 flex-1 bg-transparent text-sm text-[color:var(--shell-ink)] outline-none placeholder:text-[color:var(--shell-muted)]"
              />
            </form>

            <Link
              href="/customers"
              aria-label="Search customers"
              title="Search customers"
              className="crm-icon-button grid size-10 shrink-0 place-items-center rounded-full transition sm:hidden"
            >
              <Search aria-hidden="true" size={17} />
            </Link>

            <MailAlerts onUnreadChange={setUnreadMail} />

            <Link
              href="/account/password"
              aria-label={`${fullName} — account settings`}
              title={`${fullName}${user.email ? ` · ${user.email}` : ''}`}
              className="crm-avatar grid size-10 shrink-0 place-items-center rounded-full text-xs font-semibold transition"
            >
              {initials}
            </Link>
          </div>
        </header>

        {mustChangePassword ? (
          <div className="shrink-0 border-b border-amber-200 bg-amber-50 px-4 py-2 text-center text-sm text-amber-800">
            Your password was set by an administrator.{' '}
            <Link href="/account/password" className="font-medium underline">
              Choose your own password
            </Link>
            .
          </div>
        ) : null}

        <main className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6 lg:px-8">{children}</main>

        {/*
          The app-wide reminder. It lives here rather than on `/calendar` so an appointment comes
          due on whichever screen the person is on, and it is drawn outside `<main>` only because
          it is not part of the page: a native `<dialog>` is lifted into the top layer on open, so
          neither the scroll container nor the header's filter can clip it.
        */}
        <EventReminders onCountChange={setDueReminders} />

        {/* The same arrangement for documents: a certificate that lapses interrupts whichever
            screen the person is on, and the number beside **Documents** comes from this one poll. */}
        <DocumentExpiryAlerts isAdmin={user.isAdmin} onCountChange={setExpiringDocuments} />
      </div>
    </div>
  );
}
