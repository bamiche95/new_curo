/**
 * The two ports a mailbox is reached on, named once.
 *
 * A file of its own because the mailbox form is a client component and the data layer is
 * `server-only`: a constant the form needs cannot live beside the queries and still be
 * imported by the browser. Nothing is imported here, so it is safe on either side.
 */

/** Implicit TLS from the first byte — what Exchange and every hosted mailbox answers on. */
export const DEFAULT_IMAP_PORT = 993;

/** STARTTLS: the connection starts plain and is upgraded, which is what port 587 is for. */
export const DEFAULT_SMTP_PORT = 587;
