import Link from 'next/link';
import { Plus } from 'lucide-react';

import { EmptyRow, SectionCard } from '@/components/customer-detail/section';
import type { ContactRow } from '@/lib/data/types';
import { contactName } from '@/lib/mentions';

/**
 * Contacts belonging to the customer.
 *
 * Each row links to the contact's own record (`/contacts/[id]`) and the card carries
 * the add button, which pre-attaches the customer, so contacts can be managed from the
 * account as well as from the contacts table.
 */
export function ContactsTab({ customerId, contacts }: { customerId: string; contacts: ContactRow[] }) {
  return (
    <SectionCard
      title="Contacts"
      count={contacts.length}
      action={
        <Link
          href={`/contacts/new?customer=${customerId}`}
          className="crm-record-primary inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition"
        >
          <Plus aria-hidden="true" size={13} strokeWidth={2.3} />
          Add contact
        </Link>
      }
    >
      <div className="border-b border-[#efe4d6] px-5 py-3">
        <p className="text-xs text-[#7d6c58]">
          Contacts belong to this customer and are edited on their own page.
        </p>
      </div>

      {contacts.length === 0 ? (
        <EmptyRow>No contacts recorded.</EmptyRow>
      ) : (
        <ul className="divide-y divide-[#f2e8db]">
          {contacts.map((contact) => (
            <li key={contact.id} className="crm-record-row px-5 py-4 text-sm">
              <Link
                href={`/contacts/${contact.id}`}
                className="font-medium text-[#2f2822] underline-offset-2 hover:text-[#5b4023] hover:underline"
              >
                {contactName(contact)}
              </Link>
              <p className="mt-1 flex flex-wrap gap-x-4 text-xs text-[#7d6c58]">
                {contact.email ? <span>{contact.email}</span> : null}
                {contact.phone ? <span>{contact.phone}</span> : null}
              </p>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

