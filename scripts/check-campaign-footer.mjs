/**
 * Reads a sent campaign back from Brevo and says whether its unsubscribe link works.
 *
 *   npm run email:check-footer
 *   npm run email:check-footer -- --id 3
 *   npm run email:check-footer -- --limit 10
 *
 * WHY IT EXISTS
 *
 * The footer of every campaign carries Brevo's `{{ unsubscribe }}` merge tag rather than a
 * URL this app builds, because the CRM is a machine on the office network: `crm.recman.com`
 * answers `NXDOMAIN` from the internet, so a link to its own `/unsubscribe` page is a dead
 * link for every recipient — which is exactly what one campaign shipped. Whether the tag is
 * substituted is not something the type checker, a build or a code review can answer: it is
 * a fact about what Brevo did with the HTML it was given, and the only place that fact is
 * written down is the campaign object Brevo keeps.
 *
 * So this asks Brevo. It decrypts the stored API key with `EMAIL_SECRET_KEY` (the same
 * envelope and the same code the app uses — `lib/crypto/secret-box-core.ts`), reads the
 * newest sent campaign, and prints every `unsubscribe` href in its `htmlContent` with a
 * verdict:
 *
 *   ✅  a URL on Brevo's own domain — the tag resolved; the link works from any network
 *   ⚠️  some other host — open it from outside the office network before trusting it
 *   ❌  the literal `{{ unsubscribe }}` — Brevo did not substitute it; fall back to Brevo's
 *       default footer (see Settings, Email)
 *   ❌  this CRM's own host — the build that sent it predates the merge-tag change, so
 *       deploy and send again (a sent campaign cannot be edited)
 *
 * READ-ONLY
 *
 * Two GETs against Brevo and one SELECT here. Nothing is sent, nothing is written, and the
 * api key never leaves the process.
 */
import mysql from 'mysql2/promise';

import { loadEnv, newDbConfig } from './lib/load-env.mjs';

loadEnv();

const BREVO_API = 'https://api.brevo.com/v3';

/** Brevo's own unsubscribe links live on its tracking domain (`*.sendibm1.com`) or app host. */
const BREVO_HOST = /(^|\.)(brevo\.com|brevo\.net|sendinblue\.com|sendibm\d*\.com)$/i;

const argv = process.argv.slice(2);

/** `--name value`, or `undefined`. */
function flag(name) {
  const index = argv.findIndex((arg) => arg === `--${name}`);
  return index >= 0 ? argv[index + 1] : undefined;
}

function fail(message) {
  console.error(`\n❌ ${message}\n`);
  process.exit(1);
}

/* ------------------------------------------------------------------ the key */

const secretKey = (process.env.EMAIL_SECRET_KEY ?? '').trim();
if (!secretKey) {
  fail('EMAIL_SECRET_KEY is not set in .env, so the stored Brevo key cannot be read.');
}

const { decodeSecretKey, decryptSecretWith } = await import('../lib/crypto/secret-box-core.ts');

let apiKey;
{
  const connection = await mysql.createConnection(newDbConfig());
  try {
    const [rows] = await connection.query(
      "SELECT api_key_cipher, sender_email FROM email_provider_configs WHERE provider = 'brevo' LIMIT 1"
    );
    const row = rows[0];
    if (!row) fail('No Brevo settings row. Save an API key in Settings, Email first.');
    if (!row.api_key_cipher) fail('No Brevo API key is stored. Save one in Settings, Email first.');
    try {
      apiKey = decryptSecretWith(decodeSecretKey(secretKey), row.api_key_cipher);
    } catch (error) {
      fail(
        `The stored Brevo key could not be decrypted: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
    console.log(`\nBrevo key read for ${row.sender_email || 'the saved sender'}.`);
  } finally {
    await connection.end();
  }
}

/* ---------------------------------------------------------------- the calls */

async function brevo(path) {
  const response = await fetch(`${BREVO_API}${path}`, {
    headers: { 'api-key': apiKey, accept: 'application/json' },
    signal: AbortSignal.timeout(20_000),
    cache: 'no-store',
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    fail(`${path} → HTTP ${response.status}: ${body.message ?? response.statusText}`);
  }
  return body;
}

const id = flag('id');
const limit = Math.min(Math.max(1, Number(flag('limit') ?? 5)), 20);

let campaignId = id ? Number(id) : null;
if (!campaignId) {
  const list = await brevo(`/emailCampaigns?limit=${limit}&sort=desc&status=sent`);
  const campaigns = list.campaigns ?? [];
  if (campaigns.length === 0) {
    fail('No sent campaign found in this Brevo account. Send one, then run this again.');
  }
  campaignId = campaigns[0].id;
  console.log(`Newest sent campaign: #${campaigns[0].id} (${campaigns[0].name ?? 'unnamed'})`);
}

const campaign = await brevo(`/emailCampaigns/${campaignId}`);

console.log(`\n── Brevo campaign #${campaign.id}: ${campaign.name ?? 'unnamed'} ───`);
console.log(`  status: ${campaign.status ?? '?'}   sent: ${campaign.sentDate ?? 'not sent'}`);
console.log(`  header: ${campaign.header ?? '(none)'}   footer: ${campaign.footer ?? '(none)'}`);

/* ------------------------------------------------------------- the verdict */

const html = String(campaign.htmlContent ?? '');
const hrefs = [...html.matchAll(/href\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)]
  .map((match) => (match[1] ?? match[2] ?? '').trim())
  .filter((href) => /unsubscribe/i.test(href));

/** This CRM's own host, so a link back to it can be named as the dead link it is. */
const appHost = (() => {
  const configured = (process.env.APP_URL ?? '').trim();
  if (!configured) return '';
  try {
    return new URL(configured).hostname.toLowerCase();
  } catch {
    return '';
  }
})();

/** What one href means. Kept outside the loop so the rules read as rules. */
function classify(href, host) {
  if (/\{\{\s*unsubscribe\s*\}\}/i.test(href)) {
    return {
      mark: '❌',
      level: 'bad',
      why:
        'the merge tag is still literal — Brevo did not substitute it, so the link goes nowhere.\n' +
        "       Fall back to Brevo's own footer: drop the anchor from lib/email/render.ts.",
    };
  }

  let parsed;
  try {
    parsed = new URL(href);
  } catch {
    return {
      mark: '❌',
      level: 'bad',
      why: 'not an absolute URL, so a mail client cannot open it.',
    };
  }

  const hrefHost = parsed.hostname.toLowerCase();
  if (host && hrefHost === host) {
    return {
      mark: '❌',
      level: 'bad',
      why:
        `points at this CRM (${hrefHost}), which the internet cannot reach — the build that\n` +
        '       sent this campaign predates the merge tag. Deploy, then send a new campaign.',
    };
  }

  if (BREVO_HOST.test(hrefHost)) {
    return { mark: '✅', level: 'ok', why: `on Brevo's own domain (${hrefHost}).` };
  }

  // The renderer emits exactly one path of its own, so a `/unsubscribe` on any other host
  // is this app's footer from a build that wrote a URL instead of the merge tag.
  if (parsed.pathname.replace(/\/+$/, '').endsWith('/unsubscribe')) {
    const unsubstituted = /\{\{[^}]*\}\}/.test(href)
      ? ' The query still holds a literal merge tag, so Brevo never rewrote this URL.'
      : '';
    return {
      mark: '❌',
      level: 'bad',
      why:
        `this app's own /unsubscribe route on ${hrefHost}, which the internet cannot reach —\n` +
        `       so the link was written by a build older than the merge-tag change.${unsubstituted}\n` +
        '       Deploy, then send a new campaign: a sent campaign cannot be edited.',
    };
  }

  return {
    mark: '⚠️',
    level: 'warn',
    why: `on ${hrefHost} — not a Brevo domain. Check it opens from outside the network.`,
  };
}

if (html.length === 0) {
  console.log('\nThis campaign has no stored HTML (Brevo keeps only what it was given).');
}

if (hrefs.length === 0) {
  console.log('\n⚠️  No unsubscribe link anywhere in the campaign HTML.');
  console.log('   That is only compliant if Brevo appends its own footer, which it does for a');
  console.log('   campaign whose footer is [DEFAULT_FOOTER]. Check one delivered copy.');
  process.exitCode = 1;
} else {
  console.log('\nUnsubscribe links in the campaign HTML:');
  let worst = 'ok';
  for (const href of hrefs) {
    const verdict = classify(href, appHost);
    if (verdict.level === 'bad') worst = 'bad';
    else if (verdict.level === 'warn' && worst !== 'bad') worst = 'warn';
    console.log(`  ${verdict.mark} ${href}`);
    console.log(`     ${verdict.why}`);
  }

  // A link Brevo tracked is a link Brevo resolved and rewrote: proof the tag worked.
  const tracked = Object.keys(campaign.statistics?.linksStats ?? {}).filter((key) =>
    /unsubscribe/i.test(key)
  );
  if (tracked.length > 0) {
    console.log('\nBrevo tracked these as links:');
    for (const key of tracked) console.log(`  • ${key}`);
  }

  if (worst === 'bad') {
    console.log("\n❌ This campaign's unsubscribe link does not work. The reason is above.");
    process.exitCode = 1;
  } else if (worst === 'warn') {
    console.log('\n⚠️  Not a Brevo-hosted link. Open it from a phone on mobile data to be sure.');
  } else {
    console.log("\n✅ The link is Brevo's own: it resolves per recipient, from any network.");
    console.log('   A click is recorded against the contact, and the next statistics pull');
    console.log('   (npm run email:reconcile) copies it into the subscription list.');
  }
}
