'use client';

import { useState } from 'react';

import { CampaignContentDialog } from '@/components/campaign-content-dialog';
import { CampaignTemplateDeleteDialog } from '@/components/campaign-template-delete-dialog';
import { CampaignTemplateEditDialog } from '@/components/campaign-template-edit-dialog';
import type { CampaignTemplate } from '@/lib/data/campaign-templates';
import { formatDateTime } from '@/lib/format';

const cellClasses = 'px-4 py-3 align-top text-zinc-600 dark:text-zinc-400';
const headClasses = 'px-4 py-2 font-medium';
const headRightClasses = 'px-4 py-2 text-right font-medium';

/**
 * The saved templates, and the one place they are managed.
 *
 * Everyone may read this screen, because everyone who composes a campaign picks from the
 * same list; `canManage` (the admin flag) decides whether Edit and Delete are drawn at
 * all. The actions re-check the flag in the data layer, so hiding them is a convenience
 * and never the security boundary. Previewing is not gated: seeing what a template looks
 * like is how a composer decides whether to use it.
 */
export function CampaignTemplatesTable({
  templates,
  canManage,
  origin,
}: {
  templates: CampaignTemplate[];
  canManage: boolean;
  /** This application's origin, so the previewed footer's link points somewhere real. */
  origin: string;
}) {
  /** One line saying what just happened, so the table answers the click that changed it. */
  const [notice, setNotice] = useState<string | null>(null);

  if (templates.length === 0) {
    return (
      <p className="px-4 py-10 text-center text-sm text-zinc-500 dark:text-zinc-400">
        No templates yet.{' '}
        {canManage ? (
          <>
            Save one with the{' '}
            <span className="font-medium text-zinc-700 dark:text-zinc-300">New template</span> button
            above, or from the composer when a mail is worth keeping.
          </>
        ) : (
          'An administrator can save one, and it will appear here and in the composer.'
        )}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {notice ? (
        <p role="status" className="px-4 text-xs text-green-700 dark:text-green-400">
          {notice}
        </p>
      ) : null}

      <div className="overflow-x-auto">
        <table className="crm-data-table w-full border-collapse text-left text-sm">
          <thead className="text-xs uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
            <tr className="border-b border-zinc-200 dark:border-zinc-800">
              <th scope="col" className={headClasses}>
                Template
              </th>
              <th scope="col" className={headClasses}>
                Last saved
              </th>
              <th scope="col" className={headClasses}>
                Author
              </th>
              <th scope="col" className={headRightClasses}>
                Actions
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {templates.map((template) => (
              <tr key={template.id}>
                <td className="px-4 py-3">
                  <span className="font-medium text-zinc-900 dark:text-zinc-50">{template.name}</span>
                  <p className="mt-0.5 max-w-md truncate text-xs text-zinc-500 dark:text-zinc-400">
                    {template.subject}
                  </p>
                  {template.preheader ? (
                    <p className="max-w-md truncate text-xs text-zinc-400 dark:text-zinc-500">
                      {template.preheader}
                    </p>
                  ) : null}
                </td>
                <td className={`${cellClasses} whitespace-nowrap`}>
                  {formatDateTime(template.updatedAt)}
                </td>
                <td className={cellClasses}>{template.createdByName ?? '—'}</td>
                <td className={`${cellClasses} text-right`}>
                  <div className="flex flex-wrap justify-end gap-2">
                    <CampaignContentDialog
                      label="Preview"
                      subject={template.subject}
                      preheader={template.preheader}
                      bodyHtml={template.htmlBody}
                      textBody={template.textBody}
                      baseUrl={origin}
                    />
                    {canManage ? (
                      <>
                        <CampaignTemplateEditDialog
                          template={template}
                          onSaved={(text) => setNotice(text)}
                        />
                        <CampaignTemplateDeleteDialog
                          template={template}
                          onDeleted={(text) => setNotice(text)}
                        />
                      </>
                    ) : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
