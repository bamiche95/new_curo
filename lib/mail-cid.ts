/**
 * How a `cid:` reference in a body is matched to the part it names.
 *
 * A message that carries a pasted screenshot writes `<img src="cid:ii_abc123">` and ships the
 * bytes as a separate part with `Content-ID: <ii_abc123>`. A mail client resolves that against
 * the message; a browser has no idea what it means. Three places have to do the same matching —
 * the reading pane (to serve the bytes), the compose window (to show a reply's pictures while
 * they are being typed) and the send action (to carry them into the new message) — so the rules
 * live here once, and cannot drift apart.
 *
 * Both spellings of a Content-ID turn up in the wild: with the angle brackets the header uses and
 * without. Three more variations are tolerated because the reference is written by somebody else's
 * mail client, not by us: the scheme in capitals (`CID:`, which Outlook Web writes), the value
 * percent-encoded (`image001.png%4001DD70ED…`, as a saved copy of a message often has it), and a
 * value whose case disagrees with its own header. All three name the same part; a reference that
 * matches none of them is left exactly as it was, because an image that stays broken is a better
 * failure than one that silently shows another part.
 *
 * Pure, and free of `@/` imports: a plain-Node script can prove it without a database or a screen.
 */

/** The two spellings a Content-ID is written in: `<id@host>` in a header, `id@host` in a `src`. */
export function cidForms(contentId: string): string[] {
  const bare = contentId.trim().replace(/^</, '').replace(/>$/, '');
  if (!bare) return [];
  return [`<${bare}>`, bare];
}

/** A `cid:` value with its percent-escapes resolved, or the value as it was when they are not valid. */
export function decodeCidReference(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Content-ID → whatever a reference to that part should become, which is almost always a URL.
 *
 * Both the exact and the lower-cased spelling are tabled, and the first entry to claim one wins —
 * so a caller can put its best match first and get one answer per part rather than the last row.
 */
export function cidResolver(
  entries: { contentId: string; value: string }[]
): (spelling: string) => string | null {
  const exact = new Map<string, string>();
  /** The same table lower-cased, for a reference that does not match its header's case. */
  const folded = new Map<string, string>();

  for (const entry of entries) {
    for (const form of cidForms(entry.contentId)) {
      if (!exact.has(form)) exact.set(form, entry.value);
      const key = form.toLowerCase();
      if (!folded.has(key)) folded.set(key, entry.value);
    }
  }

  return (spelling) => {
    for (const candidate of new Set([spelling, decodeCidReference(spelling)])) {
      const value = exact.get(candidate) ?? folded.get(candidate.toLowerCase());
      if (value) return value;
    }
    return null;
  };
}

/**
 * Every `cid:` reference in a body passed through `resolve`, leaving alone the ones it declines.
 *
 * The reference ends at a quote, whitespace, `)` or `>` — so `src="cid:x"`, `src=cid:x` and
 * `style="background:url(cid:x)"` are all covered by the same pattern.
 */
export function rewriteCidReferences(
  html: string,
  resolve: (spelling: string) => string | null
): string {
  if (!html) return html;

  return html.replace(/cid:([^"'\s)>]+)/gi, (match, spelling: string) => resolve(spelling) ?? match);
}
