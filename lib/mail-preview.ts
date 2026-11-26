/**
 * One message's snippet, split into the blocks a reader expects to see.
 *
 * WHY THIS EXISTS
 *
 * `mail_messages.snippet` is one string. Until the sync kept line breaks, its `tidy()` collapsed
 * every whitespace run to a single space — which is what made the column safe to print in one line,
 * and why no row already in the table can tell the body from the signature from the quoted reply
 * underneath. Printed as it stands, a whole exchange reads as one run-on sentence: `Hello All
 * Intermittent issues with the landlines … Kind regards, Karl Young From: Karl Young Sent: …`.
 *
 * Nothing about that is a CSS problem: for those rows the breaks are simply gone, and only eleven of
 * the linked messages ever stored a body (`body_html`/`body_text`) that could be rendered instead.
 * So the boundaries are recovered here, from the words themselves — and a row mirrored from now on
 * arrives with its breaks, which is a second and much cheaper kind of evidence.
 *
 * WHAT IT RECOGNISES
 *
 * Three markers, and the earliest one wins:
 *
 *   * quoted history — `----- Original Message -----`, the Outlook header pair `From: … Sent: …`,
 *     and Gmail's `On <date> … wrote:`;
 *   * our own sent signature's opening line, `Read our reviews here` — the one line of it that is a
 *     sentence rather than a name — which only applies to mail this installation sent;
 *   * a signature — a company footer, a sign-off, or the sender's own name or address.
 *
 * The last two are the uncertain ones. `thanks` appears in the middle of ordinary sentences, and a
 * sender's first name appears in `Hi Peter,`. So a sign-off only counts when almost nothing follows
 * it (a signature is short), and a name or address only counts when the text after it holds
 * something a body would not: an `@`, a run of three digits, or `Ltd`/`Limited`. A split that would
 * leave a body shorter than `MIN_BODY_CHARS` is thrown away unless the marker cannot be anything
 * else — which is what keeps `Hi Thanks for your inquiry` whole, where the sign-off word is the
 * third word of the message.
 *
 * WHAT IT DOES NOT DO
 *
 * It reads no body, opens no connection and imports nothing, so the check script can load this file
 * in plain Node once the type stripper has run. `components/mail/mail-exchange-list` is its only
 * caller.
 *
 * WHERE IT IS WRONG, AND WHY THAT IS ACCEPTABLE
 *
 * A message with neither a signature nor history is one block, which is what it was before: there
 * is nothing to separate. A row mirrored before the sync kept its breaks is still split — the words
 * are the evidence — but its body prints as one paragraph where the original had several lines. A
 * sign-off followed by more than `SIGNOFF_MAX_CHARS` of text that is not history is treated as
 * prose, so a signature whose only marker is a long address block stays in the body; the sender's
 * name, a phone number or a company footer still anchor it. And `OWN_SIGNATURE_LEAD` is the one
 * phrase here that lives outside the repository, in the signature template on /settings/mailboxes.
 */

/**
 * The three blocks a preview falls into.
 *
 * `body` is empty only when the message begins with history or a signature. `signature` is the
 * empty string when nothing was recognised — the preview then shows the body alone, which is what
 * it showed before this module existed. `hasQuoted` is a flag rather than the text: the quoted
 * reply underneath is the one part of a preview nobody reads, so it is labelled, not printed.
 */
export type MailPreview = {
  body: string;
  signature: string;
  hasQuoted: boolean;
};

/**
 * The shortest body a split may leave behind.
 *
 * Below this the "signature" is more likely the rest of a sentence than a signature — a name in a
 * greeting, a `thanks` in the opening line — and the row reads better as one block.
 */
const MIN_BODY_CHARS = 15;

/**
 * How far past a sender's name to look for evidence of a signature.
 *
 * A window rather than the whole tail: our own signature runs to more than 260 characters (address,
 * four phone numbers and the review line), and capping the tail itself threw our own mail away.
 */
const EVIDENCE_WINDOW = 200;

/** A sign-off with more than this after it belongs to the middle of a body, not the end. */
const SIGNOFF_MAX_CHARS = 60;

/** Words too: sixty characters can still be a whole sentence. */
const SIGNOFF_MAX_WORDS = 8;

/** `From:` within the first few characters is a forwarded message, not a reply quoting one. */
const QUOTED_MIN_INDEX = 8;

/** The reply separators. Each is a line a mail client wrote, never a sentence a person did. */
const QUOTED_MARKERS: readonly RegExp[] = [
  /-{2,}\s*original message\s*-{2,}/i,
  /\bfrom:\s[\s\S]{0,200}?\bsent:\s/i,
  /\bon\s[\s\S]{5,120}?wrote:\s/i,
];

/**
 * That separator on its own at the end of a body.
 *
 * `----- Original Message -----` followed by the `From:`/`Sent:` pair is the commonest Outlook
 * reply there is, and the first marker above cannot match it — it starts the snippet, inside
 * `QUOTED_MIN_INDEX` — so the second one does, and the body would be the separator itself. A row
 * whose body is punctuation is worse than a row with no body: this leaves the caption alone.
 */
const TRAILING_SEPARATOR = /(?:^|\s)-{2,}\s*original message\s*-{2,}\s*$/i;

/**
 * Markers that cannot be part of a sentence, so their split stands however short the body is.
 *
 * Both are the tail of the signature template this installation sends — an administrator's text on
 * /settings/mailboxes, rendered by `lib/mail-signature.ts` — so a body carrying either one has
 * ended, whatever came before it.
 */
const CERTAIN_MARKERS: readonly RegExp[] = [
  /\bcompany reg(?:istration)?\s*(?:no|number)\b/i,
  /\bthis message is intended\b/i,
];

/**
 * Our own signature's opening line.
 *
 * Ours is the only signature that opens with a sentence rather than a name, so it is the only one
 * recognisable by its words — and only on mail we sent. A customer quoting the same sentence in a
 * complaint must not have their message cut in half.
 *
 * The wording is not in this repository: it is the top of the signature template an administrator
 * edits on /settings/mailboxes, rendered by `lib/mail-signature.ts`. So this is the one constant
 * here that a change of signature would date, and the only one whose absence costs nothing — the
 * sender's name and number still anchor the block below it.
 */
const OWN_SIGNATURE_LEAD = /read our reviews here/i;

/**
 * Sign-offs, the specific phrases before the general one so `kind regards` is not seen as `regards`.
 *
 * All of these are weak anchors: each appears in ordinary prose often enough that the tail-length
 * guard below is what makes them safe.
 */
const SIGNOFFS: readonly RegExp[] = [
  /\bkind regards\b/i,
  /\bbest regards\b/i,
  /\bwarm regards\b/i,
  /\bmany thanks\b/i,
  /\bthank you\b/i,
  /\bthanks\b/i,
  /\bregards\b/i,
  /\bcheers\b/i,
  /\bbest wishes\b/i,
  /\ball the best\b/i,
  /\byours (?:sincerely|faithfully|truly)\b/i,
];

/**
 * What makes a name in the text a signature rather than a greeting.
 *
 * An address, a phone number's digits, or a company suffix. `Hi Peter,` fails all three and stays
 * in the body; `Peter Iteka` followed by a mobile number passes.
 */
const SIGNATURE_EVIDENCE = /@|\d{3}|\bLtd\b|\bLimited\b/i;

type Anchor = {
  /** Where the marker starts, in the normalised text. */
  index: number;
  /** True when the marker is unambiguous, so a short body is not a reason to drop the split. */
  certain: boolean;
};

/**
 * Splits a snippet into a body, a signature and a note that history was quoted.
 *
 * `null` when there is no snippet to split — the same answer the row already handles, by falling
 * back to the subject and the sender.
 *
 * `fromName`/`fromEmail` are the row's own fields rather than a guess from the text: the mirror
 * knows who sent the message, and a sender's name at the end of their own message is the most
 * common signature there is.
 */
export function buildMailPreview(input: {
  snippet: string | null | undefined;
  fromName?: string | null;
  fromEmail?: string | null;
  outgoing?: boolean;
}): MailPreview | null {
  const raw = input.snippet;
  if (!raw || !raw.trim()) return null;

  const text = normalize(raw);

  const quoted = firstMatch(text, QUOTED_MARKERS, true, QUOTED_MIN_INDEX);
  const footer = firstMatch(text, CERTAIN_MARKERS, true, 1);
  const own = input.outgoing ? firstMatch(text, [OWN_SIGNATURE_LEAD], true, 1) : null;

  // Where the text certainly ends — the history, a footer, our own closing line. A weak anchor's
  // tail is measured only to the next of these: a signature is short, but the reply quoted under
  // it is not, and measuring to the end of the snippet threw away every signature on a reply.
  const stops = [quoted, footer, own];

  const signature = earliest(
    earliest(footer, own),
    earliest(signoff(text, stops), sender(text, stops, input.fromName, input.fromEmail))
  );

  const bySignature = signature !== null && (quoted === null || signature.index <= quoted.index);
  const first = bySignature ? signature : quoted;
  if (!first) return { body: text, signature: '', hasQuoted: false };

  const body = text.slice(0, first.index).replace(TRAILING_SEPARATOR, '').trim();

  // A fragment this short is not a body: the row reads better as the one block it shows today.
  // A certain marker overrides that — `Ok. Company Reg No: …` is genuinely a one-word message —
  // and so does a quoted header, because what follows it is labelled rather than printed.
  if (body.length < MIN_BODY_CHARS && !first.certain) {
    return { body: text, signature: '', hasQuoted: false };
  }

  if (!bySignature || !signature) {
    return { body, signature: '', hasQuoted: true };
  }

  // The signature comes first, so a quoted marker after it belongs to the reply that follows: the
  // signature is what sits between the two, and the history is only labelled.
  if (quoted && quoted.index > signature.index) {
    return { body, signature: text.slice(signature.index, quoted.index).trim(), hasQuoted: true };
  }

  return { body, signature: text.slice(signature.index).trim(), hasQuoted: false };
}

/**
 * The same string, with the line structure a preview needs and nothing else.
 *
 * Rows mirrored before the sync kept its line breaks are already single-spaced, so this is a no-op
 * for them; rows mirrored after keep one break per line, and the body is printed with
 * `whitespace-pre-line` so a signature's address block stays a block. Blank lines collapse: a
 * 400-character preview cannot afford two characters per paragraph.
 */
function normalize(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/** The earliest match of any of `patterns`, or `null` when none begins past `minIndex`. */
function firstMatch(
  text: string,
  patterns: readonly RegExp[],
  certain: boolean,
  minIndex: number
): Anchor | null {
  let best: Anchor | null = null;

  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (!match || match.index < minIndex) continue;
    if (!best || match.index < best.index) best = { index: match.index, certain };
  }

  return best;
}

/** Whichever anchor starts first, tolerating either side being absent. */
function earliest(a: Anchor | null, b: Anchor | null): Anchor | null {
  if (!a) return b;
  if (!b) return a;
  return b.index < a.index ? b : a;
}

/**
 * The slice from `index` to the next marker that certainly ends the text — or to the end.
 *
 * A sign-off at the foot of a reply is followed by the whole quoted conversation, and measuring it
 * against the end of the snippet would call it a sentence mid-body every time.
 */
function tailFrom(text: string, index: number, stops: readonly (Anchor | null)[]): string {
  let end = text.length;

  for (const stop of stops) {
    if (stop && stop.index > index && stop.index < end) end = stop.index;
  }

  return text.slice(index, end);
}

/** A sign-off only when the message is over: `thanks, Peter` yes, `thanks for the call` no. */
function signoff(text: string, stops: readonly (Anchor | null)[]): Anchor | null {
  const anchor = firstMatch(text, SIGNOFFS, false, 1);
  if (!anchor) return null;

  const tail = tailFrom(text, anchor.index, stops);
  if (tail.length > SIGNOFF_MAX_CHARS) return null;
  if (tail.split(/\s+/).length > SIGNOFF_MAX_WORDS) return null;

  return anchor;
}

/**
 * The sender's own name or address, when what follows it looks like a signature.
 *
 * Both are tried, and every occurrence of each: a name usually appears twice — `Hi Peter` at the
 * top, `Peter Iteka` at the bottom — so the greeting is skipped and the signature is found. The
 * address is the stronger of the two, but only its position matters here, and the earliest
 * occurrence with evidence behind it wins.
 */
function sender(
  text: string,
  stops: readonly (Anchor | null)[],
  fromName: string | null | undefined,
  fromEmail: string | null | undefined
): Anchor | null {
  const haystack = text.toLowerCase();
  let best: Anchor | null = null;

  for (const value of [fromEmail?.trim(), fromName?.trim()]) {
    if (!value || value.length < 3) continue;

    const needle = value.toLowerCase();
    let index = haystack.indexOf(needle);

    while (index >= 0) {
      // The evidence has to be the sender's own: a phone number inside the quoted reply below the
      // name says nothing about whether the name began a signature. Index 0 is skipped because a
      // message that opens with the sender's own name is a greeting, not the end of anything.
      if (index > 0) {
        const window = tailFrom(text, index, stops).slice(0, EVIDENCE_WINDOW);
        if (SIGNATURE_EVIDENCE.test(window)) {
          if (!best || index < best.index) best = { index, certain: false };
          break;
        }
      }
      index = haystack.indexOf(needle, index + 1);
    }
  }

  return best;
}
