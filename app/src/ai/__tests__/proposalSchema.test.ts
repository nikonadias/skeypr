import { groupByAssistant, normalizeProposals } from '@/ai/proposalSchema';

/**
 * Everything here was composed by a model on the far side of a network, so it
 * is validated, never cast.
 */

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

const NOW = new Date(2026, 8, 24, 10, 0, 0);
const connection = { family: 'fam1', clientName: 'Grok Bot' };

describe('normalizeProposals', () => {
  it('turns a create into the same app type a Skeypr AI capture produces', () => {
    const [p] = normalizeProposals(
      [
        {
          id: 'p1',
          kind: 'create',
          connection,
          createdAt: 1,
          item: { kind: 'event', title: 'Coffee', date: '2026-09-26', time: '16:00', durationHours: 2 },
        },
      ],
      NOW,
    );
    expect(p).toEqual({
      id: 'p1',
      kind: 'create',
      connection,
      createdAt: 1,
      item: { type: 'event', title: 'Coffee', date: '2026-09-26', startTime: 16, duration: 2 },
    });
  });

  it('keeps a repeating reminder suggestion intact', () => {
    const [p] = normalizeProposals(
      [
        {
          id: 'p2',
          kind: 'create',
          connection,
          createdAt: 2,
          item: {
            kind: 'reminder',
            title: 'Stretch',
            date: '2026-09-26',
            time: '09:00',
            recurrence: { every: 30, unit: 'minutes', until: '2026-09-26T17:00:00' },
            tone: 'alarm',
          },
        },
      ],
      NOW,
    );
    expect(p!.kind).toBe('create');
    expect(p!.kind === 'create' && p!.item).toMatchObject({
      type: 'reminder',
      title: 'Stretch',
      recurrence: 'custom',
      customInterval: 30,
      customUnit: 'minutes',
      tone: 'alarm',
    });
  });

  it('reads moves, deletions and completions', () => {
    const target = { store: 'events', id: '123_456', title: 'Dentist' };
    const out = normalizeProposals(
      [
        { id: 'm', kind: 'move', connection, createdAt: 3, target, to: { date: '2026-09-27', time: '11:00' } },
        { id: 'd', kind: 'delete', connection, createdAt: 4, target, reason: 'double booked' },
        { id: 'c', kind: 'complete', connection, createdAt: 5, target: { ...target, store: 'reminders' }, done: true },
      ],
      NOW,
    );
    expect(out.map((p) => p.kind)).toEqual(['move', 'delete', 'complete']);
    expect(out[0]).toMatchObject({ to: { date: '2026-09-27', time: '11:00' } });
    expect(out[1]).toMatchObject({ reason: 'double booked' });
    expect(out[2]).toMatchObject({ done: true, target: { store: 'reminders' } });
  });

  it('drops anything it cannot trust rather than showing a broken card', () => {
    const out = normalizeProposals(
      [
        null,
        { kind: 'move' },
        { id: 'no-kind' },
        { id: 'bad-store', kind: 'delete', connection, target: { store: 'vault', id: 'x', title: 'y' } },
        { id: 'no-target', kind: 'move', connection, to: { date: '2026-09-27' } },
        { id: 'empty-move', kind: 'move', connection, target: { store: 'events', id: '1', title: 'T' }, to: {} },
        { id: 'bad-date', kind: 'move', connection, target: { store: 'events', id: '1', title: 'T' }, to: { date: 'tomorrow' } },
        { id: 'note', kind: 'create', connection, item: { kind: 'note', title: 'just thinking' } },
      ],
      NOW,
    );
    expect(out).toEqual([]);
  });

  it('names the assistant even when the relay forgot to', () => {
    const [p] = normalizeProposals([{ id: 'p', kind: 'delete', target: { store: 'events', id: '1', title: 'T' } }], NOW);
    expect(p!.connection.clientName).toBe('An assistant');
    expect(p!.createdAt).toBe(NOW.getTime());
  });
});

describe('groupByAssistant', () => {
  it('gathers one bubble per assistant, in order of first appearance', () => {
    const other = { family: 'fam2', clientName: 'Claude' };
    const proposals = normalizeProposals(
      [
        { id: 'a', kind: 'delete', connection, target: { store: 'events', id: '1', title: 'A' } },
        { id: 'b', kind: 'delete', connection: other, target: { store: 'events', id: '2', title: 'B' } },
        { id: 'c', kind: 'delete', connection, target: { store: 'events', id: '3', title: 'C' } },
      ],
      NOW,
    );
    const groups = groupByAssistant(proposals);
    expect(groups.map((g) => g.connection.clientName)).toEqual(['Grok Bot', 'Claude']);
    expect(groups[0]!.proposals.map((p) => p.id)).toEqual(['a', 'c']);
  });
});
