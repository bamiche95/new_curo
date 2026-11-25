/**
 * Pulls Brevo's campaign reports into the CRM once, and says what it did.
 *
 *   npm run email:reconcile
 *   npm run email:reconcile -- --limit 2 --days 7
 *
 * WHY THIS EXISTS AS A COMMAND
 *
 * Brevo cannot reach this CRM (it is on the office network and does not resolve from the
 * internet), so the statistics are fetched instead of pushed. The work lives in
 * `lib/email/campaign-reconcile.ts`, behind `POST /api/email/reconcile`; this script is
 * the front end for somebody who wants to see the pull happen rather than wait for the
 * schedule. It calls the route over the loopback address the app already uses for its own
 * internal fetch, so what it exercises is exactly what Task Scheduler runs.
 *
 * The token is `EMAIL_STATS_SYNC_TOKEN`, or `MAIL_SYNC_TOKEN` when that is not set — the
 * same fallback the route applies. Nothing is decided here.
 */
import { loadEnv } from './lib/load-env.mjs';

loadEnv();

const argv = process.argv.slice(2);

/** `--name value`, or `undefined`. */
function flag(name) {
  const index = argv.findIndex((arg) => arg === `--${name}`);
  return index >= 0 ? argv[index + 1] : undefined;
}

const token = (process.env.EMAIL_STATS_SYNC_TOKEN || process.env.MAIL_SYNC_TOKEN || '').trim();
if (!token) {
  console.error(
    '\n❌ Neither EMAIL_STATS_SYNC_TOKEN nor MAIL_SYNC_TOKEN is set in .env.\n' +
      '   The route answers 503 without one. Generate a value with:\n' +
      '   node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64url\'))"\n'
  );
  process.exit(1);
}

const origin = (process.env.APP_INTERNAL_ORIGIN || `http://127.0.0.1:${process.env.PORT || 3000}`)
  .trim()
  .replace(/\/+$/, '');

const query = new URLSearchParams();
for (const name of ['days', 'limit']) {
  const value = flag(name);
  if (value) query.set(name, value);
}

const url = `${origin}/api/email/reconcile${query.toString() ? `?${query}` : ''}`;

let response;
try {
  response = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(600_000),
  });
} catch (error) {
  console.error(`\n❌ Could not reach ${url}: ${error instanceof Error ? error.message : error}`);
  console.error('   Is the CRM running? The route is served by the app itself.');
  process.exit(1);
}

const body = await response.json().catch(() => ({}));

if (!response.ok) {
  console.error(`\n❌ ${response.status}: ${body.error ?? 'the route refused the request'}`);
  if (response.status === 503 && /token/i.test(String(body.error ?? ''))) {
    console.error('   The token in .env and the one the app is running with must be the same.');
  }
  process.exit(1);
}

console.log(`\n── reconciled ${body.examined ?? 0} campaign(s) ───`);
console.log(
  `${body.unchanged ?? 0} unchanged, ${body.applied ?? 0} event(s) folded in, ` +
    `${body.pending ?? 0} export(s) still being prepared by Brevo`
);

for (const campaign of body.campaigns ?? []) {
  const stats = campaign.stats ?? {};
  console.log(`\n${campaign.campaign} (Brevo #${campaign.providerCampaignId})`);
  console.log(
    `  Brevo reports: sent ${stats.sent ?? '?'}, delivered ${stats.delivered ?? '?'}, ` +
      `opened ${stats.uniqueViews ?? stats.viewed ?? '?'}, ` +
      `clicked ${stats.uniqueClicks ?? '?'}, ` +
      `hard bounce ${stats.hardBounces ?? 0}, soft bounce ${stats.softBounces ?? 0}`
  );
  if (campaign.unchanged) {
    console.log('  nothing had moved since the last run');
  } else {
    console.log(
      `  applied ${campaign.applied}, already known ${campaign.duplicates}, ` +
        `not ours ${campaign.ignored}`
    );
    if (campaign.requested?.length) console.log(`  exports started: ${campaign.requested.join(', ')}`);
    if (campaign.pending?.length) console.log(`  still preparing: ${campaign.pending.join(', ')}`);
  }
}

if (body.problems?.length) {
  console.log('\nProblems:');
  for (const problem of body.problems) console.log(`  • ${problem}`);
}

if (!body.examined) {
  console.log(
    '\nNo sent campaign with a Brevo id is inside the window. Widen it with --days, ' +
      'or check that a campaign has been sent.'
  );
}

process.exitCode = body.ok ? 0 : 1;
