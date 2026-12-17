import { buildNotesShare, MAX_SHARE_BYTES, MAX_SHARED_NOTE_CHARS, MAX_SHARED_NOTES, MAX_SHARED_TOUCHES, notesFingerprint } from '../notesShare';
import type { CallNote } from '@/services/callNotes';
import type { OutreachContact } from '@/types/outreach';

/**
 * What leaves the device when an assistant may read call notes — and, by
 * what is absent from these expectations, what never does.
 */

const note = (over: Partial<CallNote>): CallNote => ({
  id: 'n1',
  title: '',
  body: 'Wants a pilot.',
  startedAt: '2026-10-06T15:00:00.000Z',
  createdAt: '2026-10-06T15:00:00.000Z',
  updatedAt: '2026-10-06T15:05:00.000Z',
  ...over,
});

const contact = (over: Partial<OutreachContact>): OutreachContact => ({
  id: 'c1',
  listId: 'l1',
  name: 'Maria Lopez',
  phones: ['3055550100'],
  emails: ['maria@acme.test'],
  tags: ['client'],
  custom: { title: 'Head of Ops', budget: '50k' },
  touches: [],
  createdAt: '2026-09-01T00:00:00.000Z',
  ...over,
});

describe('buildNotesShare', () => {
  it('shares the note, who it was with, and when — nothing else', () => {
    const share = buildNotesShare([note({ contactId: 'c1', title: ' Acme intro ' })], [contact({})], 1000);
    expect(share).toEqual({
      uploadedAt: 1000,
      items: [{ id: 'n1', title: 'Acme intro', body: 'Wants a pilot.', contactId: 'c1', contactName: 'Maria Lopez', startedAt: '2026-10-06T15:00:00.000Z', updatedAt: '2026-10-06T15:05:00.000Z' }],
      touches: {},
    });
    // No phone, email, tag or custom column rides along with a note.
    expect(JSON.stringify(share)).not.toMatch(/3055550100|maria@acme|50k|client/);
  });

  it('shares a note unfiled when its person is gone, and skips an empty one', () => {
    const share = buildNotesShare([note({ contactId: 'deleted' }), note({ id: 'n2', body: '  ' })], []);
    expect(share.items).toHaveLength(1);
    expect(share.items[0]!.contactId).toBeUndefined();
    expect(share.items[0]!.contactName).toBeUndefined();
  });

  it('orders newest first and trims to the relay limits', () => {
    const many = Array.from({ length: MAX_SHARED_NOTES + 20 }, (_, i) =>
      note({ id: `n${i}`, body: 'x'.repeat(MAX_SHARED_NOTE_CHARS + 100), startedAt: new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString() }),
    );
    const share = buildNotesShare(many, []);
    expect(share.items[0]!.id).toBe(`n${MAX_SHARED_NOTES + 19}`);
    expect(share.items.every((n) => n.body.length <= MAX_SHARED_NOTE_CHARS)).toBe(true);
    // 200 notes of 8,000 characters would be 1.6 MB: the newest that fit are sent, the rest wait.
    expect(share.items.length).toBeLessThan(MAX_SHARED_NOTES);
    expect(JSON.stringify(share).length).toBeLessThanOrEqual(MAX_SHARE_BYTES + 200);
  });

  it('carries the touch log: kind, outcome, when, and the short note', () => {
    const touches = Array.from({ length: MAX_SHARED_TOUCHES + 5 }, (_, i) => ({
      id: `t${i}`,
      kind: 'call' as const,
      outcome: 'reached' as const,
      at: new Date(Date.UTC(2026, 9, 6) - i * 86_400_000).toISOString(),
      note: i === 0 ? '  Good call  ' : undefined,
    }));
    const share = buildNotesShare([], [contact({ touches }), contact({ id: 'c2', name: 'No Log' })]);
    expect(Object.keys(share.touches)).toEqual(['c1']);
    expect(share.touches.c1).toHaveLength(MAX_SHARED_TOUCHES);
    expect(share.touches.c1![0]).toEqual({ kind: 'call', outcome: 'reached', at: touches[0]!.at, note: 'Good call' });
    expect('id' in share.touches.c1![0]!).toBe(false);
  });

  it('fingerprints the content, not the clock', () => {
    const a = buildNotesShare([note({})], [], 1);
    const b = buildNotesShare([note({})], [], 2);
    const c = buildNotesShare([note({ body: 'changed' })], [], 2);
    expect(notesFingerprint(a)).toBe(notesFingerprint(b));
    expect(notesFingerprint(a)).not.toBe(notesFingerprint(c));
  });
});
