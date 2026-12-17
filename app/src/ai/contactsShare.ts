import type { ContactList, OutreachContact } from '@/types/outreach';

/**
 * The people an assistant may see, reduced to what the relay keeps and no
 * more. This is the only place the outreach store is read for sharing, so
 * what is NOT here is the whole list of what never leaves the phone: notes
 * on a touch, the touch log itself, extra CSV columns, follow-up reminders,
 * attachments, and the iPhone address book (never read in the first place).
 *
 * The relay strips unknown fields again on its side; this is the first wall.
 */

export interface SharedContact {
  id: string;
  name: string;
  company?: string;
  title?: string;
  email?: string;
  phone?: string;
  tags?: string[];
  /** yyyy-mm-dd of the newest touch. */
  lastTouched?: string;
  /** The list it sits in, by name. */
  list?: string;
}

export interface ContactsShare {
  uploadedAt: number;
  items: SharedContact[];
}

/** The relay keeps at most this many; the newest-touched come first. */
export const MAX_SHARED_CONTACTS = 300;

const day = (iso: string | undefined): string | undefined => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : undefined);

export function buildContactsShare(contacts: OutreachContact[], lists: ContactList[], now: number = Date.now()): ContactsShare {
  const listName = new Map(lists.map((l) => [l.id, l.name]));
  const ranked = contacts
    .filter((c) => c.name.trim())
    .map((c) => ({ c, touched: day(c.touches[0]?.at), created: c.createdAt }))
    .sort((a, b) => (b.touched ?? '').localeCompare(a.touched ?? '') || b.created.localeCompare(a.created))
    .slice(0, MAX_SHARED_CONTACTS);
  return {
    uploadedAt: now,
    items: ranked.map(({ c, touched }) => ({
      id: c.id,
      name: c.name.trim(),
      ...(c.company?.trim() ? { company: c.company.trim() } : {}),
      ...(c.custom.title?.trim() ? { title: c.custom.title.trim() } : {}),
      ...(c.emails[0] ? { email: c.emails[0] } : {}),
      ...(c.phones[0] ? { phone: c.phones[0] } : {}),
      ...(c.tags.length ? { tags: c.tags.slice(0, 5) } : {}),
      ...(touched ? { lastTouched: touched } : {}),
      ...(listName.get(c.listId) ? { list: listName.get(c.listId) } : {}),
    })),
  };
}

/** Same people, same fields → same upload; the clock is left out on purpose. */
export function contactsFingerprint(share: ContactsShare): string {
  return JSON.stringify(share.items);
}
