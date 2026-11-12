'use client';

import { useCallback, useState, useTransition } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';

import { Dialog } from '@/components/dialog';
import { CustomFieldForm } from '@/components/custom-field-form';
import { deleteCustomFieldAction, setCustomFieldActiveAction } from '@/lib/custom-field-actions';
import {
  CUSTOM_FIELD_ENTITY_LABELS,
  CUSTOM_FIELD_ENTITIES,
  CUSTOM_FIELD_TYPE_LABELS,
  type CustomFieldDefinition,
  type CustomFieldEntity,
} from '@/lib/custom-fields';

const buttonClasses =
  'crm-secondary-button inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition';
const primaryClasses =
  'crm-primary-button inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition';
const badgeClasses =
  'rounded-full border border-zinc-200 px-2 py-0.5 text-[11px] font-medium text-zinc-600 dark:border-zinc-700 dark:text-zinc-300';

function Rules({ field }: { field: CustomFieldDefinition }) {
  return (
    <span className="flex flex-wrap gap-1.5">
      {field.isRequired ? <span className={badgeClasses}>Required</span> : null}
      {field.showInList ? <span className={badgeClasses}>Column</span> : null}
      {!field.isActive ? (
        <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
          Switched off
        </span>
      ) : null}
      {field.options.length > 0 ? (
        <span className={badgeClasses}>
          {field.options.filter((option) => option.isActive).length} choices
        </span>
      ) : null}
    </span>
  );
}

/**
 * The custom-field list: one panel per entity, with the add/edit/switch-off/remove
 * controls.
 *
 * The page is administrator-only (`verifyAdminPage()`), and every action re-checks the
 * session in the data layer, so a hand-made POST gets the same answer as the UI: no.
 * Editing happens in a dialog because a definition is a handful of fields, and a full
 * route would be a page nobody bookmarked.
 */
export function CustomFieldManager({ rows }: { rows: CustomFieldDefinition[] }) {
  /** The entity a new field starts on; `null` while the create dialog is closed. */
  const [creating, setCreating] = useState<CustomFieldEntity | null>(null);
  const [editing, setEditing] = useState<CustomFieldDefinition | null>(null);
  const [deleting, setDeleting] = useState<CustomFieldDefinition | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const closeDialogs = useCallback(() => {
    setCreating(null);
    setEditing(null);
    setDeleting(null);
    setConfirmError(null);
  }, []);

  const toggle = (field: CustomFieldDefinition) => {
    setRowError(null);
    setBusyId(field.id);
    startTransition(async () => {
      const result = await setCustomFieldActiveAction({ id: field.id, isActive: !field.isActive });
      if (!result.ok) setRowError(result.error);
      setBusyId(null);
    });
  };

  const remove = () => {
    if (!deleting) return;
    setConfirmError(null);
    startTransition(async () => {
      const result = await deleteCustomFieldAction({ id: deleting.id });
      if (!result.ok) {
        setConfirmError(result.error);
        return;
      }
      closeDialogs();
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          {rows.length === 0
            ? 'No fields yet. Add the first one and it appears on the form straight away.'
            : `${rows.length} field${rows.length === 1 ? '' : 's'} defined.`}
        </p>
        <button type="button" onClick={() => setCreating('customer')} className={primaryClasses}>
          <Plus aria-hidden="true" size={16} strokeWidth={2.2} />
          New field
        </button>
      </div>

      {rowError ? (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300"
        >
          {rowError}
        </p>
      ) : null}

      {CUSTOM_FIELD_ENTITIES.map((entity) => {
        const fields = rows.filter((field) => field.entity === entity);

        return (
          <section key={entity} className="crm-panel rounded-xl border">
            <div className="crm-section-heading flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3">
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
                {CUSTOM_FIELD_ENTITY_LABELS[entity]}{' '}
                <span className="font-normal text-zinc-500 dark:text-zinc-400">({fields.length})</span>
              </h2>
              <button type="button" onClick={() => setCreating(entity)} className={buttonClasses}>
                <Plus aria-hidden="true" size={14} />
                Add field
              </button>
            </div>

            {fields.length === 0 ? (
              <p className="px-5 py-6 text-sm text-zinc-500 dark:text-zinc-400">
                No fields on {CUSTOM_FIELD_ENTITY_LABELS[entity].toLowerCase()} yet.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[40rem] text-left text-sm">
                  <thead className="border-b border-zinc-200 text-xs uppercase tracking-wide text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                    <tr>
                      <th className="px-5 py-2 font-medium">Field</th>
                      <th className="px-3 py-2 font-medium">Type</th>
                      <th className="px-3 py-2 font-medium">Rules</th>
                      <th className="px-5 py-2 text-right font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {fields.map((field) => (
                      <tr key={field.id} className={field.isActive ? '' : 'bg-zinc-50 dark:bg-zinc-900/40'}>
                        <td className="px-5 py-3">
                          <p className="font-medium text-zinc-900 dark:text-zinc-50">{field.label}</p>
                          <p className="font-mono text-xs text-zinc-500 dark:text-zinc-400">cf_{field.key}</p>
                          {field.section ? (
                            <p className="text-xs text-zinc-500 dark:text-zinc-400">in “{field.section}”</p>
                          ) : null}
                        </td>
                        <td className="px-3 py-3 text-zinc-700 dark:text-zinc-300">
                          {CUSTOM_FIELD_TYPE_LABELS[field.type]}
                        </td>
                        <td className="px-3 py-3">
                          <Rules field={field} />
                        </td>
                        <td className="px-5 py-3">
                          <div className="flex flex-wrap items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => toggle(field)}
                              disabled={pending && busyId === field.id}
                              className={`${buttonClasses} disabled:opacity-50`}
                            >
                              {field.isActive ? 'Switch off' : 'Switch on'}
                            </button>
                            <button type="button" onClick={() => setEditing(field)} className={buttonClasses}>
                              <Pencil aria-hidden="true" size={14} />
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmError(null);
                                setDeleting(field);
                              }}
                              className={`${buttonClasses} text-red-700 dark:text-red-300`}
                            >
                              <Trash2 aria-hidden="true" size={14} />
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        );
      })}

      {creating ? (
        <Dialog
          title={`New ${CUSTOM_FIELD_ENTITY_LABELS[creating].toLowerCase().replace(/s$/, '')} field`}
          description="It appears on the form straight away, and on the table if you offer it as a column."
          onClose={closeDialogs}
          width="lg"
        >
          <CustomFieldForm
            mode="create"
            defaultEntity={creating}
            onSuccess={closeDialogs}
            onCancel={closeDialogs}
          />
        </Dialog>
      ) : null}

      {editing ? (
        <Dialog
          title={`Edit ${editing.label}`}
          description="The key and entity stay put; the name, rules and choices can change."
          onClose={closeDialogs}
          width="lg"
        >
          <CustomFieldForm
            key={editing.id}
            mode="edit"
            field={editing}
            onSuccess={closeDialogs}
            onCancel={closeDialogs}
          />
        </Dialog>
      ) : null}

      {deleting ? (
        <Dialog title={`Delete ${deleting.label}?`} description="This cannot be undone." onClose={closeDialogs}>
          <div className="space-y-4">
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              The field, its choices and every value recorded against it are removed for good. Switching it off
              instead keeps the data and simply hides the field.
            </p>
            {confirmError ? (
              <p role="alert" className="text-sm text-red-700 dark:text-red-300">
                {confirmError}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={remove}
                disabled={pending}
                className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Trash2 aria-hidden="true" size={15} />
                {pending ? 'Deleting…' : 'Delete field'}
              </button>
              <button type="button" onClick={closeDialogs} className={buttonClasses}>
                Cancel
              </button>
            </div>
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}