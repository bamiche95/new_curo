'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { getCurrentUser } from '@/lib/auth/dal';
import { deleteSavedReport, getReportCustomFields, makeDefaultSavedReport, saveSavedReport } from '@/lib/data/reports';
import { parseReportQuery, queryHref, type ReportQueryState } from '@/lib/report-query';

export type ReportActionState = {
  error?: string;
  success?: string;
};

/** FormData keeps repeated keys, so collect them back into the report's shape. */
function formDataToParams(formData: FormData): Record<string, string[]> {
  const params: Record<string, string[]> = {};
  for (const [key, value] of formData.entries()) {
    if (typeof value !== 'string') continue;
    (params[key] ??= []).push(value);
  }
  return params;
}

/**
 * The report the form was rendered for.
 *
 * The builder writes the current report into hidden fields (the same query string the
 * URL carries), so saving, deleting or starring a report acts on exactly what the
 * reader was looking at — not on a half-empty state.
 */
async function stateFromForm(formData: FormData): Promise<ReportQueryState> {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  // The hidden fields carry the report's own columns, custom ones included.
  const extras = await getReportCustomFields();
  return parseReportQuery(formDataToParams(formData), { isAdmin: user.isAdmin, extras });
}

export async function saveReportAction(
  previousState: ReportActionState,
  formData: FormData
): Promise<ReportActionState> {
  const name = String(formData.get('reportName') ?? '').trim();
  const reportId = String(formData.get('reportId') ?? '') || null;

  if (!name) return { error: 'Give the report a name before saving.' };

  const state = await stateFromForm(formData);

  try {
    const savedId = await saveSavedReport({ id: reportId, name, state });
    revalidatePath('/reports');
    redirect(queryHref({ ...state, reportId: savedId, page: 1 }));
  } catch (error) {
    // `redirect` throws a control-flow exception, so only real errors land here.
    if (error && typeof error === 'object' && 'digest' in error) throw error;
    console.error('[reports] save failed', error);
    return { error: error instanceof Error ? error.message : 'Could not save the report.' };
  }
}

export async function deleteReportAction(formData: FormData): Promise<void> {
  const reportId = String(formData.get('reportId') ?? '');
  const state = await stateFromForm(formData);

  if (reportId) {
    await deleteSavedReport(reportId);
    revalidatePath('/reports');
  }

  // The report is gone, so the URL has to stop naming it — everything else the reader
  // had chosen stays exactly where it was.
  redirect(queryHref({ ...state, reportId: null, page: 1 }));
}

export async function makeDefaultReportAction(formData: FormData): Promise<void> {
  const reportId = String(formData.get('reportId') ?? '');
  const state = await stateFromForm(formData);

  if (reportId) {
    await makeDefaultSavedReport(reportId);
    revalidatePath('/reports');
  }

  redirect(queryHref({ ...state, reportId: reportId || null, page: 1 }));
}
