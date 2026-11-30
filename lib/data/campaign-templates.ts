/**
 * Campaign templates: the words, kept apart from the audience.
 *
 * A campaign is a mailing — content *and* a report, a status and a history of delivery
 * events. A template is only the content: the subject, the preheader, the body and the
 * plain-text wording. Keeping them in separate tables means a template can be saved,
 * revised and reused without ever looking like a send that is going somewhere, and a
 * campaign keeps the text it actually left with even after the template has moved on.
 *
 * Templates are shared. Every signed-in user may read the list, because the composer's
 * picker shows it to whoever is writing a campaign; only an administrator may create,
 * edit or remove one — the same rule campaigns already follow, re-checked here because
 * a Server Action is a public endpoint.
 */
import 'server-only';

import { v4 as uuidv4 } from 'uuid';

import { verifySession } from '@/lib/auth/dal';
import { queryOne, queryRows, run } from '@/lib/db';

/** A template as the list and the composer's picker read it. */
export type CampaignTemplate = {
  id: string;
  name: string;
  subject: string;
  preheader: string | null;
  htmlBody: string;
  textBody: string | null;
  createdByName: string | null;
  createdAt: Date;
  updatedAt: Date;
};

/** What the form sends: no id, no author — those belong to the row, not the author's words. */
export type CampaignTemplateInput = {
  name: string;
  subject: string;
  preheader?: string;
  htmlBody: string;
  textBody?: string;
};

export type CampaignTemplateWriteResult =
  | { ok: true; id: string; name: string }
  | { ok: false; error: string; field?: string };

type RawTemplate = {
  id: string;
  name: string;
  subject: string;
  preheader: string | null;
  html_body: string;
  text_body: string | null;
  created_at: Date;
  updated_at: Date;
  created_by_name: string | null;
};

const TEMPLATE_COLUMNS = `t.id, t.name, t.subject, t.preheader, t.html_body, t.text_body,
       t.created_at, t.updated_at, u.name AS created_by_name`;

const TEMPLATE_FROM = `FROM email_campaign_templates t
    LEFT JOIN users u ON u.id = t.created_by`;

/** The same limits `readContent` enforces for a campaign, so the two cannot disagree. */
const NAME_MAX_LENGTH = 150;
const SUBJECT_MAX_LENGTH = 200;
const PREHEADER_MAX_LENGTH = 200;
const HTML_MAX_LENGTH = 300_000;

function toTemplate(row: RawTemplate): CampaignTemplate {
  return {
    id: row.id,
    name: row.name,
    subject: row.subject,
    preheader: row.preheader,
    htmlBody: row.html_body,
    textBody: row.text_body,
    createdByName: row.created_by_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Every template, alphabetically.
 *
 * There are a handful of these, not a page of them, so the whole list is read at once:
 * the picker needs every name, and the templates screen shows them all in one table.
 */
export async function listCampaignTemplates(): Promise<CampaignTemplate[]> {
  await verifySession();

  const rows = await queryRows<RawTemplate>(
    `SELECT ${TEMPLATE_COLUMNS}
       ${TEMPLATE_FROM}
      ORDER BY t.name ASC, t.id ASC`
  );

  return rows.map(toTemplate);
}

/** One template in full, or `null` when it has been removed. */
export async function getCampaignTemplate(id: string): Promise<CampaignTemplate | null> {
  await verifySession();

  const row = await queryOne<RawTemplate>(
    `SELECT ${TEMPLATE_COLUMNS}
       ${TEMPLATE_FROM}
      WHERE t.id = ?
      LIMIT 1`,
    [id]
  );

  return row ? toTemplate(row) : null;
}

/** Who may write a template. Hidden in the UI, enforced here. */
async function requireAuthor(): Promise<{ ok: true; userId: string } | { ok: false; error: string }> {
  const user = await verifySession();
  if (!user.isAdmin) {
    return { ok: false, error: 'Only an administrator can manage campaign templates.' };
  }
  return { ok: true, userId: user.id };
}

/** Shape checks shared by create and edit, so the two cannot drift apart. */
function readTemplate(
  input: CampaignTemplateInput
): { ok: true; value: CampaignTemplateInput } | { ok: false; error: string; field: string } {
  const name = String(input?.name ?? '').trim();
  const subject = String(input?.subject ?? '').trim();
  const preheader = String(input?.preheader ?? '').trim();
  const htmlBody = String(input?.htmlBody ?? '');
  const textBody = String(input?.textBody ?? '').trim();

  if (name === '') return { ok: false, error: 'Give the template a name.', field: 'name' };
  if (name.length > NAME_MAX_LENGTH) {
    return {
      ok: false,
      error: `Template names are at most ${NAME_MAX_LENGTH} characters.`,
      field: 'name',
    };
  }
  if (subject === '') return { ok: false, error: 'A subject line is required.', field: 'subject' };
  if (subject.length > SUBJECT_MAX_LENGTH) {
    return {
      ok: false,
      error: `Subject lines are at most ${SUBJECT_MAX_LENGTH} characters.`,
      field: 'subject',
    };
  }
  if (preheader.length > PREHEADER_MAX_LENGTH) {
    return {
      ok: false,
      error: `Preheaders are at most ${PREHEADER_MAX_LENGTH} characters.`,
      field: 'preheader',
    };
  }
  if (htmlBody.trim() === '') {
    return { ok: false, error: 'The email body cannot be empty.', field: 'htmlBody' };
  }
  if (htmlBody.length > HTML_MAX_LENGTH) {
    return { ok: false, error: 'That email body is too large to store.', field: 'htmlBody' };
  }

  return {
    ok: true,
    value: {
      name,
      subject,
      preheader: preheader || undefined,
      htmlBody,
      textBody: textBody || undefined,
    },
  };
}

/** The name column is UNIQUE, so a clash has to read as a form error, not a crash. */
function isDuplicateEntry(error: unknown): boolean {
  return Boolean(
    error && typeof error === 'object' && (error as { code?: string }).code === 'ER_DUP_ENTRY'
  );
}

/** Stores a new template. Administrators only. */
export async function createCampaignTemplate(
  input: CampaignTemplateInput
): Promise<CampaignTemplateWriteResult> {
  const author = await requireAuthor();
  if (!author.ok) return author;

  const template = readTemplate(input);
  if (!template.ok) return template;

  const id = uuidv4();
  const now = new Date();

  try {
    await run(
      `INSERT INTO email_campaign_templates
         (id, name, subject, preheader, html_body, text_body, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        template.value.name,
        template.value.subject,
        template.value.preheader ?? null,
        template.value.htmlBody,
        template.value.textBody ?? null,
        author.userId,
        now,
        now,
      ]
    );
  } catch (error) {
    if (isDuplicateEntry(error)) {
      return {
        ok: false,
        error: `There is already a template called "${template.value.name}".`,
        field: 'name',
      };
    }
    console.error('[campaign-templates] create failed', error);
    return { ok: false, error: 'Could not save that template. Please try again.' };
  }

  return { ok: true, id, name: template.value.name };
}

/**
 * Saves a template in place.
 *
 * Campaigns composed from it are untouched: a campaign keeps its own copy of the
 * content, so revising a template never rewrites a mail that has already gone out.
 */
export async function updateCampaignTemplate(
  id: string,
  input: CampaignTemplateInput
): Promise<CampaignTemplateWriteResult> {
  const author = await requireAuthor();
  if (!author.ok) return author;
  if (!id) return { ok: false, error: 'Missing template.' };

  const template = readTemplate(input);
  if (!template.ok) return template;

  const existing = await queryOne<{ id: string }>(
    'SELECT id FROM email_campaign_templates WHERE id = ? LIMIT 1',
    [id]
  );
  if (!existing) return { ok: false, error: 'That template no longer exists.' };

  try {
    await run(
      `UPDATE email_campaign_templates
          SET name = ?, subject = ?, preheader = ?, html_body = ?, text_body = ?, updated_at = ?
        WHERE id = ?`,
      [
        template.value.name,
        template.value.subject,
        template.value.preheader ?? null,
        template.value.htmlBody,
        template.value.textBody ?? null,
        new Date(),
        id,
      ]
    );
  } catch (error) {
    if (isDuplicateEntry(error)) {
      return {
        ok: false,
        error: `There is already a template called "${template.value.name}".`,
        field: 'name',
      };
    }
    console.error('[campaign-templates] update failed', error);
    return { ok: false, error: 'Could not save that template. Please try again.' };
  }

  return { ok: true, id, name: template.value.name };
}

/** Removes a template. Nothing else references it: campaigns keep their own copy. */
export async function deleteCampaignTemplate(
  id: string
): Promise<{ ok: true; name: string } | { ok: false; error: string }> {
  const author = await requireAuthor();
  if (!author.ok) return author;

  const existing = await queryOne<{ name: string }>(
    'SELECT name FROM email_campaign_templates WHERE id = ? LIMIT 1',
    [id]
  );
  if (!existing) return { ok: false, error: 'That template no longer exists.' };

  await run('DELETE FROM email_campaign_templates WHERE id = ?', [id]);

  return { ok: true, name: existing.name };
}
