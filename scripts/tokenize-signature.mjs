/**
 * Turns the signature already stored on a mailbox into a template.
 *
 *   node scripts/tokenize-signature.mjs           # report only
 *   node scripts/tokenize-signature.mjs --apply   # save a copy first, then write
 *
 * The company signature was pasted into Settings → Mailboxes as one person's block: their name,
 * their job title and their own address. It is now written as a template — `{{name}}`,
 * `{{job_title}}` and `{{email}}` in those places — and filled in per message
 * (`lib/mail-signature`), so one stored copy serves every account and the `mailto:` in it points
 * at the address the mail actually leaves from instead of a personal mailbox.
 *
 * Rewriting stored HTML by hand is the sort of change that needs a report: every replacement is
 * counted per mailbox and printed, `--apply` first saves the exact bytes it is about to overwrite,
 * and a run with nothing to replace writes nothing at all. The replacements are literal, so a name
 * that also appears somewhere else in the block is replaced there too — which is what "every
 * mention of it" means, and why the counts are printed rather than just a "done".
 */
import mysql from 'mysql2/promise';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { loadEnv, newDbConfig } from './lib/load-env.mjs';

const apply = process.argv.includes('--apply');

const here = dirname(fileURLToPath(import.meta.url));

/**
 * What to replace, and with which placeholder.
 *
 * Literal strings, not patterns: the stored block is somebody's real signature, and a regex that
 * "looks about right" over HTML is how a logo's `alt` text or a `style` gets rewritten by accident.
 * The order is fixed so the report reads the same way on every run.
 */
const REPLACEMENTS = [
  { find: 'Peter Iteka', token: '{{name}}' },
  { find: 'IT Support Assistant', token: '{{job_title}}' },
  { find: 'peter.iteka@gmail.com', token: '{{email}}' },
];

loadEnv();

let conn;
try {
  conn = await mysql.createConnection(newDbConfig());
} catch (err) {
  console.error('❌ Could not connect to the database:', err.message);
  process.exit(1);
}

try {
  const [rows] = await conn.query(
    `SELECT id, name, email, signature_html
       FROM exchange_mailboxes
      WHERE signature_html IS NOT NULL AND signature_html <> ''`
  );

  if (rows.length === 0) console.log('Nothing to do: no mailbox has a signature.');

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let written = 0;

  for (const row of rows) {
    const html = String(row.signature_html);
    let next = html;
    const counts = [];

    for (const { find, token } of REPLACEMENTS) {
      const count = next.split(find).length - 1;
      if (count > 0) counts.push(`${count} × ${find} → ${token}`);
      next = next.split(find).join(token);
    }

    console.log(`\n--- ${row.name} <${row.email}> ---`);

    if (counts.length === 0) {
      console.log('already a template — nothing to replace');
      continue;
    }

    console.log(counts.map((line) => `   ${line}`).join('\n'));
    console.log(`   size: ${html.length} → ${next.length} characters`);

    if (!apply) continue;

    // Named after the stamp and the mailbox, so a report run followed by an apply run leaves the
    // one copy of the exact bytes that were replaced.
    const backup = join(here, `.signature-backup-${stamp}-${row.id}.html`);
    writeFileSync(backup, html, 'utf8');
    console.log(`   backup: ${backup}`);

    await conn.query('UPDATE exchange_mailboxes SET signature_html = ? WHERE id = ?', [
      next,
      row.id,
    ]);
    written += 1;
    console.log('   ✅ written');
  }

  console.log(
    apply
      ? `\n🎉 ${written} mailbox signature(s) written.`
      : '\nReport only: nothing was written. Add --apply to write it (a backup is saved first).'
  );
} catch (err) {
  console.error('❌ Failed:', err.message);
  process.exitCode = 1;
} finally {
  await conn.end();
}
