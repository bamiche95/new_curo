/**
 * Re-creates the junctions Turbopack leaves in `.next/node_modules`.
 *
 *   npm run deploy:links
 *
 * Next externalises a few packages — anything listed in `serverExternalPackages`
 * in `next.config.ts` (`nodemailer`), plus its own default list, which contains
 * `pino` because `thread-stream` reaches for `worker.js` through `__dirname` and
 * cannot be bundled. The server chunks then address them by a build-local id:
 *
 *   b.exports = a.x("pino-28069d5257187539", () => require("pino-28069d5257187539"))
 *   let b = await a.y("nodemailer-9c35dd349a8aaa9f")
 *
 * Those ids only resolve because the build wrote a *junction* at
 * `.next\node_modules\pino-28069d5257187539` pointing at
 * `<app>\node_modules\pino` — an absolute path on the machine that ran
 * `next build`. A junction does not survive being copied to another machine (and
 * an absolute target does not survive a different folder), so the first page
 * that touches the mail stack dies with:
 *
 *   Error: Failed to load external module pino-28069d5257187539:
 *   Error: Cannot find module 'pino-28069d5257187539'
 *
 * That is `/mail`, `/account/password`, `/settings/mailboxes` and
 * `/api/mail/sync` — sign-in itself is fine, which is what makes it look like a
 * mail bug rather than a build-portability one.
 *
 * Run this after copying the build, and after any rebuild, before the service
 * starts. The names are read out of the build itself, so upgrading `pino` or
 * `nodemailer` (which changes the hashes) needs no edit here. It is safe to
 * re-run: junctions are re-pointed, real folders that already resolve are left
 * alone, and nothing inside `node_modules` is ever touched.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const nextDir = join(appRoot, '.next');
const linkRoot = join(nextDir, 'node_modules');
const packageRoot = join(appRoot, 'node_modules');

/**
 * A quoted `<package>-<16 hex>` string. Both the sync helper (`a.x(id, fn)`) and
 * the async one (`await a.y(id)`) quote the id, so the quoting is all that is
 * matched — picking helper names would miss the other form, and Turbopack is
 * free to rename them.
 */
const externalId = /['"]([a-z0-9@._/-]+)-([0-9a-f]{16})['"]/g;

if (!existsSync(nextDir)) {
  console.error(`No .next in ${appRoot}.`);
  console.error('Build first — npm run build — then copy the build and run this here.');
  process.exit(1);
}

/** Every id quoted anywhere in the compiled server bundle. */
const ids = new Set();

function scan(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'cache') scan(full);
      continue;
    }
    if (!entry.name.endsWith('.js')) continue;

    const source = readFileSync(full, 'utf8');
    externalId.lastIndex = 0;
    for (let match = externalId.exec(source); match; match = externalId.exec(source)) {
      ids.add(`${match[1]}-${match[2]}`);
    }
  }
}

try {
  scan(join(nextDir, 'server'));
} catch (error) {
  console.error(`Could not read ${join(nextDir, 'server')} — the copy looks incomplete.`);
  console.error(`  ${error.message}`);
  process.exit(1);
}

if (ids.size === 0) {
  console.log('No hash-named externals in this build — nothing to repair.');
  process.exit(0);
}

let created = 0;
let repaired = 0;
let unchanged = 0;
let failed = 0;

for (const id of [...ids].sort()) {
  // `pino-28069d5257187539` -> `pino`; the package name itself may contain a
  // dash (`thread-stream-…`), so split on the last one.
  const pkg = id.slice(0, id.lastIndexOf('-'));
  const target = join(packageRoot, pkg);
  const link = join(linkRoot, id);

  if (!existsSync(target)) {
    console.error(`  !!   ${id}`);
    console.error(`       ${pkg} is not in node_modules — run "npm ci --omit=dev" (or copy node_modules).`);
    failed += 1;
    continue;
  }

  mkdirSync(linkRoot, { recursive: true });

  let state = 'none';
  try {
    const stats = lstatSync(link);
    state = stats.isSymbolicLink() ? 'link' : stats.isDirectory() ? 'dir' : 'file';
  } catch {
    // Missing: the normal case on a freshly copied build.
  }

  if (state === 'dir' && existsSync(join(link, 'package.json'))) {
    // A copy that dereferenced the junction left a real folder holding the same
    // package. It resolves on its own; re-linking would only risk emptying it.
    console.log(`  ok   ${id}  (real folder)`);
    unchanged += 1;
    continue;
  }

  try {
    if (state === 'link') rmdirSync(link); // removes the reparse point, not the target
    else if (state === 'dir') rmdirSync(link); // only ever succeeds on an empty folder
    else if (state === 'file') unlinkSync(link);

    symlinkSync(target, link, 'junction');
  } catch (error) {
    console.error(`  !!   ${id}`);
    console.error(`       ${error.message}`);
    failed += 1;
    continue;
  }

  if (!existsSync(join(link, 'package.json'))) {
    console.error(`  !!   ${id}`);
    console.error(`       linked to ${target}, but ${pkg}\\package.json is still not readable there.`);
    failed += 1;
    continue;
  }

  const fresh = state === 'none';
  console.log(`  ${fresh ? 'new ' : 'fix '} ${id}  ->  ${relative(appRoot, target)}`);
  if (fresh) created += 1;
  else repaired += 1;
}

console.log(
  `\n${ids.size} external(s): ${created} created, ${repaired} re-pointed, ${unchanged} already fine, ${failed} failed.`,
);

if (failed > 0) {
  console.error('\nThe app will not start until every one of these resolves.');
  process.exitCode = 1;
} else if (created + repaired > 0) {
  console.log('Restart the service to pick the links up: nssm restart CuroCRM');
}
