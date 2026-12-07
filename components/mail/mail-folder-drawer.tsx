'use client';

import { Menu } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState, type MouseEvent, type ReactNode } from 'react';

/**
 * The folder rail, folded into a drawer on a phone.
 *
 * Below `lg` the mail screen has no room for a rail beside the list, so the rail becomes a panel
 * that slides in over the list rather than a card stacked above it — the same movement the app
 * shell's own navigation makes (`components/app-shell.tsx`), and for the same reason: the list is
 * what a phone opened the screen for.
 *
 * This is a client component for exactly two things, the open flag and knowing when the screen has
 * changed. The screen itself lives in the URL (`lib/mail-links`), so choosing a folder is a
 * navigation and not a state change: the moment the query string moves — a folder, a page, a
 * message, a search, the Sync now redirect, the browser's Back button — the drawer has done its
 * job and folds away. The rail still renders on the server and arrives as `children`, so it holds
 * no state that this wrapper could lose.
 *
 * Above `lg` the wrapper is `display: contents`, so the rail is once again a direct child of the
 * screen's row and the desktop layout is byte-for-byte what it was.
 */
export function MailFolderDrawer({ label, children }: { label: string; children: ReactNode }) {
  // Every parameter, in order, as one string: the mail screen keeps all of its state here, so this
  // changes exactly when the screen behind the drawer does.
  const screen = useSearchParams().toString();

  // *Which screen it was opened on*, not merely whether it is open — and null when it is shut.
  // That is what lets a navigation close it with no effect and no second render: a different
  // folder, page, search or notice is a different string, so the panel is open only while the
  // screen is still the one it was opened on. There is no state to synchronise, because the URL
  // already is the state.
  const [openedOn, setOpenedOn] = useState<string | null>(null);
  const open = openedOn !== null && openedOn === screen;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenedOn(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  /**
   * The rail's folders are links and its **Sync now** is a form, so closing on the click rather
   * than waiting for the query string keeps the panel from hanging over the next screen while it
   * loads. A click on the panel's own chrome — its heading, the message-count text — is not a
   * navigation and leaves it open.
   */
  function closeOnAction(event: MouseEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    if (target.closest('a[href], form')) setOpenedOn(null);
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpenedOn(screen)}
        aria-expanded={open}
        aria-controls="mail-folder-drawer"
        className="crm-panel flex items-center gap-2 rounded-xl border px-3 py-2 text-sm font-medium text-zinc-800 transition hover:bg-emerald-50 lg:hidden dark:text-zinc-100 dark:hover:bg-emerald-950/50"
      >
        <Menu aria-hidden="true" size={18} strokeWidth={1.9} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate text-left">{label}</span>
        <span className="sr-only"> — open the folder list</span>
      </button>

      {open ? (
        <button
          type="button"
          onClick={() => setOpenedOn(null)}
          aria-label="Close the folder list"
          className="fixed inset-0 z-40 bg-black/30 backdrop-blur-sm lg:hidden"
        />
      ) : null}

      <div
        id="mail-folder-drawer"
        onClick={closeOnAction}
        className={`fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col shadow-xl transition-transform duration-200 ease-out lg:contents ${
          open ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {children}
      </div>
    </>
  );
}
