/**
 * Cleaning an authored email body before it is put back on screen.
 *
 * Until the composer gained a rich-text editor, the body only ever reached the DOM
 * inside the preview frame, which is `sandbox=""` — a script there can do nothing. The
 * editor has to load the same markup into a live `contenteditable` element in the app's
 * own origin, which makes a stored draft a new trust boundary: `innerHTML` does not run
 * a `<script>`, but it does run `<img src=x onerror=…>`.
 *
 * Two functions, because the two jobs are different:
 *
 * - `sanitizeEmailHtml` guards a body that already exists. It removes *active* content
 *   only — scripts, event handlers, frames, `javascript:` URLs — and leaves the markup
 *   vocabulary alone, because an author may have pasted a whole `<table>` email and
 *   opening the editor must not quietly delete their work before they even press Save.
 * - `cleanPastedHtml` handles a fresh paste, where the problem is the opposite: Word,
 *   Outlook and Google Docs all paste a wall of `style=""`, `class=""` and `<font>`
 *   tags that mail clients either ignore or render as garbage. This one rebuilds the
 *   fragment against an allowlist and keeps only structure.
 *
 * Browser-only by nature — both use `DOMParser`, which is why this lives here and not
 * in `render.ts` (deliberately environment-free) or beside any `server-only` module.
 * Neither function is a substitute for the send-time pipeline: `render.ts` still wraps
 * the body in the envelope, and the provider still receives exactly what was written.
 */

/** Everything that must disappear, along with anything it contains. */
const DROPPED_TAGS = new Set([
  'script',
  'style',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'link',
  'meta',
  'base',
  'title',
  'head',
  'noscript',
  'template',
  'svg',
  'math',
  'canvas',
  'audio',
  'video',
  'form',
  'input',
  'textarea',
  'select',
  'option',
  'button',
]);

/** Attributes that carry a URL, and so are worth checking the scheme of. */
const URL_ATTRIBUTES = new Set(['href', 'src', 'xlink:href', 'action', 'formaction']);

/** Attributes that hand the browser a page to load or a handler to call. */
const DROPPED_ATTRIBUTES = new Set(['srcdoc', 'ping', 'nonce']);

/** A scheme that can execute, disguised by whitespace or a character reference. */
const ACTIVE_URL = /^(?:javascript|vbscript|data:text\/html)/i;

/** Styles that can execute in old engines, or reach out to another host. */
const ACTIVE_STYLE = /expression\s*\(|url\s*\(\s*['"]?\s*javascript:/i;

/** Schemes a pasted link or image may keep. `{{ … }}` is Brevo's own merge tag. */
const PASTE_URL = /^(?:https?:|mailto:|tel:|\{\{)/i;


/**
 * What a pasted fragment may keep.
 *
 * Tables are here on purpose: an email written elsewhere is usually a table, and losing
 * it on paste is the one thing a rich-text editor would otherwise take away from this
 * screen. Only the tags are kept — never a `style` or a `class` — so what arrives is
 * structure Outlook can render.
 */
const PASTE_ALLOWED_TAGS = new Set([
  'p',
  'br',
  'div',
  'span',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'h1',
  'h2',
  'h3',
  'h4',
  'ul',
  'ol',
  'li',
  'blockquote',
  'a',
  'img',
  'hr',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'td',
  'th',
  'caption',
]);

/** The only attributes a pasted element may keep, per tag. */
const PASTE_ALLOWED_ATTRIBUTES: Record<string, string[]> = {
  a: ['href'],
  img: ['src', 'alt', 'width', 'height'],
  td: ['colspan', 'rowspan'],
  th: ['colspan', 'rowspan'],
};

/** Parses untrusted markup into an inert document: nothing loads, nothing runs. */
function parse(html: string): Document {
  return new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
}

/**
 * The author's own body, with anything that can act on the page removed.
 *
 * Structure, inline styles, tables and images are all kept: this function is a guard
 * against active content, not a policy about what an email may contain.
 *
 * The result is the body's content only. A whole document pasted into the HTML view
 * loses its `<head>` here, which is the same thing `renderCampaignHtml` does at send
 * time — that content was never going to reach the recipient — and a `<head>` could not
 * survive being set as the `innerHTML` of a `contenteditable` div anyway.
 */
export function sanitizeEmailHtml(html: string): string {
  if (!html || !html.trim()) return '';

  const doc = parse(html);

  for (const element of Array.from(doc.body.querySelectorAll('*'))) {
    const tag = element.tagName.toLowerCase();
    if (DROPPED_TAGS.has(tag)) {
      element.remove();
      continue;
    }

    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      const value = attribute.value.trim();

      if (name.startsWith('on') || DROPPED_ATTRIBUTES.has(name)) {
        element.removeAttribute(attribute.name);
        continue;
      }
      if (URL_ATTRIBUTES.has(name) && ACTIVE_URL.test(value)) {
        element.removeAttribute(attribute.name);
        continue;
      }
      if (name === 'style' && ACTIVE_STYLE.test(value)) {
        element.removeAttribute(attribute.name);
      }
    }
  }

  return doc.body.innerHTML;
}

/** Rebuilds a fragment from the allowlist above, dropping every tag and attribute not on it. */
function rebuild(source: Node, target: Node, doc: Document): void {
  for (const child of Array.from(source.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      target.appendChild(doc.createTextNode(child.nodeValue ?? ''));
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;

    const element = child as Element;
    const tag = element.tagName.toLowerCase();

    // Unknown but harmless (Word's `<o:p>`, a stray `<font>`): keep the words, lose the
    // tag. Only the tags in `DROPPED_TAGS` vanish with their contents.
    if (!PASTE_ALLOWED_TAGS.has(tag)) {
      if (DROPPED_TAGS.has(tag)) continue;
      rebuild(element, target, doc);
      continue;
    }

    const copy = doc.createElement(tag);
    for (const name of PASTE_ALLOWED_ATTRIBUTES[tag] ?? []) {
      const value = (element.getAttribute(name) ?? '').trim();
      if (!value) continue;
      if ((name === 'href' || name === 'src') && !PASTE_URL.test(value)) continue;
      copy.setAttribute(name, value);
    }

    target.appendChild(copy);
    rebuild(element, copy, doc);
  }
}

/** A pasted fragment, reduced to structure an email client will render. */
export function cleanPastedHtml(html: string): string {
  if (!html || !html.trim()) return '';

  const doc = parse(html);
  const container = doc.createElement('body');
  rebuild(doc.body, container, doc);

  return container.innerHTML;
}

