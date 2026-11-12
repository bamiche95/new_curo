import Link from 'next/link';
import { ArrowUpRight, Building2, Files, Inbox, Layers3, Mail, Palette, ShieldCheck, SlidersHorizontal, UsersRound } from 'lucide-react';

import { Pill } from '@/components/badges';

/** The dashboard's card look, reused so the two grids cannot drift apart. */
const cardClasses = 'crm-panel flex h-full min-h-44 flex-col rounded-xl border p-5';

const AREA_ICONS = {
  Industries: Building2,
  'Customer statuses': Palette,
  'Custom fields': SlidersHorizontal,
  'Quote types': Files,
  Users: UsersRound,
  'Customer access': ShieldCheck,
  'Assignment groups': Layers3,
  'Email & campaigns': Mail,
  Mailboxes: Inbox,
} as const;

export type SettingsCardProps = {
  title: string;
  description: string;
  /** A live one-liner, e.g. `42 industries`. */
  stat: string;
  /** `null` while the area has no page yet: the card renders, but has nothing to click. */
  href: string | null;
  /**
   * Marks an area whose page is administrator-only. It is read by the hub, which
   * renders those cards for administrators alone — the page 404s for everyone else,
   * and the permission itself is enforced again in the data layer.
   */
  adminOnly?: boolean;
};

/**
 * One area of reference data on the settings hub.
 *
 * Two variants of the same card: a link once the page exists, and a dashed,
 * non-clickable card — badged **Coming soon** — until then, so the hub can never
 * lead to a 404.
 */
export function SettingsCard({ title, description, stat, href }: SettingsCardProps) {
  const Icon = AREA_ICONS[title as keyof typeof AREA_ICONS] ?? Files;
  const body = (
    <>
      <div className="flex items-start justify-between gap-3">
        <span className="grid size-11 place-items-center rounded-xl bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
          <Icon aria-hidden="true" size={21} strokeWidth={1.8} />
        </span>
        {href ? <ArrowUpRight aria-hidden="true" className="text-zinc-400" size={18} /> : <Pill>Coming soon</Pill>}
      </div>

      <h2 className={`mt-4 text-base font-semibold ${href ? 'text-zinc-900 dark:text-zinc-50' : 'text-zinc-600 dark:text-zinc-300'}`}>
        {title}
      </h2>

      <p className="mt-1 text-sm leading-6 text-zinc-600 dark:text-zinc-400">{description}</p>

      <p className="mt-auto pt-4 text-xs font-medium text-emerald-800 dark:text-emerald-300">{stat}</p>
    </>
  );

  if (href) {
    return (
      <Link
        href={href}
        className={`${cardClasses} transition duration-200 hover:-translate-y-0.5 hover:border-emerald-300 hover:shadow-lg dark:hover:border-emerald-800`}
      >
        {body}
      </Link>
    );
  }

  return <div className={`${cardClasses} border-dashed`}>{body}</div>;
}