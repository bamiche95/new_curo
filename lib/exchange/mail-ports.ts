/**
 * The mailbox endpoints this deployment is reached on, named once.
 *
 * A file of its own because the mailbox form is a client component and the data layer is
 * `server-only`: a value the form needs cannot live beside the queries and still be
 * imported by the browser. Nothing is imported here, so it is safe on either side.
 *
 * These are the defaults for a *new* mailbox, not rules, and they describe the only path
 * that works from this network. Probing from the CRM server itself (RCM-APP01,
 * 192.168.1.98) against the mail VIP shows why:
 *
 *   - IMAP 143 answers and upgrades with STARTTLS, and knows the Sent Items folder.
 *   - SMTP 587 is answered by a different mail server from the server's own address
 *     (CUROCRM.recman.local) than from a desktop (mail.recman.com), and that one refuses
 *     STARTTLS outright, so sending on 587 can never succeed from here.
 *   - SMTP 2525 is answered by Exchange and does upgrade, but presents a self-signed
 *     certificate, so "verify the certificate" has to stay off while that is true.
 *
 * The port and the TLS switch beside it are one setting in two fields - 143 must not be
 * ticked and 993 must be - so the two move together or the form cannot save at all.
 */

/** STARTTLS: starts plain and upgrades, which is what this server answers on 143. */
export const DEFAULT_IMAP_PORT = 143;

/** STARTTLS again, on the one SMTP port that answers with an upgrade here (587 does not). */
export const DEFAULT_SMTP_PORT = 2525;

/** true is implicit TLS on 993; false lets the server offer STARTTLS instead. */
export const DEFAULT_IMAP_SECURE = false;

/** true is implicit TLS on 465; false is STARTTLS, which 2525 offers after a plain greeting. */
export const DEFAULT_SMTP_SECURE = false;

/**
 * Whether a new mailbox checks the certificate it is handed.
 *
 * Off because the only SMTP route that works from the CRM server (2525) carries a
 * self-signed certificate, and this flag covers IMAP and SMTP alike - so ticking it and
 * sending are mutually exclusive until IT routes this server at the STARTTLS connector a
 * desktop reaches, or installs a trusted certificate on 2525.
 */
export const DEFAULT_VERIFY_TLS = false;

/** One Exchange box answers both halves, so the form can name the same host twice. */
export const DEFAULT_MAIL_HOST = 'mail.recman.com';

