import { buildContactsShare, contactsFingerprint, MAX_SHARED_CONTACTS } from '../contactsShare';
import { normalizeProposals } from '../proposalSchema';
import type { ContactList, OutreachContact } from '@/types/outreach';

/**
 * What leaves the phone when an assistant may see contacts — and what never
 * does. Pinned: six fields plus last-touched and list; notes, the touch log,
 * extra CSV columns and follow-ups stay; the newest-touched 300 go first;
 * the fingerprint ignores the clock. And the two contact suggestions parse
 * into exactly the scan card's fields.
 */

const lists: ContactList[] = [{ id: 'l1', name: 'Clients', createdAt: '2026-09-01T00:00:00Z' }];
const contact = (over: Partial<OutreachContact>): OutreachContact => ({
  id: 'c1',
  listId: 'l1',
  name: 'Maria Lopez',
  phones: ['+1 305 555 0101', '+1 305 555 0102'],
  emails: ['maria@acme.test'],
  company: 'Acme',
  tags: ['client', 'warm', 'a', 'b', 'c', 'd'],
  custom: { title: 'Head of Ops', 'Favourite colour': 'teal', notes: 'do not share' },
  touches: [
    { note: 'Called about renewal', at: '2026-09-12T15:00:00Z', outcome: 'reached' } as never,
    { note: 'older', at: '2026-08-01T15:00:00Z', outcome: 'reached' } as never,
  ],
  nextFollowUpAt: '2026-10-01T09:00:00Z',
  followUpReminderId: 'r9',
  createdAt: '2026-08-01T00:00:00Z',
  ...over,
});

describe('buildContactsShare', () => {
  it('keeps name, company, title, first email, first phone, five tags, last-touched day and list — nothing else', () => {
    const share = buildContactsShare([contact({})], lists, 1700000000000);
    expect(share.items).toEqual([
      { id: 'c1', name: 'Maria Lopez', company: 'Acme', title: 'Head of Ops', email: 'maria@acme.test', phone: '+1 305 555 0101', tags: ['client', 'warm', 'a', 'b', 'c'], lastTouched: '2026-09-12', list: 'Clients' },
    ]);
    const text = JSON.stringify(share);
    for (const secret of ['renewal', 'older', 'teal', 'do not share', 'r9', '2026-10-01', '0102']) expect(text).not.toContain(secret);
  });

  it('drops a nameless row, ranks by last touch, and stops at 300', () => {
    const many = Array.from({ length: MAX_SHARED_CONTACTS + 5 }, (_, i) =>
      contact({ id: `p${i}`, name: i === 3 ? '  ' : `Person ${i}`, touches: i % 2 ? [{ note: '', at: `2026-0${(i % 9) + 1}-10T00:00:00Z`, outcome: 'reached' } as never] : [] }),
    );
    const share = buildContactsShare(many, lists);
    expect(share.items).toHaveLength(MAX_SHARED_CONTACTS);
    expect(share.items.find((c) => c.id === 'p3')).toBeUndefined();
    expect(share.items[0]!.lastTouched! >= share.items[1]!.lastTouched!).toBe(true);
  });

  it('the fingerprint ignores when it was built', () => {
    const a = buildContactsShare([contact({})], lists, 1);
    const b = buildContactsShare([contact({})], lists, 2);
    expect(contactsFingerprint(a)).toBe(contactsFingerprint(b));
    const c = buildContactsShare([contact({ company: 'Other' })], lists, 1);
    expect(contactsFingerprint(c)).not.toBe(contactsFingerprint(a));
  });
});

describe('contact suggestions from the relay', () => {
  const connection = { family: 'f', clientName: 'Claude' };
  it('contact.create carries the scan card’s fields and needs a name', () => {
    const [p] = normalizeProposals([
      { id: 'p1', kind: 'contact.create', connection, createdAt: 1, contact: { name: 'Sam Lee', company: 'Gamma', title: 'CTO', emails: ['sam@gamma.test'], phones: [], tags: ['lead'], notes: 'x' } },
      { id: 'p2', kind: 'contact.create', connection, createdAt: 1, contact: { company: 'No name' } },
    ]);
    expect(p).toEqual({ id: 'p1', kind: 'contact.create', connection, createdAt: 1, contact: { name: 'Sam Lee', company: 'Gamma', title: 'CTO', emails: ['sam@gamma.test'], phones: [], tags: ['lead'] } });
    expect(normalizeProposals([{ id: 'p2', kind: 'contact.create', connection, createdAt: 1, contact: { company: 'No name' } }])).toEqual([]);
  });

  it('contact.update needs a contacts target and at least one change', () => {
    const [p] = normalizeProposals([
      { id: 'u1', kind: 'contact.update', connection, createdAt: 1, target: { store: 'contacts', id: 'c_jon', title: 'Jon Park' }, changes: { title: 'VP Sales', addTags: ['warm'], removeTags: ['lead'], emails: [] } },
    ]);
    expect(p).toEqual({ id: 'u1', kind: 'contact.update', connection, createdAt: 1, target: { store: 'contacts', id: 'c_jon', title: 'Jon Park' }, changes: { title: 'VP Sales', emails: [], addTags: ['warm'], removeTags: ['lead'] } });
    expect(normalizeProposals([{ id: 'u2', kind: 'contact.update', connection, createdAt: 1, target: { store: 'events', id: 'x', title: 'y' }, changes: { title: 'z' } }])).toEqual([]);
    expect(normalizeProposals([{ id: 'u3', kind: 'contact.update', connection, createdAt: 1, target: { store: 'contacts', id: 'x', title: 'y' }, changes: {} }])).toEqual([]);
  });
});
