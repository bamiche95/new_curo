/**
 * "Where you came from": the list URL a record page carries so its way back
 * survives.
 *
 * A list's whole state — the search, the saved view in the sidebar, the sort, the
 * chosen columns, the page — lives in its URL (see `lib/table-query.ts`). Opening a
 * record therefore has to carry that URL along in `from=`: the record page can then
 * rebuild the exact table the reader left, and because the value sits inside the
 * record's own URL, a refresh, a second tab or a pasted link keeps the way back too.
 * A `router.back()` button would not survive any of those.
 *
 * `from` always holds a *list* URL, never a record URL, so the parameter never
 * nests. It is validated on the way in — an unchecked "go back" target is the
 * classic open redirect — and it never reaches SQL: the table parsers read only
 * `f.*`, `n.*`, `sort`, `dir`, `cols`, `page`, `size` and `view`.
 *
 * Deliberately free of imports so client components can use it.
 */

export const FROM_PARAM = 'from';

/** The lists a record can be opened from, and how their way back reads. */
const LISTS = [
  { path: '/customers', label: 'Back to customers' },
  { path: '/customers/duplicates', label: 'Back to duplicates' },
  { path: '/contacts', label: 'Back to contacts' },
  { path: '/quotes', label: 'Back to quotes' },
  { path: '/documents', label: 'Back to documents' },
] as const;

/**
 * The list a `from` value names, or `null` when it names none.
 *
 * Only a path on this origin can be a way back, so a protocol-relative `//evil.com`,
 * an absolute `https://…`, a backslash (which some browsers read as a slash) or a
 * screen outside these lists is refused. The query string is compared away, because
 * that is exactly the state the list is remembered for.
 */
function listOf(from: string): string | null {
  if (!from.startsWith('/') || from.startsWith('//') || from.includes('\\')) return null;
  const path = from.split(/[?#]/)[0];
  return LISTS.find((list) => list.path === path)?.path ?? null;
}

/**
 * Reads a record page's `?from=` and returns the list URL it names, or `''`.
 *
 * Anything that is not one of this app's lists is dropped rather than followed.
 */
export function fromParam(value: string | string[] | undefined): string {
  const raw = (Array.isArray(value) ? value[0] : value)?.trim();
  if (!raw || listOf(raw) === null) return '';
  return raw;
}

/** How a record's back link reads, e.g. "Back to contacts"; `null` when there is no list. */
export function returnLabel(from: string): string | null {
  const path = from ? listOf(from) : null;
  return LISTS.find((list) => list.path === path)?.label ?? null;
}

/**
 * Appends the list a page was opened from, so the next page can hand it back.
 *
 * A no-op when there is no list to remember, which keeps every call site honest
 * about the plain, stateless case.
 */
export function withFrom(href: string, from: string): string {
  if (!from) return href;
  return `${href}${href.includes('?') ? '&' : '?'}${FROM_PARAM}=${encodeURIComponent(from)}`;
}
