/**
 * The envelope a campaign's HTML is sent inside.
 *
 * The editor writes the middle of the email; this module wraps it in the two things
 * every marketing message needs and no author should have to remember:
 *
 * - a **preheader** — the snippet a mail client shows next to the subject, hidden in
 *   the body itself;
 * - an **unsubscribe link** — which is not optional: it is what keeps a list compliant,
 *   and it is the address the `/unsubscribe` page serves. The link carries
 *   `{{ contact.EMAIL }}`, Brevo's merge tag, so each recipient gets their own address
 *   in the URL and the page can unsubscribe them in one click. A forwarded copy still
 *   works, because the page asks for the address when the tag did not resolve.
 *
 * Deliberately free of `server-only` and database imports: it is a pure string
 * transform, used by the composer's preview and by the send pipeline alike, so what
 * the editor previews is what is sent.
 */

const FOOTER_NOTE =
  'You are receiving this because you are a customer of ours. Unsubscribing stops all marketing email; quotes and order updates are unaffected.';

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
  const unsubscribe = unsubscribeUrl(input.baseUrl, input.testEmail ?? '{{ contact.EMAIL }}');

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
              <a href="${unsubscribe}" style="color:#71717a;text-decoration:underline;">Unsubscribe</a>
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
