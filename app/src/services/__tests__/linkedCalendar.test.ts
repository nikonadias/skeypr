import { mirrorDrafts, type Draft } from '@/services/linkedCalendar';
import { dateProperty, notionDraft } from '@/services/notionCalendar';
import { outlookDraft } from '@/services/outlookCalendar';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn(), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));
jest.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: jest.fn(), openAuthSessionAsync: jest.fn() }));

describe('outlook drafts', () => {
  it('reads a UTC time as local', () => {
    const d = outlookDraft('c', '#000', { id: 'e', subject: 'Standup', start: { dateTime: '2026-11-03T15:00:00.0000000' }, end: { dateTime: '2026-11-03T15:30:00.0000000' } });
    const at = new Date('2026-11-03T15:00:00Z');
    expect(d).toMatchObject({ title: 'Standup', duration: 0.5, startTime: at.getHours(), externalId: 'outlook:c|e' });
  });
  it('keeps all day on its own date and drops cancelled', () => {
    expect(outlookDraft('c', '#000', { id: 'e', isAllDay: true, start: { dateTime: '2026-12-25T00:00:00.0000000' } })).toMatchObject({ date: '2026-12-25', allDay: true });
    expect(outlookDraft('c', '#000', { id: 'e', isCancelled: true, start: { dateTime: '2026-12-25T00:00:00' } })).toBeNull();
  });
});

describe('notion drafts', () => {
  const page = (date: unknown) => ({ id: 'p', properties: { Name: { type: 'title', title: [{ plain_text: 'Launch' }] }, Due: { type: 'date', date } } }) as never;
  it('prefers a property named like a date', () => {
    expect(dateProperty({ Created: { type: 'date' }, Due: { type: 'date' }, Name: { type: 'title' } })).toBe('Due');
    expect(dateProperty({ Name: { type: 'title' } })).toBeNull();
  });
  it('treats a bare date as all day', () => {
    expect(notionDraft('s', '#000', 'Due', page({ start: '2026-11-20' }))).toMatchObject({ title: 'Launch', date: '2026-11-20', allDay: true, externalId: 'notion:s|p' });
  });
  it('reads a time and an end', () => {
    expect(notionDraft('s', '#000', 'Due', page({ start: '2026-11-20T14:00:00.000Z', end: '2026-11-20T16:00:00.000Z' }))).toMatchObject({ duration: 2 });
  });
  it('skips a row with no date', () => {
    expect(notionDraft('s', '#000', 'Due', page(null))).toBeNull();
  });
});

describe('mirror', () => {
  const draft = (id: string, title = 'A'): Draft => ({ title, date: '2026-11-20', startTime: 9, duration: 1, color: '#000', source: 'import', externalId: `x:${id}` }) as Draft;
  it('adds, updates, removes and leaves other sources alone', () => {
    const existing = [{ ...draft('1', 'Old'), id: 'a' }, { ...draft('2'), id: 'b' }, { ...draft('3'), id: 'c', externalId: 'gcal:3' }] as never[];
    const addEvent = jest.fn();
    const updateEvent = jest.fn();
    const deleteEvent = jest.fn();
    const out = mirrorDrafts({ prefix: 'x:', drafts: [draft('1', 'New'), draft('4')], existing, addEvent, updateEvent, deleteEvent });
    expect(out).toEqual({ added: 1, removed: 1, total: 2 });
    expect(updateEvent).toHaveBeenCalledWith('a', expect.objectContaining({ title: 'New' }));
    expect(deleteEvent).toHaveBeenCalledWith('b');
  });
});
