/**
 * The envelope a campaign's HTML is sent inside.
 *
 * The editor writes the middle of the email; this module wraps it in the things every
 * marketing message needs and no author should have to remember:
 *
 * - a **letterhead** — the company's logo, its two greens as a rule across the top of the
 *   card, and under the body the details a business letter ends with: the registered name,
 *   the address it trades from, the telephone number, the website, and the company and VAT
 *   numbers. Nothing here is per-author, and an author who had to paste it into every mail
 *   would get it wrong once and then keep it wrong;
 * - a **preheader** — the snippet a mail client shows next to the subject, hidden in
 *   the body itself;
 * - an **unsubscribe link** — which is not optional: it is what keeps a list compliant.
 *   A campaign carries Brevo's own `{{ unsubscribe }}` merge tag, so the URL is one
 *   Brevo generates per recipient and tracks as an unsubscribe. That matters here for a
 *   reason beyond compliance: this CRM is not reachable from the internet, so a link to
 *   its own `/unsubscribe` page would be a dead link in every campaign, and the
 *   unsubscribe would be lost. A **test send** goes the other way — it is a transactional
 *   message in which a merge tag cannot resolve — so it uses this app's `/unsubscribe`
 *   page with a plain address in the query, or no link at all when the caller reports
 *   that page is not reachable from outside (`testUnsubscribeUrl: null`).
 *
 * The logo is **embedded**, not linked (`lib/email/brand-logo.ts`, a base64 data URI
 * generated from `public/logo.png` by `npm run email:embed-logo`). A URL would be
 * a broken image in every inbox: `crm.recman.com` does not resolve outside the office
 * network — the same fact that makes the unsubscribe link Brevo's — and a campaign has to
 * look right on the recipient's machine, not on ours. The mailbox signature already
 * carries its logo the same way, so this is the established trick rather than a new one.
 * `lib/email/brand.ts` holds the facts the letterhead prints; this module only lays them
 * out.
 *
 * Deliberately free of `server-only` and database imports: it is a pure string
 * transform, used by the composer's preview and by the send pipeline alike, so what
 * the editor previews is what is sent.
 */
import {
  BRAND_ADDRESS,
  BRAND_COMPANY_NUMBER,
  BRAND_GREEN,
  BRAND_GREEN_DARK,
  BRAND_LEGAL_NAME,
  BRAND_LIME,
  BRAND_LOGO_DATA_URI,
  BRAND_LOGO_HEIGHT,
  BRAND_LOGO_WIDTH,
  BRAND_NAME,
  BRAND_PHONE,
  BRAND_PHONE_LINK,
  BRAND_VAT_NUMBER,
  BRAND_WEBSITE,
  BRAND_WEBSITE_LABEL,
} from '@/lib/email/brand';

const FOOTER_NOTE =
  'You are receiving this because you are a customer of ours. Unsubscribing stops all marketing email; quotes and order updates are unaffected.';

/**
 * Brevo's unsubscribe merge tag.
 *
 * Substituting it is what makes the footer link work from any network: Brevo resolves it
 * per recipient at send time, hosts the page itself, records the unsubscribe against the
 * contact, and reports it back — which is the only place an unsubscribe can be recorded
 * when the CRM's own webhook endpoint cannot be reached.
 */
const BREVO_UNSUBSCRIBE_TAG = '{{ unsubscribe }}';

/**
 * The logo, as the letterhead draws it — and it *links* to the company site, because a
 * recipient who wants the company rather than this mail should not have to hunt for the
 * address in the footer.
 *
 * `width`/`height` are the size the mark prints, not the size of the picture behind it — the
 * bitmap in `brand-logo.ts` is twice that, so a retina screen has pixels to spend and the edges
 * stay clean. `display:block` kills the gap a mail client otherwise leaves under an inline
 * image, which shows up as a sliver of background between the bar and the letterhead.
 */
const BRAND_LOGO_HTML = `<a href="${BRAND_WEBSITE}" style="display:inline-block;text-decoration:none;"><img src="${BRAND_LOGO_DATA_URI}" alt="${BRAND_NAME}" width="${BRAND_LOGO_WIDTH}" height="${BRAND_LOGO_HEIGHT}" style="display:block;width:${BRAND_LOGO_WIDTH}px;height:${BRAND_LOGO_HEIGHT}px;border:0;outline:none;text-decoration:none;-ms-interpolation-mode:bicubic;"></a>`;

/**
 * The rule across the top of the card: the logo's two greens, half each.
 *
 * Two cells rather than a CSS gradient, because Outlook draws no gradient and would drop
 * the rule altogether; a `border-radius` on the outer two corners keeps it inside the
 * card's rounded top, where the clients that support the radius will show it.
 */
const BRAND_BAR = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
              <tr>
                <td width="50%" style="height:5px;line-height:5px;font-size:0;background:${BRAND_GREEN};border-radius:8px 0 0 0;">&nbsp;</td>
                <td width="50%" style="height:5px;line-height:5px;font-size:0;background:${BRAND_LIME};border-radius:0 8px 0 0;">&nbsp;</td>
              </tr>
            </table>`;

/**
 * What a business letter ends with: who the company is, where it is, how to reach it, and
 * the registration numbers a United Kingdom limited company prints in its small print.
 *
 * The address block is the mailbox signature's, so a campaign and a person's own mail give
 * the same details; the telephone number is dialable (`tel:`) as well as readable.
 */
const BRAND_FOOTER_DETAILS = `<p style="margin:0 0 2px 0;font-size:13px;font-weight:bold;color:${BRAND_GREEN_DARK};">${BRAND_LEGAL_NAME}</p>
            <p style="margin:0;">${BRAND_ADDRESS}</p>
            <p style="margin:0;"><a href="${BRAND_PHONE_LINK}" style="color:${BRAND_GREEN_DARK};text-decoration:none;">${BRAND_PHONE}</a> &nbsp;&middot;&nbsp; <a href="${BRAND_WEBSITE}" style="color:${BRAND_GREEN_DARK};text-decoration:none;">${BRAND_WEBSITE_LABEL}</a></p>`;

/** The small print: the registered company and the numbers filed against it. */
const BRAND_SMALL_PRINT = `${BRAND_LEGAL_NAME} &middot; Company no. ${BRAND_COMPANY_NUMBER} &middot; VAT no. ${BRAND_VAT_NUMBER}`;

/** Escapes the few characters that would let body text break out of an attribute. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * The `/unsubscribe` URL for one recipient.
 *
 * `email` is written into the URL percent-encoded; when the value still contains a
 * merge tag (`{{ contact.EMAIL }}`) it is left readable so Brevo can substitute it —
 * encoding the braces would stop the substitution from ever matching.
 */
export function unsubscribeUrl(baseUrl: string, email?: string | null): string {
  const base = baseUrl.replace(/\/+$/, '');
  if (!email) return `${base}/unsubscribe`;
  const encoded = email.includes('{{') ? email : encodeURIComponent(email);
  return `${base}/unsubscribe?e=${encoded}`;
}

export type RenderCampaignInput = {
  /** The body the author wrote, inserted verbatim — it is HTML by definition. */
  bodyHtml: string;
  subject: string;
  preheader?: string | null;
  /** Absolute origin of this application, for the unsubscribe link. */
  baseUrl: string;
  /** Set for a test send: the merge tag cannot resolve, so a plain address is used. */
  testEmail?: string | null;
  /**
   * Where a test send's footer link points, or `null` for no link at all.
   *
   * Only the caller can answer this: the question is whether the origin is reachable
   * from outside the network, and answering it needs a DNS lookup — which
   * `publicOriginProblem` does and this module, a pure string transform, must not.
   * Omitted keeps the default (this app's own `/unsubscribe` page), which is right on
   * the office network and a dead link anywhere else; the test send passes `null`
   * there rather than shipping a link nobody can open.
   */
  testUnsubscribeUrl?: string | null;
};

/**
 * The complete HTML document handed to Brevo.
 *
 * Tables and inline styles, not flexbox and a stylesheet: mail clients (Outlook 2016
 * above all) ignore almost everything modern, and a campaign that renders as a column
 * of unreadable text is worse than a plain one.
 */
export function renderCampaignHtml(input: RenderCampaignInput): string {
  const preheader = (input.preheader ?? '').trim();
  // One choice, made once: a real campaign is sent by Brevo and gets Brevo's own link; a
  // test is a transactional message with no campaign behind it, so it gets this app's page
  // — when the caller says that page is reachable, and no link when it says it is not.
  const unsubscribe = input.testEmail
    ? input.testUnsubscribeUrl === undefined
      ? unsubscribeUrl(input.baseUrl, input.testEmail)
      : input.testUnsubscribeUrl
    : BREVO_UNSUBSCRIBE_TAG;

  // A test with nowhere to point says so instead of linking: "no link" is a true
  // statement about a test message, a dead link is not.
  const footerLink = unsubscribe
    ? `<a href="${escapeHtml(unsubscribe)}" style="color:${BRAND_GREEN_DARK};text-decoration:underline;">Unsubscribe</a>`
    : 'Unsubscribe links appear in real campaigns; this is a test message.';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(input.subject)}</title>
</head>
<body style="margin:0;padding:0;background:#f4f4f5;">
${
  preheader
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader)}</div>`
    : ''
}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:24px 0;">
  <tr>
    <td align="center">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:100%;background:#ffffff;border-radius:8px;">
        <tr>
          <td style="padding:0;font-size:0;line-height:0;">
            ${BRAND_BAR}
          </td>
        </tr>
        <tr>
          <td style="padding:26px 32px 20px 32px;">
            ${BRAND_LOGO_HTML}
          </td>
        </tr>
        <tr>
          <td style="padding:0 32px 32px 32px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:24px;color:#18181b;">
${input.bodyHtml}
          </td>
        </tr>
        <tr>
          <td style="padding:20px 32px 24px 32px;border-top:1px solid #e4e4e7;background:#f4f4f5;border-radius:0 0 8px 8px;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:18px;color:#52525b;">
            ${BRAND_FOOTER_DETAILS}
            <p style="margin:14px 0 0 0;color:#6a6a72;">${FOOTER_NOTE}</p>
            <p style="margin:8px 0 0 0;">
              ${footerLink}
            </p>
            <p style="margin:12px 0 0 0;font-size:10px;line-height:15px;color:#6a6a72;">${BRAND_SMALL_PRINT}</p>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;
}

/**
 * A crude text alternative, for clients that refuse HTML (and for the provider's own checks).
 *
 * The blank lines are collapsed rather than preserved: the template is indented for a human
 * reading the source, and a `</tr>` on its own line would otherwise leave the text part full of
 * gaps. An indented blank line is a blank line, so spaces around a newline go first.
 */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&middot;/g, '·')
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–')
    .replace(/&rsquo;/g, '\u2019')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
