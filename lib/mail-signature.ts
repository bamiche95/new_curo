/**
 * What one person's signature says, resolved from the company template.
 *
 * The block stored on a mailbox (`exchange_mailboxes.signature_html`) is a *company* template: the
 * logo, the accreditation strip, the office address and the confidentiality notice are the same
 * for everybody, while the three lines that are about a person are written as placeholders —
 * `{{name}}`, `{{job_title}}` and `{{email}}` — and filled in when a message is written.
 *
 * `{{name}}` is the sender's first and last name joined (`users.first_name` + `users.last_name`,
 * through `fullName()`), so the users screen can capture the two halves separately while what is
 * printed stays one line — "Peter Iteka", or just "Peter" for an account with no surname.
 *
 * Resolving at read time rather than at save time is what makes one template serve every mailbox:
 * a new starter needs a name and a job title on Settings → Users, not a signature of their own, and
 * a change of address or notice is one edit rather than one edit per person. It is also what lets
 * the send guard compare the body against exactly the block the compose window put there
 * (`isSignatureOnly`), which is what stops a window nobody typed in from being sent.
 *
 * `{{email}}` is the address the message leaves from — the mailbox's own — and not the sender's
 * sign-in address: the `mailto:` beside it has to reach whoever the recipient is actually looking
 * at, which is the one the `From:` line will say.
 *
 * Deliberately free of `server-only` and database imports, so the settings screen resolves its
 * preview in the browser with this same function: what an administrator sees there is what a
 * recipient sees.
 */
import { escapeHtml } from '@/lib/email/render';
import { fullName } from '@/lib/format';

/** The account writing the message, and the address it is leaving from. */
export type SignatureSender = {
  /** `users.first_name` — the name line starts here. */
  firstName: string;
  /** `users.last_name`; `null` or blank prints the first name alone rather than a stray space. */
  lastName: string | null;
  /** `users.job_title`; `null` or blank leaves the line out. */
  jobTitle: string | null;
  /** The mailbox's own address — what the message's `From:` will say. */
  email: string;
};

/**
 * The placeholders an administrator can write into a signature, in the order they are offered.
 *
 * One list rather than a set of strings repeated in the renderer and the settings screen, so a
 * button can never offer a spelling the renderer does not know.
 */
export const SIGNATURE_TOKENS = [
  {
    token: '{{name}}',
    label: 'Name',
    hint: 'The sender’s first and last name, spelled as Settings → Users spells them.',
  },
  {
    token: '{{job_title}}',
    label: 'Job title',
    hint: 'From Settings → Users. A sender with no title leaves the whole line out.',
  },
  {
    token: '{{email}}',
    label: 'Email',
    hint: 'The address the message is sent from — the mailbox’s own, not the sender’s sign-in address.',
  },
] as const;

export type SignatureToken = (typeof SIGNATURE_TOKENS)[number]['token'];

/**
 * One of the three known placeholders, and nothing that merely looks like one.
 *
 * Only these spellings are replaced: a template is HTML somebody pasted from Outlook, and a `{{`
 * that means something to another system — Brevo's `{{ contact.EMAIL }}`, say — has to survive
 * this untouched.
 */
const TOKEN_PATTERN = /\{\{(name|job_title|email)\}\}/g;

/**
 * A paragraph the substitution emptied, such as the one `{{job_title}}` sat in on its own.
 *
 * Whitespace only, and never a `<br>`: an empty line is written in this codebase as
 * `<p><br></p>` (a bare `<p></p>` collapses in most clients), so a template's own deliberate
 * spacing is left exactly where it is.
 */
const EMPTIED_PARAGRAPH = /<p\b[^>]*>(?:\s|&nbsp;|&#160;)*<\/p>/gi;

/**
 * The signature one sender's message carries: the template, with their own details in it.
 *
 * Values are HTML-escaped, because a name is typed by an administrator and ends up inside a
 * `<table>` that every recipient renders — an `&` in "Sales & Marketing" must not become an
 * entity by accident, and a `<` must never become markup. Surrounding whitespace is trimmed for
 * the same reason: a stray space in a `mailto:` is a link that does not open.
 *
 * A blank value leaves nothing behind: the placeholder inside its own `<p>` would otherwise
 * collapse into an empty line under a job title nobody has filled in yet.
 */
export function renderSignature(template: string, sender: SignatureSender): string {
  const html = String(template ?? '');
  if (!html.trim()) return '';

  const values: Record<string, string> = {
    name: fullName(sender.firstName, sender.lastName),
    job_title: sender.jobTitle ?? '',
    email: sender.email,
  };

  const resolved = html.replace(TOKEN_PATTERN, (_placeholder, key: string) =>
    escapeHtml(String(values[key] ?? '').trim())
  );

  return resolved.replace(EMPTIED_PARAGRAPH, '');
}
