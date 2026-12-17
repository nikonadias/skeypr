/**
 * Call notes, end to end through the real provider and the real draft hook.
 *
 * What these protect: a note typed during a call is on disk after a pause,
 * after the field loses focus, when the app leaves the foreground and when the
 * editor closes; opening the editor without typing leaves nothing behind; and
 * a store that could not be read is never written over.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

/* eslint-disable import/first -- babel-plugin-jest-hoist lifts jest.mock() above these */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect } from 'react';
import { AppState } from 'react-native';
import renderer, { act } from 'react-test-renderer';

import { DRAFT_DELAY_MS, useDraft } from '@/components/useDraft';
import { layoutFor, REGULAR_MIN_WIDTH } from '@/components/useLayout';
import {
  CALL_NOTES_KEY,
  isBlankNote,
  noteHeading,
  notePreview,
  notesForContact,
  searchNotes,
  sortNotes,
  type CallNote,
} from '@/services/callNotes';
import { takeCensus } from '@/services/dataCensus';
import { __resetPersistentStore, envelope } from '@/services/persistentStore';
import { SYNC, SYNC_STORE_NAMES } from '@/services/sync/specs';
import { CallNotesProvider, useCallNotes } from '../CallNotesContext';

type Api = ReturnType<typeof useCallNotes>;
let api: Api;

function Probe() {
  const ctx = useCallNotes();
  useEffect(() => {
    api = ctx;
  });
  return null;
}

async function mount() {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(
      <CallNotesProvider>
        <Probe />
      </CallNotesProvider>,
    );
  });
  await act(async () => {});
  return tree;
}

async function stored(): Promise<CallNote[]> {
  const raw = await AsyncStorage.getItem(CALL_NOTES_KEY);
  return raw ? (JSON.parse(raw) as { data: CallNote[] }).data : [];
}

const note = (over: Partial<CallNote> = {}): CallNote => ({
  id: 'n1',
  title: '',
  body: 'Wants the annual plan.\nFollow up Friday.',
  startedAt: '2026-10-06T15:00:00.000Z',
  createdAt: '2026-10-06T15:00:00.000Z',
  updatedAt: '2026-10-06T15:00:00.000Z',
  ...over,
});

beforeEach(async () => {
  await AsyncStorage.clear();
  __resetPersistentStore();
});

describe('call note helpers', () => {
  it('names a note by its title, else its first line', () => {
    expect(noteHeading(note({ title: 'Acme intro' }))).toBe('Acme intro');
    expect(noteHeading(note())).toBe('Wants the annual plan.');
    expect(noteHeading(note({ body: '  \n' }), 'Untitled')).toBe('Untitled');
  });

  it('previews the body without repeating the heading', () => {
    expect(notePreview(note())).toBe('Follow up Friday.');
    expect(notePreview(note({ title: 'Acme intro' }))).toBe('Wants the annual plan. Follow up Friday.');
  });

  it('orders newest call first and finds notes by word or by person', () => {
    const a = note({ id: 'a', startedAt: '2026-10-01T10:00:00.000Z', contactId: 'c1' });
    const b = note({ id: 'b', startedAt: '2026-10-05T10:00:00.000Z', body: 'Budget is tight' });
    expect(sortNotes([a, b]).map((n) => n.id)).toEqual(['b', 'a']);
    expect(searchNotes([a, b], 'budget').map((n) => n.id)).toEqual(['b']);
    expect(searchNotes([a, b], 'maria', (id) => (id === 'c1' ? 'Maria Lopez' : undefined)).map((n) => n.id)).toEqual(['a']);
    expect(notesForContact([a, b], 'c1').map((n) => n.id)).toEqual(['a']);
  });

  it('knows a blank note', () => {
    expect(isBlankNote({ title: ' ', body: '\n' })).toBe(true);
    expect(isBlankNote({ title: '', body: 'x' })).toBe(false);
  });
});

describe('the call notes store', () => {
  it('creates a note on its first words and mirrors it to disk, versioned', async () => {
    await mount();
    await act(async () => api.saveNote('n1', { body: 'Hello', contactId: 'c1' }, '2026-10-06T15:00:00.000Z'));
    expect(api.notes).toHaveLength(1);
    expect(api.notes[0]).toMatchObject({ id: 'n1', body: 'Hello', contactId: 'c1', title: '', startedAt: '2026-10-06T15:00:00.000Z' });
    const raw = JSON.parse((await AsyncStorage.getItem(CALL_NOTES_KEY))!);
    expect(raw.v).toBe(1);
    expect(raw.data[0].body).toBe('Hello');
  });

  it('never stores a note nobody typed into, and removes one that was emptied', async () => {
    await mount();
    await act(async () => api.saveNote('n1', { body: '   ' }));
    expect(api.notes).toHaveLength(0);
    await act(async () => api.saveNote('n1', { body: 'x' }));
    await act(async () => api.saveNote('n1', { body: '' }));
    expect(api.notes).toHaveLength(0);
    expect(await stored()).toHaveLength(0);
  });

  it('files, refiles and unfiles a note', async () => {
    await mount();
    await act(async () => api.saveNote('n1', { body: 'x' }));
    await act(async () => api.saveNote('n1', { contactId: 'c1' }));
    expect(api.notes[0]!.contactId).toBe('c1');
    await act(async () => api.saveNote('n1', { contactId: null }));
    expect('contactId' in api.notes[0]!).toBe(false);
  });

  it('keeps the words when their person is deleted', async () => {
    await mount();
    await act(async () => api.saveNote('n1', { body: 'x', contactId: 'c1' }));
    await act(async () => api.saveNote('n2', { body: 'y', contactId: 'c2' }));
    await act(async () => api.unfileContact('c1'));
    expect(api.notes.find((n) => n.id === 'n1')!.contactId).toBeUndefined();
    expect(api.notes.find((n) => n.id === 'n2')!.contactId).toBe('c2');
  });

  it('loads what was stored', async () => {
    await AsyncStorage.setItem(CALL_NOTES_KEY, envelope(1, [note()]));
    await mount();
    expect(api.notes).toHaveLength(1);
    expect(api.dataFrozen).toBe(false);
  });

  it('freezes, and writes nothing, when the stored notes cannot be read', async () => {
    await AsyncStorage.setItem(CALL_NOTES_KEY, '{definitely not json');
    await mount();
    expect(api.dataFrozen).toBe(true);
    await act(async () => api.saveNote('n9', { body: 'typed while frozen' }));
    expect(await AsyncStorage.getItem(CALL_NOTES_KEY)).toBe('{definitely not json');
  });

  it('is in the sync table as one document per note, and in the census', async () => {
    expect(SYNC.callNotes).toMatchObject({ name: 'call_notes', key: CALL_NOTES_KEY, version: 1 });
    expect(SYNC_STORE_NAMES).toContain('call_notes');
    await AsyncStorage.setItem(CALL_NOTES_KEY, envelope(1, [note(), note({ id: 'n2' })]));
    expect((await takeCensus()).counts.callNotes).toBe(2);
  });
});

describe('useDraft', () => {
  let draft: ReturnType<typeof useDraft>;
  const commits: string[] = [];

  function Field({ source }: { source: string }) {
    const d = useDraft(source, (v) => commits.push(v));
    useEffect(() => {
      draft = d;
    });
    return null;
  }

  beforeEach(() => {
    commits.length = 0;
    jest.useFakeTimers();
  });
  afterEach(() => jest.useRealTimers());

  const render = async (source = '') => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<Field source={source} />);
    });
    return tree;
  };

  it('commits once, after a pause, not on every keystroke', async () => {
    await render();
    await act(async () => draft.setValue('H'));
    await act(async () => draft.setValue('He'));
    await act(async () => draft.setValue('Hello'));
    expect(commits).toEqual([]);
    expect(draft.dirty).toBe(true);
    await act(async () => {
      jest.advanceTimersByTime(DRAFT_DELAY_MS + 10);
    });
    expect(commits).toEqual(['Hello']);
    expect(draft.dirty).toBe(false);
  });

  it('commits at once on flush (blur), and only when there is something new', async () => {
    await render();
    await act(async () => draft.setValue('Hi'));
    await act(async () => draft.flush());
    await act(async () => draft.flush());
    expect(commits).toEqual(['Hi']);
  });

  it('commits when the app leaves the foreground', async () => {
    const listeners: ((s: string) => void)[] = [];
    const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_e: string, fn: (s: string) => void) => {
      listeners.push(fn);
      return { remove: () => undefined };
    }) as never);
    await render();
    await act(async () => draft.setValue('mid-call'));
    await act(async () => listeners.forEach((fn) => fn('background')));
    expect(commits).toEqual(['mid-call']);
    spy.mockRestore();
  });

  it('commits what is pending when the editor closes', async () => {
    const tree = await render();
    await act(async () => draft.setValue('last words'));
    await act(async () => tree.unmount());
    expect(commits).toEqual(['last words']);
  });

  it('takes a change from another device unless the person is mid-typing', async () => {
    const tree = await render('one');
    await act(async () => tree.update(<Field source="two" />));
    expect(draft.value).toBe('two');
    await act(async () => draft.setValue('mine'));
    await act(async () => tree.update(<Field source="theirs" />));
    expect(draft.value).toBe('mine');
  });
});

describe('layoutFor', () => {
  it('is compact on a phone and on a narrow iPad window, regular with room for two panes', () => {
    expect(layoutFor(393, 852)).toMatchObject({ compact: true, regular: false, landscape: false });
    expect(layoutFor(320, 1024).compact).toBe(true); // Slide Over
    expect(layoutFor(REGULAR_MIN_WIDTH, 1024).regular).toBe(true);
    expect(layoutFor(1366, 1024)).toMatchObject({ regular: true, landscape: true });
  });
});
