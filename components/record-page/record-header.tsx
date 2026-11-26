import { ChevronLeft } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';

/**
 * The way back out of a record, sitting above its header.
 *
 * It returns to the list the record was opened from (`?from=`), and its label names
 * that list, so a customer opened from the quotes table says so.
 */
export function RecordBackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      href={href}
      className="group inline-flex items-center gap-1.5 rounded-full text-sm font-medium text-[#6b5f54] transition hover:text-[#5b4023]"
    >
      <ChevronLeft
        aria-hidden="true"
        className="transition-transform group-hover:-translate-x-0.5"
        size={16}
        strokeWidth={1.9}
      />
      {label}
    </Link>
  );
}

/** The record's face: initials in a circular badge, or an icon for a document. */
export function RecordAvatar({ initials, icon }: { initials?: string; icon?: ReactNode }) {
  return (
    <span
      aria-hidden="true"
      className="crm-record-avatar grid size-[4.5rem] shrink-0 place-items-center rounded-full text-xl font-semibold tracking-wide"
    >
      {initials ?? icon}
    </span>
  );
}

/**
 * One labelled fact along the header's foot — an email, a phone, a total.
 *
 * It is a `div` grouping a `dt`/`dd` pair, which is what a `dl` allows when the
 * label and the value need a box of their own.
 */
export function RecordMetaItem({
  icon,
  label,
  children,
}: {
  icon: ReactNode;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="crm-record-meta-item flex min-w-0 items-center gap-2.5 rounded-xl px-3 py-2.5">
      <span
        aria-hidden="true"
        className="grid size-8 shrink-0 place-items-center rounded-lg bg-[#f3ece2] text-[#8d622c]"
      >
        {icon}
      </span>
      <div className="min-w-0">
        <dt className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[#7d6c58]">
          {label}
        </dt>
        <dd className="mt-0.5 truncate text-sm font-medium text-[#2f2822]">{children}</dd>
      </div>
    </div>
  );
}

/** The strip of labelled facts at the foot of a header. */
export function RecordMeta({ children }: { children: ReactNode }) {
  return <dl className="grid gap-2 px-5 pb-5 sm:grid-cols-2 lg:grid-cols-3">{children}</dl>;
}

/**
 * A record's identity card: who or what it is, what can be done to it, the facts worth
 * seeing before the tabs, and the tabs themselves.
 *
 * All three record pages are built from it, so a customer, a contact and a quote share
 * one header — same eyebrow, same avatar, same actions — and the tabs stay in the card
 * they belong to instead of floating below it.
 */
export function RecordHeader({
  eyebrow,
  title,
  avatar,
  badges,
  actions,
  meta,
  footer,
}: {
  eyebrow: ReactNode;
  title: ReactNode;
  avatar?: ReactNode;
  badges?: ReactNode;
  actions?: ReactNode;
  meta?: ReactNode;
  /** Rendered after the facts, inside the card — the tab strip. */
  footer?: ReactNode;
}) {
  return (
    <section className="crm-record-hero crm-record-card overflow-hidden rounded-2xl border">
      <div aria-hidden="true" className="crm-record-hero-rule h-1 w-full" />
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4 px-5 pt-5 pb-4 sm:px-6 sm:pt-6">
        <div className="flex min-w-0 items-center gap-4">
          {avatar}
          <div className="min-w-0">
            <p className="crm-record-eyebrow">{eyebrow}</p>
            <h1 className="mt-1 max-w-[42ch] text-[1.75rem] leading-[1.15] font-semibold tracking-tight break-words text-[#2f2822]">
              {title}
            </h1>
          </div>
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      {badges ? (
        <div className="flex flex-wrap items-center gap-2 px-5 pb-4 sm:px-6">{badges}</div>
      ) : null}
      {meta}
      {footer}
    </section>
  );
}
