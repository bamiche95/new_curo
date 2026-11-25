/**
 * Reading the file Brevo's recipient export produces.
 *
 * `POST /emailCampaigns/{id}/exportRecipients` answers with a process id; when that
 * process completes it hands over a CSV of **addresses** for one subset — openers,
 * clickers, hard bounces, soft bounces, unsubscribed, or everyone. Nothing about an
 * address's timing or its individual opens is in that file, which is why the events
 * `lib/email/campaign-reconcile.ts` synthesises from it carry no timestamp.
 *
 * Kept free of `server-only`, the database and even the rest of Brevo's client, for the
 * same reason as `brevo-events.ts`: the shape of somebody else's file is the thing most
 * worth being able to run on its own, against a real download, without a session or an
 * API key.
 *
 * WHAT THE FILE ACTUALLY LOOKS LIKE
 *
 * Captured from the live account (campaign 3, `recipientsType: 'all'`, 25 Nov 2026) — the
 * header row is **semicolon**-separated, and the first data column is the address:
 *
 *     Campaign ID;Campaign Name;Email_ID;Send_Date;Delivered_Date;Open_Date;Total Opens;
 *     Total Apple MPP Opens;Unsubscribe_Date;Hard_Bounce_Date;Hard_Bounce_Reason;…
 *
 * Two things follow from that. The delimiter is sniffed rather than assumed, because
 * guessing `,` here reads the whole header as one column and silently finds no
 * recipients. And the address column is found by name (`Email_ID` matches `/e-?mail/i`),
 * with the first column as the fallback, so a rename on Brevo's side degrades to "read
 * the wrong column" only if that column stops looking like an address as well.
 *
 * The dates in that row are real per-recipient timestamps, but nothing here reads them:
 * the same data arrives through the subset exports, and a synthesised event that claims
 * a `Delivered_Date` in Brevo's `DD-MM-YYYY` format is a date this CRM would have to
 * guess at (is `03-04-2026` March or April?). An event with no provider time is honest
 * and de-duplicates on that absence; a mis-parsed one is neither.
 */

/** How the header row is split. Brevo writes commas; a locale-aware export may not. */
export function detectDelimiter(line: string): string {
  return (line.match(/;/g) ?? []).length > (line.match(/,/g) ?? []).length ? ';' : ',';
}

/**
 * One CSV line, quotes honoured.
 *
 * Deliberately small: it does not handle a newline inside a quoted field, because the
 * only column read is an address, and Brevo escapes a `"` by doubling it, which this
 * does handle. A row that survives this and still holds no `@` is dropped by the caller.
 */
export function parseCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quoted) {
      if (char === '"') {
        if (line[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === delimiter) {
      cells.push(cell);
      cell = '';
    } else {
      cell += char;
    }
  }

  cells.push(cell);
  return cells;
}

export type ParsedRecipientRow = {
  email: string;
  /** Header → cell, keys lower-cased and trimmed. Unused columns are simply not read. */
  values: Record<string, string>;
};

export type ParsedRecipientExport = {
  /** The header row as Brevo wrote it, so an unexpected shape can be reported once. */
  headers: string[];
  rows: ParsedRecipientRow[];
  emails: string[];
};

/**
 * The rows in one export file.
 *
 * The address column is found by name (`Email_ID`, `Email`, `EMAIL` — hence the case-blind
 * match) and falls back to the first column, because a wrong column that is still an
 * address is a far better failure than a header change throwing the whole feature away.
 * Every address is lower-cased and trimmed, the CRM stores them that way, and a row that
 * does not hold an `@` is not a recipient.
 *
 * `values` carries the whole row so the caller can ask "was `Delivered_Date` populated"
 * without this module knowing which columns mean what — that is Brevo's vocabulary, and it
 * belongs next to the code that turns it into events.
 */
export function parseRecipientExport(text: string): ParsedRecipientExport {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '');

  if (lines.length === 0) return { headers: [], rows: [], emails: [] };

  const delimiter = detectDelimiter(lines[0]);
  const headers = parseCsvLine(lines[0], delimiter).map((header) => header.trim());
  const emailIndex = Math.max(0, headers.findIndex((header) => /e-?mail/i.test(header)));
  const keys = headers.map((header) => header.toLowerCase());

  const rows: ParsedRecipientRow[] = [];
  const seen = new Set<string>();

  for (const line of lines.slice(1)) {
    const cells = parseCsvLine(line, delimiter);
    const email = (cells[emailIndex] ?? '').trim().toLowerCase();
    if (!email.includes('@') || seen.has(email)) continue;

    const values: Record<string, string> = {};
    keys.forEach((key, index) => {
      if (key) values[key] = (cells[index] ?? '').trim();
    });

    seen.add(email);
    rows.push({ email, values });
  }

  return { headers, rows, emails: [...seen] };
}

