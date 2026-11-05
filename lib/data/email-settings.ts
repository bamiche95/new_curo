/**
 * The Brevo connection: one row, write-only secrets, and a readiness verdict.
 *
 * Three rules shape this module:
 *
 * 1. **Secrets are never read back into a page.** The API key and the webhook token
 *    are encrypted on the way in (`lib/crypto/secret-box.ts`) and only ever leave the
 *    database through `getBrevoCredentials`, which the send pipeline calls on the
 *    server. The settings screen shows a `••••abcd` hint instead, so nothing sensitive
 *    can end up in a rendered page or a React payload.
 * 2. **An omitted secret means "unchanged".** The form posts empty fields to say
 *    "leave it alone", which is why saving the sender address never wipes the key.
 * 3. **Readiness is computed, not guessed.** `describeEmailReadiness` lists exactly
 *    what is missing, in the order an administrator should fix it, so the send button
 *    can explain itself instead of failing at Brevo with a 401.
 */
import 'server-only';

import { v4 as uuidv4 } from 'uuid';

import { verifySession } from '@/lib/auth/dal';
import { decryptSecret, encryptSecret, secretBoxReady, secretHint } from '@/lib/crypto/secret-box';
import { queryOne, run } from '@/lib/db';

/** Only one provider is implemented; the column exists so a second could be added. */
export const EMAIL_PROVIDER = 'brevo' as const;

/** What to do with an address that has no recorded consent decision. */
export type ConsentPolicy = 'opt_out' | 'opt_in';

export type EmailProviderSettings = {
  configured: boolean;
  apiKeyHint: string | null;
  senderName: string;
  senderEmail: string;
  replyTo: string | null;
  listFolderId: number | null;
  listRetentionDays: number;
  consentPolicy: ConsentPolicy;
  dailyLimit: number;
  webhookConfigured: boolean;
  webhookTokenHint: string | null;
  testRecipient: string | null;
  lastCheckedAt: Date | null;
  lastCheckStatus: string | null;
  lastCheckMessage: string | null;
  /** False when `EMAIL_SECRET_KEY` is missing or malformed: nothing can be stored. */
  canStoreSecrets: boolean;
};

export const EMAIL_SETTINGS_DEFAULTS: EmailProviderSettings = {
  configured: false,
  apiKeyHint: null,
  senderName: '',
  senderEmail: '',
  replyTo: null,
  listFolderId: null,
  listRetentionDays: 30,
  consentPolicy: 'opt_out',
  dailyLimit: 300,
  webhookConfigured: false,
  webhookTokenHint: null,
  testRecipient: null,
  lastCheckedAt: null,
  lastCheckStatus: null,
  lastCheckMessage: null,
  canStoreSecrets: false,
};

type RawConfig = {
  api_key_cipher: string | null;
  api_key_hint: string | null;
  sender_name: string;
  sender_email: string;
  reply_to_email: string | null;
  list_folder_id: number | null;
  list_retention_days: number;
  consent_policy: string;
  daily_limit: number;
  webhook_token_cipher: string | null;
  webhook_token_hint: string | null;
  test_recipient: string | null;
  last_checked_at: Date | null;
  last_check_status: string | null;
  last_check_message: string | null;
};

const CONFIG_SELECT = `SELECT api_key_cipher, api_key_hint, sender_name, sender_email, reply_to_email,
       list_folder_id, list_retention_days, consent_policy, daily_limit,
       webhook_token_cipher, webhook_token_hint, test_recipient,
       last_checked_at, last_check_status, last_check_message
  FROM email_provider_configs
 WHERE provider = ?`;

function toSettings(row: RawConfig | undefined): EmailProviderSettings {
  if (!row) {
    return { ...EMAIL_SETTINGS_DEFAULTS, canStoreSecrets: secretBoxReady() };
  }

  return {
    configured: Boolean(row.api_key_cipher),
    apiKeyHint: row.api_key_hint,
    senderName: row.sender_name ?? '',
    senderEmail: row.sender_email ?? '',
    replyTo: row.reply_to_email,
    listFolderId: row.list_folder_id === null ? null : Number(row.list_folder_id),
    listRetentionDays: Number(row.list_retention_days),
    consentPolicy: row.consent_policy === 'opt_in' ? 'opt_in' : 'opt_out',
    dailyLimit: Number(row.daily_limit),
    webhookConfigured: Boolean(row.webhook_token_cipher),
    webhookTokenHint: row.webhook_token_hint,
    testRecipient: row.test_recipient,
    lastCheckedAt: row.last_checked_at,
    lastCheckStatus: row.last_check_status,
    lastCheckMessage: row.last_check_message,
    canStoreSecrets: secretBoxReady(),
  };
}

/** The saved connection, or the defaults when nothing has been saved yet. */
export async function getEmailProviderSettings(): Promise<EmailProviderSettings> {
  await verifySession();
  const row = await queryOne<RawConfig>(CONFIG_SELECT, [EMAIL_PROVIDER]);
  return toSettings(row);
}

/** The same read without a session — for the send pipeline and the health check. */
export async function loadEmailProviderSettings(): Promise<EmailProviderSettings> {
  const row = await queryOne<RawConfig>(CONFIG_SELECT, [EMAIL_PROVIDER]);
  return toSettings(row);
}

export type BrevoCredentials = {
  apiKey: string;
  webhookToken: string | null;
  senderName: string;
  senderEmail: string;
  replyTo: string | null;
  listFolderId: number | null;
  listRetentionDays: number;
  consentPolicy: ConsentPolicy;
};

/**
 * The decrypted credentials, for the server-side send path only.
 *
 * Throws with a message an administrator can act on: a missing key is a
 * configuration problem to be explained, not an exception to log and forget.
 */
export async function getBrevoCredentials(): Promise<BrevoCredentials> {
  const row = await queryOne<{
    api_key_cipher: string | null;
    webhook_token_cipher: string | null;
    sender_name: string;
    sender_email: string;
    reply_to_email: string | null;
    list_folder_id: number | null;
    list_retention_days: number;
    consent_policy: string;
  }>(
    `SELECT api_key_cipher, webhook_token_cipher, sender_name, sender_email, reply_to_email,
            list_folder_id, list_retention_days, consent_policy
       FROM email_provider_configs
      WHERE provider = ?`,
    [EMAIL_PROVIDER]
  );

  if (!row?.api_key_cipher) {
    throw new Error('No Brevo API key is saved. Add one in Settings, Email and campaigns.');
  }

  return {
    apiKey: decryptSecret(row.api_key_cipher),
    webhookToken: row.webhook_token_cipher ? decryptSecret(row.webhook_token_cipher) : null,
    senderName: row.sender_name ?? '',
    senderEmail: row.sender_email ?? '',
    replyTo: row.reply_to_email,
    listFolderId: row.list_folder_id === null ? null : Number(row.list_folder_id),
    listRetentionDays: Number(row.list_retention_days),
    consentPolicy: row.consent_policy === 'opt_in' ? 'opt_in' : 'opt_out',
  };
}

/** The webhook token alone, for the route that authenticates Brevo's callbacks. */
export async function getWebhookToken(): Promise<string | null> {
  const row = await queryOne<{ webhook_token_cipher: string | null }>(
    'SELECT webhook_token_cipher FROM email_provider_configs WHERE provider = ?',
    [EMAIL_PROVIDER]
  );
  if (!row?.webhook_token_cipher) return null;
  try {
    return decryptSecret(row.webhook_token_cipher);
  } catch {
    // A token that cannot be decrypted cannot authenticate anything: refuse every
    // callback rather than accept them unauthenticated.
    return null;
  }
}

/**
 * Stores a webhook token generated by the registration action.
 *
 * Write-only, exactly like the token field on the form: the value is encrypted here and
 * only its last four characters are ever read back. Kept apart from
 * `saveEmailProviderSettings` so registering a webhook neither has to resend the whole
 * form nor can clear anything the form owns.
 */
export async function setWebhookToken(token: string): Promise<void> {
  const user = await verifySession();
  if (!user.isAdmin) throw new Error('Only an administrator can change the webhook token.');

  if (!secretBoxReady()) {
    throw new Error(
      'EMAIL_SECRET_KEY is missing or invalid, so the webhook token cannot be encrypted. Run "npm run email:gen-key" and add the value to .env.'
    );
  }

  const now = new Date();
  const updated = await run(
    `UPDATE email_provider_configs
        SET webhook_token_cipher = ?, webhook_token_hint = ?, updated_at = ?
      WHERE provider = ?`,
    [encryptSecret(token), secretHint(token), now, EMAIL_PROVIDER]
  );

  if (updated.affectedRows > 0) return;

  // No row yet: the token is the first thing saved, so the row is created with the same
  // defaults an untouched form would have had.
  await run(
    `INSERT INTO email_provider_configs
       (id, provider, webhook_token_cipher, webhook_token_hint,
        list_retention_days, consent_policy, daily_limit, updated_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, 30, 'opt_out', 300, ?, ?, ?)`,
    [uuidv4(), EMAIL_PROVIDER, encryptSecret(token), secretHint(token), user.id, now, now]
  );
}

/**
 * The id Brevo gave the webhook this CRM registered, or `null` when none is recorded.
 *
 * The id is the only handle there is: `GET /v3/webhooks` answers `400 document_not_found`
 * on this account, so the CRM cannot ask which webhooks exist — only about the one it
 * created itself.
 */
export async function getWebhookId(): Promise<number | null> {
  const row = await queryOne<{ webhook_id: number | null }>(
    'SELECT webhook_id FROM email_provider_configs WHERE provider = ?',
    [EMAIL_PROVIDER]
  );
  if (!row?.webhook_id) return null;
  return Number(row.webhook_id);
}

/**
 * Records which webhook Brevo created, so registering again updates that one.
 *
 * Called only from the admin-checked registration action, after `setWebhookToken` has
 * made sure the row exists.
 */
export async function setWebhookId(webhookId: number): Promise<void> {
  await run(
    'UPDATE email_provider_configs SET webhook_id = ?, updated_at = ? WHERE provider = ?',
    [webhookId, new Date(), EMAIL_PROVIDER]
  );
}

export type SaveEmailSettingsInput = {
  apiKey?: string;
  webhookToken?: string;
  senderName: string;
  senderEmail: string;
  replyTo?: string;
  listFolderId?: string;
  listRetentionDays?: string;
  consentPolicy: string;
  dailyLimit?: string;
  testRecipient?: string;
};

export type SaveEmailSettingsResult = { ok: true } | { ok: false; error: string };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function boundedInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const value = Number(String(raw ?? '').trim());
  if (!Number.isInteger(value) || value < min || value > max) return fallback;
  return value;
}

/**
 * Saves the connection. Administrators only, re-checked here rather than trusted from
 * the page: a Server Action is reachable by a direct POST.
 */
export async function saveEmailProviderSettings(
  input: SaveEmailSettingsInput
): Promise<SaveEmailSettingsResult> {
  const user = await verifySession();
  if (!user.isAdmin) {
    return { ok: false, error: 'Only an administrator can change the email connection.' };
  }

  const senderName = input.senderName.trim();
  const senderEmail = input.senderEmail.trim().toLowerCase();
  const replyTo = (input.replyTo ?? '').trim().toLowerCase();

  if (!senderName) return { ok: false, error: 'A sender name is required.' };
  if (senderName.length > 150) {
    return { ok: false, error: 'The sender name is limited to 150 characters.' };
  }
  if (!EMAIL_PATTERN.test(senderEmail)) {
    return { ok: false, error: 'A valid sender email address is required.' };
  }
  if (replyTo && !EMAIL_PATTERN.test(replyTo)) {
    return { ok: false, error: 'The reply-to address is not a valid email address.' };
  }

  const apiKey = (input.apiKey ?? '').trim();
  const webhookToken = (input.webhookToken ?? '').trim();
  const consentPolicy = input.consentPolicy === 'opt_in' ? 'opt_in' : 'opt_out';
  const listRetentionDays = boundedInt(input.listRetentionDays, 30, 1, 365);
  const dailyLimit = boundedInt(input.dailyLimit, 300, 1, 100_000);
  const folderRaw = (input.listFolderId ?? '').trim();
  const folderId = folderRaw === '' ? 0 : boundedInt(folderRaw, 0, 1, 2_147_483_647);
  const listFolderId = folderId === 0 ? null : folderId;
  const testRecipient = (input.testRecipient ?? '').trim().toLowerCase() || null;

  if (testRecipient && !EMAIL_PATTERN.test(testRecipient)) {
    return { ok: false, error: 'The test recipient is not a valid email address.' };
  }

  // Storing a new secret needs the key; changing anything else does not.
  if ((apiKey || webhookToken) && !secretBoxReady()) {
    return {
      ok: false,
      error:
        'EMAIL_SECRET_KEY is missing or invalid, so credentials cannot be encrypted. Run "npm run email:gen-key" and add the value to .env.',
    };
  }

  const existing = await queryOne<{ id: string }>(
    'SELECT id FROM email_provider_configs WHERE provider = ?',
    [EMAIL_PROVIDER]
  );
  const now = new Date();

  if (!existing) {
    await run(
      `INSERT INTO email_provider_configs
         (id, provider, api_key_cipher, api_key_hint, sender_name, sender_email, reply_to_email,
          list_folder_id, list_retention_days, consent_policy, daily_limit,
          webhook_token_cipher, webhook_token_hint, test_recipient, updated_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        uuidv4(),
        EMAIL_PROVIDER,
        apiKey ? encryptSecret(apiKey) : null,
        apiKey ? secretHint(apiKey) : null,
        senderName,
        senderEmail,
        replyTo || null,
        listFolderId,
        listRetentionDays,
        consentPolicy,
        dailyLimit,
        webhookToken ? encryptSecret(webhookToken) : null,
        webhookToken ? secretHint(webhookToken) : null,
        testRecipient,
        user.id,
        now,
        now,
      ]
    );
    return { ok: true };
  }

  // Only the columns the form actually changed are written, so a secret is never
  // overwritten with an empty string just because the field was left blank.
  const assignments = [
    'sender_name = ?',
    'sender_email = ?',
    'reply_to_email = ?',
    'list_folder_id = ?',
    'list_retention_days = ?',
    'consent_policy = ?',
    'daily_limit = ?',
    'test_recipient = ?',
    'updated_by = ?',
    'updated_at = ?',
  ];
  const params: (string | number | Date | null)[] = [
    senderName,
    senderEmail,
    replyTo || null,
    listFolderId,
    listRetentionDays,
    consentPolicy,
    dailyLimit,
    testRecipient,
    user.id,
    now,
  ];

  if (apiKey) {
    assignments.push('api_key_cipher = ?', 'api_key_hint = ?');
    params.push(encryptSecret(apiKey), secretHint(apiKey));
  }
  if (webhookToken) {
    assignments.push('webhook_token_cipher = ?', 'webhook_token_hint = ?');
    params.push(encryptSecret(webhookToken), secretHint(webhookToken));
  }

  params.push(EMAIL_PROVIDER);
  await run(`UPDATE email_provider_configs SET ${assignments.join(', ')} WHERE provider = ?`, params);

  return { ok: true };
}



/** Remembers the last health check, so the screen can show it without re-running it. */
export async function recordProviderCheck(input: {
  status: 'ok' | 'error';
  message: string;
}): Promise<void> {
  await run(
    `UPDATE email_provider_configs
        SET last_checked_at = ?, last_check_status = ?, last_check_message = ?
      WHERE provider = ?`,
    [new Date(), input.status, input.message.slice(0, 500), EMAIL_PROVIDER]
  );
}

/** Stores the folder the campaign lists are filed under (created on the first check). */
export async function setListFolderId(folderId: number): Promise<void> {
  await run(
    'UPDATE email_provider_configs SET list_folder_id = ?, updated_at = ? WHERE provider = ?',
    [folderId, new Date(), EMAIL_PROVIDER]
  );
}

export type EmailReadiness = {
  ready: boolean;
  /** Everything that must be fixed, in the order it should be fixed. */
  blockers: string[];
};

/**
 * What is missing before a campaign can be sent.
 *
 * Ordered deliberately: the secret key first (nothing can be stored without it),
 * then the API key, then the sender, then the folder the lists go in. A send button
 * disabled with a reason beats a Brevo error message nobody can act on.
 */
export async function describeEmailReadiness(): Promise<EmailReadiness> {
  const settings = await loadEmailProviderSettings();
  const blockers: string[] = [];

  if (!settings.canStoreSecrets) {
    blockers.push('EMAIL_SECRET_KEY is missing or invalid, so no credential can be stored.');
  }
  if (!settings.configured) blockers.push('No Brevo API key has been saved.');
  if (!settings.senderEmail) blockers.push('No verified sender address has been saved.');
  if (settings.listFolderId === null) {
    blockers.push('Run the connection check to create the campaign list folder.');
  }

  return { ready: blockers.length === 0, blockers };
}
