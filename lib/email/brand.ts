/**
 * Who a campaign is from: the company's name, its real contact details and its two greens.
 *
 * One module rather than literals scattered through `render.ts`, because the letterhead and the
 * footer have to agree with each other and with the logo — and because the values are facts about
 * the company (the address it trades from, the company number on its letterhead, the green it is
 * printed in), not decoration invented in a template.
 *
 * The source of each fact:
 *
 * - the postal address, telephone number and web address are the ones the mailbox signature prints
 *   (`exchange_mailboxes.signature_html`), so a recipient who replies to a campaign and then to a
 *   person's own message is writing to the same place;
 * - the company and VAT numbers are the small print on that same signature, which is where a UK
 *   limited company puts them;
 * - `BRAND_GREEN` and `BRAND_LIME` are sampled from the logo (the emerald of "RECYCLING", the lime
 *   of "MANAGEMENT"), not eyeballed, so a rule in the email is the same green as the mark above it.
 *   They were read off `public/quote/logo.png`, the stacked 133 × 100 extraction the print view
 *   still uses; the 1024 × 305 `public/logo.png` the letterhead now embeds carries those two greens
 *   within a few levels of these (#15a154 and #b4ca6d against #18a058 and #b8c870, a difference no
 *   screen shows), which is why the constants did not move when the letterhead changed artwork;
 * - `BRAND_GREEN_DARK` is the same hue darkened until small text on white passes WCAG AA — the
 *   logo's green is right for a 5-pixel bar and too light for a 12-pixel link.
 *
 * Deliberately free of `server-only`: the composer previews the letterhead in the browser with the
 * same constants the send pipeline uses. The logo's bytes are in `brand-logo.ts` next to this file —
 * a generated module, so the picture and the facts that describe it stay in one place.
 */
import { BRAND_LOGO_DATA_URI, BRAND_LOGO_HEIGHT, BRAND_LOGO_WIDTH } from './brand-logo';

/** The trading name, spelled as the logo spells it. Printed as the image's `alt` text. */
export const BRAND_NAME = 'Recycling Management';

/** The registered company, as the signature's address block prints it. */
export const BRAND_LEGAL_NAME = 'Recycling Management Ltd';

/** Where the logo points, and the footer link's label. */
export const BRAND_WEBSITE = 'https://recyclingmanagement.com';
export const BRAND_WEBSITE_LABEL = 'recyclingmanagement.com';

/** The office line, dialable as well as readable. */
export const BRAND_PHONE = '0121 328 5000';
export const BRAND_PHONE_LINK = 'tel:+441213285000';

/** The address the company trades from. */
export const BRAND_ADDRESS = '106-116 Aston Church Road, Birmingham B7 5RX';

/** The small print a limited company's mail carries in the United Kingdom. */
export const BRAND_COMPANY_NUMBER = '5572758';
export const BRAND_VAT_NUMBER = '871 4206 35';

/** The emerald of "RECYCLING" in the logo — bars, rules and the logo's own background. */
export const BRAND_GREEN = '#18a058';

/** The lime of "MANAGEMENT" in the logo — the second half of the letterhead's bar. */
export const BRAND_LIME = '#b8c870';

/** `BRAND_GREEN` darkened to 6.2 : 1 on white, for text and links. */
export const BRAND_GREEN_DARK = '#0f6f41';

export { BRAND_LOGO_DATA_URI, BRAND_LOGO_HEIGHT, BRAND_LOGO_WIDTH };
