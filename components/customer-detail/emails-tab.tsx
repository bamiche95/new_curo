import { EmptyRow, Pager, SectionCard } from '@/components/customer-detail/section';
import { MailExchangeList } from '@/components/mail/mail-exchange-list';
import type { MailExchangePage } from '@/lib/data/mail-links';
import { withFrom } from '@/lib/return-to';

/**
 * The customer's Emails tab: everything the mirror has exchanged with them, newest first.
 *
 * It is the mirror's answer, not the mail server's — which is what makes it fast enough to sit on
 * a record that also lists quotes, jobs and documents. Two things fill it: the sync, which links
 * every envelope whose from/to/cc names one of this customer's contacts, and a quote sent from
 * this application, which is filed here the moment it leaves (`lib/quote-mail-actions`).
 *
 * A message deleted from /mail is gone from here too, because the data layer applies the same
 * retention rule: a customer's history should not show a message somebody threw away.
 */
export function EmailsTab({
  customerId,
  emails,
  from = '',
}: {
  customerId: string;
  emails: MailExchangePage;
  from?: string;
}) {
  return (
    <SectionCard title="Emails" count={emails.total}>
      <div className="border-b border-zinc-200 px-5 py-3 dark:border-zinc-800">
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          Mail exchanged with this customer, mirrored from the mailboxes this CRM syncs. A quote
          emailed from its record is filed here straight away.
        </p>
      </div>

      {emails.rows.length === 0 ? (
        <EmptyRow>
          No mail with this customer has been mirrored yet. Mail appears here once the mailbox it
          was sent from or to has synced.
        </EmptyRow>
      ) : (
        <MailExchangeList rows={emails.rows} />
      )}

      <Pager
        page={emails.page}
        pageCount={emails.pageCount}
        hrefFor={(page) => withFrom(`/customers/${customerId}?tab=emails&page=${page}`, from)}
      />
    </SectionCard>
  );
}
