/**
 * `POST /api/webhooks/brevo` — Brevo's marketing events, for the campaigns this CRM sent.
 *
 * Three checks happen before a single row is touched, in this order:
 *
 * 1. **A token must be configured.** With no webhook token saved, every delivery is
 *    refused (`503`). An unauthenticated stats endpoint is a way to forge opens and
 *    unsubscribe anybody simply by posting their address.
 * 2. **The token must match.** Compared with `timingSafeEqual`, from an
 *    `Authorization: Bearer …` header, which is what Brevo's "add a header" option
 *    sends.
 * 3. **The raw body must be new.** Its SHA-256 is claimed in `email_webhook_events`,
 *    so a retried delivery is answered `200` without being applied twice.
 *
 * Always answered `200` once authenticated — even when every event was ignored —
 * because a non-2xx makes Brevo retry, and "this event was not ours" will never
 * become ours on the third attempt.
 */
import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';

import { secretsMatch } from '@/lib/crypto/secret-box';
import { getWebhookToken } from '@/lib/data/email-settings';
import { applyBrevoWebhook, type BrevoWebhookEvent } from '@/lib/email/brevo-webhook';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The token Brevo must present, from `Authorization: Bearer <token>`. */
function presentedToken(request: Request): string {
  const header = request.headers.get('authorization') ?? '';
  return header.replace(/^bearer\s+/i, '').trim();
}

export async function POST(request: Request) {
  const expected = await getWebhookToken();
  if (!expected) {
    return NextResponse.json(
      { error: 'No webhook token is configured, so deliveries are refused.' },
      { status: 503 }
    );
  }

  if (!secretsMatch(expected, presentedToken(request))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const raw = await request.text();
  if (!raw.trim()) return NextResponse.json({ ok: true, received: 0 });

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // A malformed body is answered 400 so Brevo reports it, rather than silently lost.
    return NextResponse.json({ error: 'Body is not JSON.' }, { status: 400 });
  }

  const events = (Array.isArray(parsed) ? parsed : [parsed]).filter(
    (event): event is BrevoWebhookEvent => typeof event === 'object' && event !== null
  );

  const bodyHash = createHash('sha256').update(raw).digest('hex');
  const result = await applyBrevoWebhook({ provider: 'brevo', bodyHash, events });

  return NextResponse.json({ ok: true, duplicate: result.duplicate, ...result.summary });
}
