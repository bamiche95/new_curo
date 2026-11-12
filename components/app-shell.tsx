'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import {
  Archive,
  ContactRound,
  FileBarChart,
  FileMinus,
  FileText,
  Inbox,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Mail,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  PanelsTopLeft,
  Settings2,
  Trash2,
  UsersRound,
  X,
  type LucideIcon,
} from 'lucide-react';

import { MailAlerts } from '@/components/mail/mail-alerts';
import { logoutAction } from '@/lib/auth/actions';

/** One destination in the shell's navigation. */
type NavItem = { href: string; label: string; icon: LucideIcon };

/**
 * The three lists opened most often stay on the top bar, so they are one click
 * away at every screen size.
 */
const PRIMARY_LINKS: NavItem[] = [
  { href: '/customers', label: 'Customers', icon: UsersRound },
  { href: '/contacts', label: 'Contacts', icon: ContactRound },
  { href: '/quotes', label: 'Quotes', icon: FileText },
];

/** Everything else lives in the collapsible sidebar. */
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

/** One sidebar row: icon plus label, collapsing to the icon alone on desktop. */
function SidebarLink({
  item,
  active,
  collapsed,
  onNavigate,
}: {
  item: NavItem;
  active: boolean;
  collapsed: boolean;
  /** Fired when the row is followed, so the mobile drawer can close itself. */
  onNavigate?: () => void;
}) {
  const Icon = item.icon;

  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      title={collapsed ? item.label : undefined}
      className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition ${
        collapsed ? 'md:justify-center md:px-2' : ''
      } ${
        active
          ? 'bg-emerald-700 font-medium text-white dark:bg-emerald-800 dark:text-white'
          : 'crm-nav-link font-medium'
      }`}
    >
      <Icon aria-hidden="true" size={18} strokeWidth={1.9} className="shrink-0" />
      <span className={`truncate ${collapsed ? 'md:hidden' : ''}`}>{item.label}</span>
    </Link>
  );
}

/**
 * The chrome every protected screen renders inside: a collapsible sidebar that
 * carries the secondary navigation, a top bar with the three primary lists, the
 * signed-in user and sign out, and the scrolling content area.
 *
 * It is one client component because the sidebar's state has to be shared between
 * the toggle in the top bar and the panel itself. `children` (the page) is passed
 * straight through, so it stays a Server Component.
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
  console.log('AppShell user:', user);
  const pathname = usePathname();
  // Desktop only: fold the sidebar down to an icon rail.
  const [collapsed, setCollapsed] = useState(false);
  // Below `md` the sidebar is off-canvas; this lifts it over the page.
  const [mobileOpen, setMobileOpen] = useState(false);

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
    <div className="crm-shell flex h-screen flex-col overflow-hidden bg-zinc-50 dark:bg-black">
      <header className="crm-header sticky top-0 z-30 shrink-0 border-b border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex items-center gap-3 px-4 py-3 sm:px-6">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            aria-label="Open navigation"
            aria-expanded={mobileOpen}
            className="crm-nav-link -ml-1 rounded-lg p-2 transition md:hidden"
          >
            <Menu aria-hidden="true" size={20} />
          </button>

          <button
            type="button"
            onClick={() => setCollapsed((value) => !value)}
            aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'}
            aria-expanded={!collapsed}
            className="crm-nav-link hidden rounded-lg p-2 transition md:inline-flex"
          >
            {collapsed ? <PanelLeftOpen aria-hidden="true" size={18} /> : <PanelLeftClose aria-hidden="true" size={18} />}
          </button>

          <Link
            href="/dashboard"
            className="flex shrink-0 items-center gap-2.5 text-base font-semibold tracking-tight text-zinc-900 dark:text-zinc-50"
          >
            <span className="crm-brand-mark grid size-9 place-items-center rounded-xl">
              <PanelsTopLeft aria-hidden="true" size={18} strokeWidth={2.2} />
            </span>
            <span className="hidden sm:inline">
              Curo <span className="text-emerald-700 dark:text-emerald-300">CRM</span>
            </span>
          </Link>

          <nav aria-label="Primary navigation" className="flex min-w-0 items-center gap-1 overflow-x-auto">
            {PRIMARY_LINKS.map((link) => {
              const active = isCurrent(pathname, link.href);
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  aria-current={active ? 'page' : undefined}
                  className={`inline-flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition ${
                    active ? 'bg-emerald-700 text-white dark:bg-emerald-800 dark:text-white' : 'crm-nav-link'
                  }`}
                >
                  <link.icon aria-hidden="true" size={16} strokeWidth={1.9} />
                  {link.label}
                </Link>
              );
            })}
          </nav>

          <div className="ml-auto flex shrink-0 items-center justify-end gap-3">
            <MailAlerts />
            <div className="hidden text-right text-xs leading-tight sm:block">
              <p className="font-medium text-zinc-900 dark:text-zinc-100">{user.first_name} {user.last_name}</p>
              <p className="text-zinc-500 dark:text-zinc-400">{user.email}</p>
            </div>
            <form action={logoutAction}>
              <button
                type="submit"
                className="crm-secondary-button inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium transition"
              >
                <LogOut aria-hidden="true" size={15} />
                <span className="hidden sm:inline">Sign out</span>
              </button>
            </form>
          </div>
        </div>
      </header>

      {mustChangePassword ? (
        <div className="shrink-0 border-b border-amber-200 bg-amber-50 px-4 py-2 text-center text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
          Your password was set by an administrator.{' '}
          <Link href="/account/password" className="font-medium underline">
            Choose your own password
          </Link>
          .
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        {mobileOpen ? (
          <button
            type="button"
            aria-label="Close navigation"
            onClick={() => setMobileOpen(false)}
            className="fixed inset-0 z-40 bg-black/40 backdrop-blur-sm md:hidden"
          />
        ) : null}

        <aside
          className={`crm-sidebar fixed inset-y-0 left-0 z-50 flex w-72 shrink-0 flex-col overflow-hidden border-r border-zinc-200 transition-[width,transform] duration-200 md:static md:z-auto md:translate-x-0 dark:border-zinc-800 ${
            collapsed ? 'md:w-[4.25rem]' : 'md:w-60'
          } ${mobileOpen ? 'translate-x-0' : '-translate-x-full'}`}
        >
          <div className="flex h-14 shrink-0 items-center justify-between border-b border-zinc-200 px-3 md:hidden dark:border-zinc-800">
            <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Menu</span>
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              aria-label="Close navigation"
              className="crm-nav-link rounded-lg p-2 transition"
            >
              <X aria-hidden="true" size={18} />
            </button>
          </div>

          <nav aria-label="Main navigation" className="min-h-0 flex-1 space-y-1 overflow-y-auto p-3">
            {SIDEBAR_LINKS.map((link) => (
              <SidebarLink
                key={link.href}
                item={link}
                active={isCurrent(pathname, link.href)}
                collapsed={collapsed}
                onNavigate={() => setMobileOpen(false)}
              />
            ))}

            {user.isAdmin ? (
              <>
                <div className="my-2 border-t border-zinc-200 dark:border-zinc-800" />
                <p
                  className={`px-3 pb-1 text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400 ${
                    collapsed ? 'md:hidden' : ''
                  }`}
                >
                  Administration
                </p>
                {ADMIN_LINKS.map((link) => (
                  <SidebarLink
                    key={link.href}
                    item={link}
                    active={isCurrent(pathname, link.href)}
                    collapsed={collapsed}
                    onNavigate={() => setMobileOpen(false)}
                  />
                ))}
              </>
            ) : null}
          </nav>
        </aside>

        <main className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6 lg:px-8">{children}</main>
      </div>
    </div>
  );
}
