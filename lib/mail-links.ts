/**
 * The URL of one state of the mail screen.
 *
 * The screen keeps everything in the query string — mailbox, folder, search, page and the open
 * message — so every pane is a link and nothing needs client state to navigate. One function
 * builds those links, so a pane cannot forget a parameter another pane set.
 */
import type { ComposeMode } from '@/lib/mail-compose';

export type MailLinkState = {
  mailboxId?: string;
  folderPath?: string;
  /** Omitted from the URL: page 1 is the default, and a bare `/mail` is the plain screen. */
  page?: number;
  search?: string;
  messageId?: string;
  /**
   * A short code saying what the last action did — `deleted`, `restored`, `unread`, `gone` or
   * `failed`. A code and not a sentence: the page owns the words, so a URL cannot put arbitrary
   * text on the screen, and only the states this application can actually reach are ever shown.
   */
  notice?: string;
  /**
   * The compose window to open in the reading pane: a new message, a reply to the message named
   * by `messageId`, a reply to all of it, or a forward of it. Absent means no window is open.
   */
  compose?: ComposeMode;
  /**
   * The record the window was opened from, so the copy of what is sent is filed against it even
   * when the recipient's address is not one the CRM has seen (`lib/data/mail-linking`). Both are
   * only ever written into the compose window's hidden inputs, and the sync's address rule still
   * has the last word on the message it mirrors.
   */
  customerId?: string;
  /** The person on that record, when the window names one. Always with a `customerId`. */
  contactId?: string;
};

export function mailHref(state: MailLinkState): string {
  const params = new URLSearchParams();

  if (state.mailboxId) params.set('mailbox', state.mailboxId);
  if (state.folderPath) params.set('folder', state.folderPath);
  if (state.search?.trim()) params.set('q', state.search.trim());
  if (state.page && state.page > 1) params.set('page', String(state.page));
  if (state.messageId) params.set('message', state.messageId);
  if (state.compose) params.set('compose', state.compose);
  if (state.customerId) params.set('customer', state.customerId);
  if (state.customerId && state.contactId) params.set('contact', state.contactId);
  if (state.notice) params.set('notice', state.notice);

  const query = params.toString();
  return query ? `/mail?${query}` : '/mail';
}
