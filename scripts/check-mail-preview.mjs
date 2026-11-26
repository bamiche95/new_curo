/**
 * Exercises the snippet splitter in `lib/mail-preview.ts`, and the sync that feeds it.
 *
 *   npm run mail:check-preview
 *
 * WHY IT EXISTS
 *
 * The splitter is a set of guesses about English read from a flattened string, and every guess is
 * one word away from being wrong: `Thanks for the update` is a body, `Thanks, Peter` is a
 * signature, and the only difference is what follows. Nothing type-checks that. Nor does a click:
 * the rows that matter are the ones already in `mail_messages`, and half of them are the awkward
 * case — a forwarded thread, a one-line reply, a customer quoting our own template back at us.
 *
 * So this script holds one fixture per rule and per rule's near miss, including the two that were
 * got wrong while the splitter was being written: a short greeting whose third word is `Thanks`,
 * and our own signature's `Read our reviews here` appearing in a customer's complaint.
 *
 * The second half checks `tidy()` in `lib/exchange/mail-sync.ts` — that a plain-text body keeps
 * its line breaks, that an HTML body's `<br>` and `</p>` become them, and that a part whose bytes
 * are rubbish is still rejected. Before that change every preview was one run-on line, and no
 * splitter could have recovered the blocks from it.
 *
 * HOW IT LOADS THE MODULES
 *
 * Directly. Both files are deliberately free of runtime imports — `mail-sync.ts` so that
 * `scripts/mail-sync.mjs` can load it in plain Node, `mail-preview.ts` so that this script can —
 * and Node strips the types on the way in, so there is no compile step and no stand-in for the
 * database. Nothing here opens a connection: the fixtures are the input.
 *
 * OK / FAIL, ONE LINE EACH
 *
 * Like `check-mail-linking.mjs`: a line per check, the expected and actual values underneath a
 * failure, and a non-zero exit when anything failed.
 */
import { snippetFromSource } from '../lib/exchange/mail-sync.ts';
import { buildMailPreview } from '../lib/mail-preview.ts';

let checks = 0;
let failures = 0;

function report(ok, name, detail) {
  checks += 1;
  if (ok) {
    console.log(`ok    ${name}`);
    return;
  }

  failures += 1;
  console.log(`FAIL  ${name}`);
  if (detail) console.log(`      ${detail}`);
}

/** One snippet, the three blocks it should split into — or `null` when it should not split. */
function preview(name, input, expected) {
  const actual = buildMailPreview(input);

  if (expected === null) {
    report(actual === null, name, `expected no preview, got ${JSON.stringify(actual)}`);
    return;
  }

  if (actual === null) {
    report(false, name, `expected ${JSON.stringify(expected)}, got no preview`);
    return;
  }

  const same =
    actual.body === expected.body &&
    actual.signature === expected.signature &&
    actual.hasQuoted === expected.hasQuoted;

  report(
    same,
    name,
    same ? '' : `expected ${JSON.stringify(expected)}\n      got      ${JSON.stringify(actual)}`
  );
}

/* ------------------------------------------------------------------------------------------
 * The body, the signature and the quoted reply
 * ---------------------------------------------------------------------------------------- */

preview(
  'a sign-off ends the body and the reply header ends the signature',
  {
    snippet:
      'Hello All Intermittent issues with the landlines at the moment Kind regards, Karl Young From: Karl Young Sent: 24 November 2026 09:12 To: Peter Iteka Subject: Re: Landlines',
    fromName: 'Karl Young',
    fromEmail: 'karl@example.com',
  },
  {
    body: 'Hello All Intermittent issues with the landlines at the moment',
    signature: 'Kind regards, Karl Young',
    hasQuoted: true,
  }
);

preview(
  'a sign-off that sits before the history keeps both blocks',
  {
    snippet:
      'Hello All The lines are down again today Kind regards, Karl Young ----- Original Message ----- From: Karl Young Sent: 20 November 2026',
    fromName: 'Karl Young',
  },
  {
    body: 'Hello All The lines are down again today',
    signature: 'Kind regards, Karl Young',
    hasQuoted: true,
  }
);

preview(
  'a short sign-off with nothing after it is a signature',
  { snippet: 'The invoice for October is attached for your records Regards' },
  {
    body: 'The invoice for October is attached for your records',
    signature: 'Regards',
    hasQuoted: false,
  }
);

preview(
  'a one-word body is still cut when the marker cannot be anything else',
  { snippet: 'Ok. Company Reg No: 12345678 VAT No: GB123456789' },
  {
    body: 'Ok.',
    signature: 'Company Reg No: 12345678 VAT No: GB123456789',
    hasQuoted: false,
  }
);

preview(
  'the confidentiality footer is a signature',
  {
    snippet:
      'Please see the attached statement for October. This message is intended for the addressee only.',
  },
  {
    body: 'Please see the attached statement for October.',
    signature: 'This message is intended for the addressee only.',
    hasQuoted: false,
  }
);

preview(
  'our own signature is recognised on mail we sent',
  {
    snippet:
      'Hi Karl Please find your quote attached for the two desk phones. Read our reviews here: Address: Unit 4, 12 High Street Tel: 01234 567890 Company Reg No: 12345678',
    fromName: 'Peter Iteka',
    fromEmail: 'peter@reciproc8.co.uk',
    outgoing: true,
  },
  {
    body: 'Hi Karl Please find your quote attached for the two desk phones.',
    signature:
      'Read our reviews here: Address: Unit 4, 12 High Street Tel: 01234 567890 Company Reg No: 12345678',
    hasQuoted: false,
  }
);

preview(
  'a customer quoting our review line keeps their message whole',
  {
    snippet: 'Hello I tried to Read our reviews here but the link does not work at all on my phone.',
    fromName: 'Karl Young',
  },
  {
    body: 'Hello I tried to Read our reviews here but the link does not work at all on my phone.',
    signature: '',
    hasQuoted: false,
  }
);

preview(
  'a name is a signature only with something a body would not have behind it',
  {
    snippet: 'Please call me back about the delivery window Peter Iteka 07700 900123',
    fromName: 'Peter Iteka',
    fromEmail: 'peter@reciproc8.co.uk',
  },
  {
    body: 'Please call me back about the delivery window',
    signature: 'Peter Iteka 07700 900123',
    hasQuoted: false,
  }
);

preview(
  'a name in the greeting is not a signature',
  {
    snippet: 'Hi Peter Iteka Thank you for your email, I will look into this and reply tomorrow.',
    fromName: 'Peter Iteka',
    fromEmail: 'peter@reciproc8.co.uk',
  },
  {
    body: 'Hi Peter Iteka Thank you for your email, I will look into this and reply tomorrow.',
    signature: '',
    hasQuoted: false,
  }
);

preview(
  'a thanks in the opening line does not split the message',
  {
    snippet: 'Hi Thanks for your inquiry about the cartridges',
    fromName: 'Peter Iteka',
    fromEmail: 'peter@reciproc8.co.uk',
  },
  {
    body: 'Hi Thanks for your inquiry about the cartridges',
    signature: '',
    hasQuoted: false,
  }
);

preview(
  'a Gmail reply is labelled, not printed',
  {
    snippet:
      'Thanks for the update, that works for me. On Tue, 24 Nov 2026 at 09:12, Karl Young <karl@example.com> wrote: Hello All, more issues today.',
    fromName: 'Peter Iteka',
  },
  { body: 'Thanks for the update, that works for me.', signature: '', hasQuoted: true }
);

preview(
  'a forward keeps its prefix and labels the exchange underneath',
  { snippet: 'Fwd: Invoice 4471 From: Peter Iteka Sent: 20 November 2026 11:04 To: Accounts' },
  { body: 'Fwd: Invoice 4471', signature: '', hasQuoted: true }
);

preview(
  'a message that is nothing but headers stays whole',
  { snippet: 'From: Peter Iteka Sent: 20 November 2026 11:04' },
  { body: 'From: Peter Iteka Sent: 20 November 2026 11:04', signature: '', hasQuoted: false }
);

preview(
  'a separator on its own is not a body',
  { snippet: '----- Original Message ----- From: Karl Young Sent: 24 November 2026 09:12' },
  { body: '', signature: '', hasQuoted: true }
);

preview(
  'a sender named only in the history does not anchor a signature',
  {
    snippet: 'Hello Please see below From: Karl Young Sent: 24 November 2026 09:12',
    fromName: 'Karl Young',
  },
  { body: 'Hello Please see below', signature: '', hasQuoted: true }
);

preview(
  'line breaks kept by the sync survive the split',
  {
    snippet: 'Hi Karl\n\nYour quote is attached.\n\nKind regards,\nPeter Iteka\n01234 567890',
    fromName: 'Peter Iteka',
    fromEmail: 'peter@reciproc8.co.uk',
  },
  {
    body: 'Hi Karl\nYour quote is attached.',
    signature: 'Kind regards,\nPeter Iteka\n01234 567890',
    hasQuoted: false,
  }
);

preview('no snippet gives no preview', { snippet: null }, null);
preview('a blank snippet gives no preview', { snippet: '   ' }, null);

/* ------------------------------------------------------------------------------------------
 * The sync: the line breaks the splitter needs
 * ---------------------------------------------------------------------------------------- */

/** A message as the server sends it: CRLF throughout, headers, a blank line, then the body. */
function message(headers, body) {
  return Buffer.from([...headers, '', body].join('\r\n'), 'utf8');
}

const PLAIN = message(
  [
    'From: Karl Young <karl@example.com>',
    'To: Peter Iteka <peter@company.co.uk>',
    'Subject: Landlines',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
  ],
  'Hello All,\r\n\r\nIntermittent issues with the landlines at the moment.\r\n\r\nKind regards,\r\nKarl Young'
);

const plainSnippet = snippetFromSource(PLAIN);
report(
  plainSnippet ===
    'Hello All,\nIntermittent issues with the landlines at the moment.\nKind regards,\nKarl Young',
  'a plain-text body keeps one break per line',
  `got ${JSON.stringify(plainSnippet)}`
);

const plainPreview = buildMailPreview({ snippet: plainSnippet, fromName: 'Karl Young' });
report(
  plainPreview?.body === 'Hello All,\nIntermittent issues with the landlines at the moment.' &&
    plainPreview?.signature === 'Kind regards,\nKarl Young' &&
    plainPreview?.hasQuoted === false,
  'the plain-text preview splits on those breaks',
  `got ${JSON.stringify(plainPreview)}`
);

const HTML = message(
  [
    'From: Peter Iteka <peter@company.co.uk>',
    'Subject: Quote',
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=utf-8',
  ],
  '<html><head><style>p{margin:0}</style></head><body><p>Hi Karl</p><p>Your quote is attached.</p><p>Kind regards,<br>Peter Iteka<br>01234 567890</p></body></html>'
);

const htmlSnippet = snippetFromSource(HTML);
report(
  htmlSnippet === 'Hi Karl\nYour quote is attached.\nKind regards,\nPeter Iteka\n01234 567890',
  'an HTML body turns <br> and </p> into breaks',
  `got ${JSON.stringify(htmlSnippet)}`
);

const htmlPreview = buildMailPreview({
  snippet: htmlSnippet,
  fromName: 'Peter Iteka',
  fromEmail: 'peter@company.co.uk',
});
report(
  htmlPreview?.body === 'Hi Karl\nYour quote is attached.' &&
    htmlPreview?.signature === 'Kind regards,\nPeter Iteka\n01234 567890',
  'the HTML preview splits on those breaks',
  `got ${JSON.stringify(htmlPreview)}`
);

/** A tool that mails a scan or an archive: bytes that are not text, labelled as text anyway. */
const rubbish = Buffer.from(new Uint8Array(600).fill(0xff)).toString('base64');

const RUBBISH = message(
  [
    'From: scanner@example.com',
    'Subject: Scan',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
  ],
  rubbish
);

report(
  snippetFromSource(RUBBISH) === null,
  'a base64 part that decodes to rubbish is rejected',
  `got ${JSON.stringify(snippetFromSource(RUBBISH))}`
);

const TRUNCATED = message(
  [
    'From: scanner@example.com',
    'Subject: Scan',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
  ],
  rubbish.slice(0, 121)
);

report(
  snippetFromSource(TRUNCATED) === null,
  'a base64 part cut off mid-stream is rejected',
  `got ${JSON.stringify(snippetFromSource(TRUNCATED))}`
);

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exitCode = failures === 0 ? 0 : 1;
