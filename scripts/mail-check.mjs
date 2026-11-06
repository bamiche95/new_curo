/**
 * Proves one mailbox: connects over IMAP, lists its folders, and names the folder a sent
 * copy would be filed to.
 *
 *   MAIL_CHECK_PASSWORD='...' npm run mail:check -- --user 'rcm\peter.iteka' --host mail.recman.com
 *
 * Host, port, user and password may also live in `.env` as `MAIL_CHECK_HOST`,
 * `MAIL_CHECK_PORT`, `MAIL_CHECK_USER` and `MAIL_CHECK_PASSWORD`, which keeps the password
 * out of the shell history.
 *
 * This is the code path the CRM itself uses (`probeMailbox` in
 * lib/exchange/imap-client.ts), so a green run here is a green run there: the same
 * timeouts, the same TLS rules and the same error sentences. Nothing is written to the
 * database and no message is downloaded.
 *
 * The `.ts` import below works because Node runs this project's TypeScript through its
 * built-in type stripping; the module is deliberately free of `server-only` and of `@/`
 * aliases so that a plain Node process can load it.
 */
import { loadEnv } from './lib/load-env.mjs';

loadEnv();

const { probeMailbox } = await import('../lib/exchange/imap-client.ts');

const argv = process.argv.slice(2);

/** `--name value`, or `undefined` when the flag is absent. */
function flag(name) {
  const index = argv.indexOf(`--${name}`);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  return value && !value.startsWith('--') ? value : '';
}

const host = flag('host') ?? process.env.MAIL_CHECK_HOST ?? '';
const port = Number(flag('port') ?? process.env.MAIL_CHECK_PORT ?? 993);
const username = flag('user') ?? process.env.MAIL_CHECK_USER ?? '';
const password = flag('password') ?? process.env.MAIL_CHECK_PASSWORD ?? '';
const secure = !argv.includes('--starttls');
const verifyTls = !argv.includes('--no-verify-tls');

if (!host || !username || !password) {
  console.error(
    [
      'Usage: npm run mail:check -- --host <server> --user <login> [--port 993] [--starttls]',
      '',
      'The password is read from MAIL_CHECK_PASSWORD (or .env) rather than from the command',
      'line, so it does not end up in the shell history.',
      '',
      '  MAIL_CHECK_PASSWORD=... npm run mail:check -- --host mail.recman.com --user rcm\\jane',
    ].join('\n')
  );
  process.exit(1);
}

console.log(
  `Connecting to ${host}:${port} as ${username}` +
    `${secure ? ' with implicit TLS' : ' and upgrading with STARTTLS'}` +
    `${verifyTls ? '' : ', certificate not verified'}...`
);

const probe = await probeMailbox({ host, port, secure, username, password, verifyTls });

if (!probe.ok) {
  console.error(`\n❌ ${probe.kind.toUpperCase()}: ${probe.error}`);
  process.exit(1);
}

const mechanisms = probe.capabilities.filter((name) =>
  name.toUpperCase().startsWith('AUTH=')
);

console.log('\n✅ Signed in.');
console.log(`   Capabilities: ${probe.capabilities.join(' ') || '(none advertised)'}`);
console.log(`   Sign-in mechanisms: ${mechanisms.join(', ') || '(none advertised)'}`);

const messageTotal = probe.folders.reduce(
  (sum, folder) => sum + (folder.messageCount ?? 0),
  0
);
console.log(`\n--- ${probe.folders.length} folder(s), ${messageTotal} message(s) ---`);

for (const folder of probe.folders) {
  const role = folder.specialUse ? ` [${folder.specialUse}]` : '';
  const counts = `${folder.messageCount ?? '?'} msg, ${folder.unreadCount ?? '?'} unread`;
  console.log(
    `  ${folder.path}${role} - ${counts}, uidValidity ${folder.uidValidity ?? '?'}, ` +
      `uidNext ${folder.uidNext ?? '?'}`
  );
}

console.log(`\nSent folder: ${probe.sentFolder ?? 'not recognised'}`);

if (!probe.sentFolder) {
  console.log(
    '⚠️  No Sent folder was recognised. Sending would still work, but the copy would not\n' +
      '   appear in Outlook. Set the mailbox\'s "sent folder" to one of the paths above.'
  );
}

console.log('\n🎉 IMAP works for this mailbox.');
