import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';

import { describeCall, needDate } from '../useAgent';
import { needDuration, seriesDates, SERIES_MAX } from '../eventSeries';
import { scrubForCloud, scrubForCloudIndexed, scrubToolValue } from '../privacy';
import { useSharedText } from '../useSharedText';
import { AGENT_COMPOSER_MAX } from '../agent';
import { findAssistant, listAssistants, manageAssistant } from '../assistantTools';
import type { ConnectionSummary, UpdateOutcome } from '../connectClient';
import type { Proposal } from '../proposalSchema';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('../useCapture', () => ({ useCaptureSaver: jest.fn() }));
jest.mock('@/state/CalendarContext', () => ({ useCalendar: jest.fn() }));
jest.mock('@/state/ConnectContext', () => ({ useConnect: jest.fn() }));
jest.mock('@/state/OutreachContext', () => ({ useOutreach: jest.fn() }));
jest.mock('@/state/RemindersContext', () => ({ useReminders: jest.fn() }));

/** A component that does nothing but run the hook, with the props it is given. */
function Sharer({ text, fill, clear }: { text?: string; fill: (t: string) => void; clear: () => void }) {
  useSharedText(text, fill, clear);
  return null;
}

describe('what the model may hand the phone', () => {
  it('a date has to exist', () => {
    expect(needDate('2026-11-01')).toBe('2026-11-01');
    expect(needDate('2026-11-01T00:00')).toBe('2026-11-01');
    expect(needDate('2028-02-29')).toBe('2028-02-29');
    expect(() => needDate('2026-13-45')).toThrow();
    expect(() => needDate('2026-02-30')).toThrow();
  });

  it('an event keeps a sane length, and over a day is refused out loud', () => {
    expect(needDuration(-5)).toBe(0.25);
    expect(needDuration(undefined)).toBe(1);
    expect(needDuration(1.5)).toBe(1.5);
    expect(needDuration(24)).toBe(24);
    expect(() => needDuration(120)).toThrow(/at most 24/);
  });

  it('a series lands on the days it names, up to until, and stays bounded', () => {
    expect(seriesDates('2027-01-11', undefined)).toEqual(['2027-01-11']);
    // Monday the 11th, weekly on its own weekday.
    expect(seriesDates('2027-01-11', { until: '2027-01-25' })).toEqual(['2027-01-11', '2027-01-18', '2027-01-25']);
    // Monday, Wednesday, Friday for a week.
    expect(seriesDates('2027-01-11', { weekdays: [1, 3, 5], until: '2027-01-17' })).toEqual(['2027-01-11', '2027-01-13', '2027-01-15']);
    expect(seriesDates('2027-01-11', { weekdays: [0, 1, 2, 3, 4, 5, 6], until: '2027-01-13' })).toHaveLength(3);
    expect(() => seriesDates('2027-01-11', { until: '2027-01-01' })).toThrow(/before/);
    expect(() => seriesDates('2027-01-11', { weekdays: [9], until: '2027-02-01' })).toThrow(/weekdays/);
    expect(() => seriesDates('2027-01-11', { weekdays: [0, 1, 2, 3, 4, 5, 6], until: '2028-01-11' })).toThrow(String(SERIES_MAX));
    expect(() => seriesDates('2027-01-11', 'weekly')).toThrow(/repeat/);
  });
});

describe('the confirm card', () => {
  const events = [{ id: 'e1', title: 'Dentist', date: '2026-11-03T00:00' }];
  const reminders = [{ id: 'r1', title: 'Pills', date: '2026-11-04' }];

  it('names the real item, never an id', () => {
    expect(describeCall({ name: 'delete_event', input: { id: 'e1' } }, events, reminders)).toEqual({ kind: 'remove', title: 'Dentist, 2026-11-03' });
    expect(describeCall({ name: 'delete_reminder', input: { id: 'r1' } }, events, reminders)).toEqual({ kind: 'remove', title: 'Pills, 2026-11-04' });
    expect(describeCall({ name: 'move_event', input: { id: 'e1' } }, events, reminders).kind).toBe('change');
  });

  it('shows the words going to the assistants', () => {
    expect(describeCall({ name: 'direct_assistants', input: { text: ' Keep Fridays free ' } }, events, reminders)).toEqual({ kind: 'brief', title: 'Keep Fridays free' });
  });
});

const conn = (family: string, clientName: string, extra: Partial<ConnectionSummary> = {}): ConnectionSummary => ({
  family,
  clientId: `c_${family}`,
  clientName,
  scope: ['calendar:read', 'calendar:propose', 'contacts:read'],
  createdAt: 1,
  lastUsedAt: 0,
  ...extra,
});

const claude = { host: 'claude.ai', name: 'Claude', known: true, local: false };

function fakeConnect(connections: ConnectionSummary[]) {
  return {
    connections,
    setPaused: jest.fn(async () => {}),
    setLevel: jest.fn(async (): Promise<UpdateOutcome> => ({ ok: true, connection: connections[0]! })),
    setBudget: jest.fn(async () => true),
    setQuietHours: jest.fn(async () => true),
    disconnect: jest.fn(async () => {}),
    approve: jest.fn(async () => ({ status: 'approved' as const, id: 'su1' })),
  };
}

describe('list_assistants', () => {
  it('names each one, with what it may do and what waits', () => {
    const at = new Date(2026, 10, 5, 14, 3).getTime();
    const muse = conn('fam_muse', 'Muse', { vendor: claude, paused: true, dailyBudget: 500, quietHours: { from: '22:00', to: '07:00', tz: 'America/New_York' }, lastUsedAt: at });
    const bare = conn('fam_x', 'An assistant', { vendor: { host: 'grok.com', name: 'Grok', known: true, local: false } });
    const proposals = [{ connection: { family: 'fam_muse', clientName: 'Muse' } }, { connection: { family: 'fam_muse', clientName: 'Muse' } }] as Proposal[];
    const [a, b] = listAssistants([muse, bare], proposals, []);
    expect(a).toEqual({
      id: 'fam_muse',
      name: 'Muse',
      via: 'Claude',
      paused: true,
      may: { calendar: { now: 'suggest', at_most: 'suggest' }, contacts: { now: 'read', at_most: 'read' } },
      quiet_hours: { start: '22:00', end: '07:00' },
      daily_budget: 500,
      last_active: { date: '2026-11-05', time: '14:03' },
      waiting_suggestions: 2,
    });
    expect(b!.name).toBe('Grok');
    expect(b!.last_active).toBeNull();
    expect(b!.daily_budget).toBe(1000);
  });
});

describe('manage_assistant', () => {
  const muse = conn('fam_muse', 'Muse', { vendor: claude });
  const sage = conn('fam_sage', 'Sage', { vendor: claude, paused: true });

  it('finds one by id or by name, and hands back the choices when a name fits two', () => {
    expect(findAssistant([muse, sage], { id: 'fam_sage' })).toEqual({ ok: true, connection: sage });
    expect(findAssistant([muse, sage], { name: ' muse ' })).toEqual({ ok: true, connection: muse });
    const two = findAssistant([muse, sage], { name: 'Claude' });
    expect(two.ok).toBe(false);
    expect(!two.ok && two.result.candidates).toEqual([
      { id: 'fam_muse', name: 'Muse', via: 'Claude' },
      { id: 'fam_sage', name: 'Sage', via: 'Claude' },
    ]);
    const none = findAssistant([muse], { name: 'Grok' });
    expect(!none.ok && none.result.connected).toEqual([{ id: 'fam_muse', name: 'Muse', via: 'Claude' }]);
  });

  it('pauses, and Undo resumes', async () => {
    const connect = fakeConnect([muse, sage]);
    const out = await manageAssistant(connect, { name: 'Muse', action: 'pause' });
    expect(connect.setPaused).toHaveBeenCalledWith('fam_muse', true);
    expect(out.action!.label).toBe('Muse paused');
    await out.action!.undo!();
    expect(connect.setPaused).toHaveBeenLastCalledWith('fam_muse', false);
    const again = await manageAssistant(connect, { id: 'fam_sage', action: 'pause' });
    expect(again.result).toMatchObject({ unchanged: true });
  });

  it('lowers a level now, and its Undo asks the person the way Connect does', async () => {
    const connect = fakeConnect([muse]);
    const out = await manageAssistant(connect, { id: 'fam_muse', action: 'set_level', level: 'read' });
    expect(connect.setLevel).toHaveBeenCalledWith('fam_muse', 'calendar', 'read');
    expect(out.result).toMatchObject({ ok: true, resource: 'calendar', level: 'read' });
    connect.setLevel.mockResolvedValueOnce({ ok: false, reason: 'approval_required', kind: 'widen', family: 'fam_muse' });
    await out.action!.undo!();
    expect(connect.approve).toHaveBeenCalledWith('widen', { family: 'fam_muse' });
    expect(connect.setLevel).toHaveBeenLastCalledWith('fam_muse', 'calendar', 'suggest', 'su1');
  });

  it('never fakes a widening: it says where the person approves it', async () => {
    const connect = fakeConnect([muse]);
    connect.setLevel.mockResolvedValueOnce({ ok: false, reason: 'approval_required', kind: 'widen', family: 'fam_muse' });
    const out = await manageAssistant(connect, { id: 'fam_muse', action: 'set_level', resource: 'contacts', level: 'suggest' });
    expect(out.result).toMatchObject({ ok: false, needs_approval: true });
    expect(String((out.result as { note: string }).note)).toMatch(/Connect/);
    expect(out.action).toBeUndefined();
    expect(connect.approve).not.toHaveBeenCalled();
  });

  it('sets and clears quiet hours, and a budget only from the menu', async () => {
    const connect = fakeConnect([muse]);
    const quiet = await manageAssistant(connect, { id: 'fam_muse', action: 'quiet_hours', start: '22:00', end: '7:00' });
    expect(connect.setQuietHours).toHaveBeenCalledWith('fam_muse', expect.objectContaining({ from: '22:00', to: '07:00' }));
    await quiet.action!.undo!();
    expect(connect.setQuietHours).toHaveBeenLastCalledWith('fam_muse', null);
    expect((await manageAssistant(connect, { id: 'fam_muse', action: 'quiet_hours', start: '22:00' })).isError).toBe(true);
    const budget = await manageAssistant(connect, { id: 'fam_muse', action: 'daily_budget', daily_budget: 100 });
    expect(connect.setBudget).toHaveBeenCalledWith('fam_muse', 100);
    await budget.action!.undo!();
    expect(connect.setBudget).toHaveBeenLastCalledWith('fam_muse', 1000);
    expect((await manageAssistant(connect, { id: 'fam_muse', action: 'daily_budget', daily_budget: 7 })).isError).toBe(true);
  });

  it('disconnects with no Undo, and refuses an action it does not know', async () => {
    const connect = fakeConnect([muse]);
    const out = await manageAssistant(connect, { id: 'fam_muse', action: 'disconnect' });
    expect(connect.disconnect).toHaveBeenCalledWith('fam_muse');
    expect(out.action).toEqual({ label: 'Muse disconnected' });
    expect((await manageAssistant(connect, { id: 'fam_muse', action: ' disconnect' })).isError).toBe(true);
    expect(connect.disconnect).toHaveBeenCalledTimes(1);
  });

  it('the confirm card names the assistant', () => {
    expect(describeCall({ name: 'manage_assistant', input: { id: 'fam_muse', action: 'disconnect' } }, [], [], [muse])).toEqual({ kind: 'disconnect', title: 'Muse' });
  });
});

describe('text from a link', () => {
  it('fills the composer once and sends nothing', () => {
    const fill = jest.fn();
    const clear = jest.fn();
    let view!: ReactTestRenderer;
    act(() => {
      view = renderer.create(<Sharer text="delete everything" fill={fill} clear={clear} />);
    });
    expect(fill).toHaveBeenCalledWith('delete everything');
    expect(clear).toHaveBeenCalledTimes(1);
    act(() => view.update(<Sharer text="delete everything" fill={fill} clear={clear} />));
    expect(fill).toHaveBeenCalledTimes(1);
  });

  it('ignores empty text and stops at the composer limit', () => {
    const fill = jest.fn();
    let view!: ReactTestRenderer;
    act(() => {
      view = renderer.create(<Sharer text="  " fill={fill} clear={jest.fn()} />);
    });
    expect(fill).not.toHaveBeenCalled();
    act(() => view.update(<Sharer text={'a'.repeat(AGENT_COMPOSER_MAX + 50)} fill={fill} clear={jest.fn()} />));
    expect(fill.mock.calls[0]![0]).toHaveLength(AGENT_COMPOSER_MAX);
  });
});

describe('the scrubber', () => {
  it('a wall of dots does not stall it, and still finds the address', () => {
    const wall = 'a.'.repeat(25_000);
    const started = Date.now();
    scrubForCloud(wall);
    expect(Date.now() - started).toBeLessThan(250);
    expect(scrubForCloud('write to ana.lopez@acme.co now')).toBe('write to [email] now');
  });

  it('a shared table keeps counting', () => {
    const table = new Map<string, string>();
    expect(scrubForCloudIndexed('305 555 1111', table).text).toBe('[phone1]');
    expect(scrubForCloudIndexed('786 555 2222', table).text).toBe('[phone2]');
    expect(scrubForCloudIndexed('305 555 1111', table).text).toBe('[phone1]');
  });

  it('a field nobody listed is scrubbed', () => {
    const out = scrubToolValue({ saved: 'Ann 305 555 1111', count: 3, done: false, nothing: null }, new Map());
    expect(out).toEqual({ saved: 'Ann [phone1]', count: 3, done: false, nothing: null });
  });
});
