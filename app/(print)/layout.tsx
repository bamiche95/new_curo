import type { ReactNode } from 'react';

import { verifySession } from '@/lib/auth/dal';

/**
 * The chrome-free shell the printed documents render in.
 *
 * `/quotes/<id>/print` sits in its own route group rather than under
 * `(dashboard)`, so it gets none of that layout's header, navigation or padding —
 * what the browser prints is the document alone. The session is still verified:
 * a printed quote names a customer, a contact and prices.
 */
export default async function PrintLayout({ children }: { children: ReactNode }) {
  await verifySession();

  return (
    <main className="min-h-dvh bg-zinc-100 py-6 text-zinc-900 print:bg-white print:py-0">
      {children}
    </main>
  );
}
