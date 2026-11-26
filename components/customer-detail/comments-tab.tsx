import { Pill } from '@/components/badges';
import { CommentDeleteButton } from '@/components/customer-detail/comment-delete-button';
import { CommentForm } from '@/components/customer-detail/comment-form';
import { EmptyRow, Pager, SectionCard } from '@/components/customer-detail/section';
import { formatDateTime } from '@/lib/format';
import { escapeForMentionPattern } from '@/lib/mentions';
import { withFrom } from '@/lib/return-to';
import type { CommunicationListItem, ContactRow, MentionRef, PagedResult } from '@/lib/data/types';

/**
 * The comment body with the people it tags highlighted. Only the *stored* tags are
 * matched, so `@Someone` that was never picked from the picker stays plain text.
 */
function highlightedContent(content: string, mentions: MentionRef[]) {
  if (mentions.length === 0) return content;

  const pattern = new RegExp(
    `@(${mentions.map((mention) => escapeForMentionPattern(mention.name)).join('|')})`,
    'g'
  );
  return content.split(pattern).map((part, index) =>
    index % 2 === 1 ? (
      <mark
        key={`${part}-${index}`}
        className="rounded bg-[#f7e3bb] px-1 text-[#7a4b12]"
      >
        {part}
      </mark>
    ) : (
      part
    )
  );
}

/** The comment timeline, with the composer above it. */
export function CommentsTab({
  customerId,
  communications,
  contacts,
  people,
  page,
  viewerId,
  from = '',
}: {
  customerId: string;
  communications: PagedResult<CommunicationListItem>;
  contacts: ContactRow[];
  people: { id: string; name: string }[];
  page: number;
  /** The signed-in user — they can delete the comments they wrote. */
  viewerId: string;
  /** The customers table this record was opened from; the timeline keeps it. */
  from?: string;
}) {
  return (
    <SectionCard title="Comments" count={communications.total}>
      <CommentForm
        customerId={customerId}
        contacts={contacts}
        people={people}
        page={page}
        from={from}
      />

      {communications.rows.length === 0 ? (
        <EmptyRow>No communications recorded.</EmptyRow>
      ) : (
        <ul className="divide-y divide-[#f2e8db]">
          {communications.rows.map((item) => (
            <li key={item.id} className="crm-record-row px-5 py-4">
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#7d6c58]">
                <Pill>{item.communication_type}</Pill>
                <span>{formatDateTime(item.created_at)}</span>
                {item.author_name ? <span>· {item.author_name}</span> : null}
                {item.author_id !== null && item.author_id === viewerId ? (
                  <span className="ml-auto flex items-center gap-2">
                    <CommentDeleteButton commentId={item.id} />
                  </span>
                ) : null}
              </div>
              <p className="mt-2 whitespace-pre-line text-sm text-[#3d342c]">
                {highlightedContent(item.content, item.mentions)}
              </p>
              {item.mentions.length > 0 ? (
                <p className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-[#7d6c58]">
                  <span>Tagged:</span>
                  {item.mentions.map((mention) => (
                    <span
                      key={`${mention.kind}:${mention.id}`}
                      className="inline-flex items-center gap-1 rounded-full bg-[#f3ece2] px-2 py-0.5 text-[#5b4023]"
                    >
                      {mention.name}
                      <span className="text-[10px] tracking-wide text-[#8d622c] uppercase">
                        {mention.kind === 'contact' ? 'contact' : 'person'}
                      </span>
                    </span>
                  ))}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <Pager
        page={communications.page}
        pageCount={communications.pageCount}
        hrefFor={(target) =>
          withFrom(`/customers/${customerId}?tab=comments&page=${target}`, from)
        }
      />
    </SectionCard>
  );
}

