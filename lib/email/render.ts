/**
 * The envelope a campaign's HTML is sent inside.
 *
 * The editor writes the middle of the email; this module wraps it in the two things
 * every marketing message needs and no author should have to remember:
 *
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
 * Deliberately free of `server-only` and database imports: it is a pure string
 * transform, used by the composer's preview and by the send pipeline alike, so what
 * the editor previews is what is sent.
 */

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
    ? `<a href="${escapeHtml(unsubscribe)}" style="color:#71717a;text-decoration:underline;">Unsubscribe</a>`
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
          <td style="padding:32px 32px 8px 32px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:24px;color:#18181b;">
${input.bodyHtml}
          </td>
        </tr>
        <tr>
          <td style="padding:16px 32px 32px 32px;border-top:1px solid #e4e4e7;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:18px;color:#71717a;">
            <p style="margin:0;">${FOOTER_NOTE}</p>
            <p style="margin:8px 0 0 0;">
              ${footerLink}
            </p>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;
}

/** A crude text alternative, for clients that refuse HTML (and for the provider's own checks). */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
