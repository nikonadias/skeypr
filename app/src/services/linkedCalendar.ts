import * as SecureStore from 'expo-secure-store';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { dayKey } from '@/lib/calendarUtils';
import type { TransKey } from '@/lib/translations';
import type { CalendarEvent } from '@/lib/types';

/**
 * A calendar signed in directly, read only, mirrored into the store (Eli,
 * 2026-11-01: "any popular tools ... i want to be able to read those calendars
 * and import them"). Each service supplies sign in and a list of events; the
 * mirror here keeps the store in line: add new, change moved, drop gone.
 */
export type Draft = Omit<CalendarEvent, 'id'>;

export interface LinkedCalendarInfo {
  id: string;
  title: string;
  color: string;
}

export type Translator = (key: TransKey) => string;

export interface LinkedProvider {
  key: string;
  name: string;
  prefix: string;
  available: boolean;
  connect: () => Promise<boolean>;
  disconnect: () => Promise<void>;
  isConnected: () => Promise<boolean>;
  list: (t?: Translator) => Promise<LinkedCalendarInfo[]>;
  events: (selected: LinkedCalendarInfo[], now: Date, t?: Translator) => Promise<Draft[]>;
  /** Asked once before sign in, for data whose terms want a yes of its own. */
  consent?: { title: TransKey; body: TransKey };
  /** Nothing is kept past the fetch window: an event that ages out leaves the phone. */
  rolling?: boolean;
}

export async function saveSecret(key: string, value: string | null): Promise<void> {
  if (value === null) await SecureStore.deleteItemAsync(key).catch(() => undefined);
  else await SecureStore.setItemAsync(key, value);
}

export async function readSecret(key: string): Promise<string | null> {
  return SecureStore.getItemAsync(key).catch(() => null);
}

const selectedKey = (provider: string) => `skeypr_linked_selected_${provider}`;

export async function loadSelected(provider: string): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(selectedKey(provider));
    const v = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export async function saveSelected(provider: string, ids: string[]): Promise<void> {
  try {
    await AsyncStorage.setItem(selectedKey(provider), JSON.stringify(ids));
  } catch {
    // the in-memory choice still drives this session
  }
}

export function mirrorDrafts(opts: {
  prefix: string;
  drafts: Draft[];
  existing: CalendarEvent[];
  addEvent: (e: Draft) => CalendarEvent;
  updateEvent: (id: string, updates: Partial<CalendarEvent>) => void;
  deleteEvent: (id: string) => void;
  /** An event with no draft is deleted unless this says the source did not rule on it. */
  keep?: (e: CalendarEvent) => boolean;
}): { added: number; removed: number; total: number } {
  const wanted = new Map(opts.drafts.map((d) => [d.externalId as string, d]));
  const have = new Set<string>();
  let added = 0;
  let removed = 0;
  for (const e of opts.existing) {
    if (!e.externalId?.startsWith(opts.prefix)) continue;
    const want = wanted.get(e.externalId);
    if (!want) {
      if (opts.keep?.(e)) continue;
      opts.deleteEvent(e.id);
      removed++;
      continue;
    }
    // A second copy of one external event: overlapping runs on an older build.
    if (have.has(e.externalId)) {
      opts.deleteEvent(e.id);
      removed++;
      continue;
    }
    have.add(e.externalId);
    const changed =
      want.date !== e.date ||
      want.startTime !== e.startTime ||
      want.duration !== e.duration ||
      want.title !== e.title ||
      !!want.allDay !== !!e.allDay ||
      (want.description ?? '') !== (e.description ?? '') ||
      want.color !== e.color;
    if (changed) {
      opts.updateEvent(e.id, { date: want.date, startTime: want.startTime, duration: want.duration, title: want.title, allDay: want.allDay, description: want.description, color: want.color });
    }
  }
  for (const [id, draft] of wanted) {
    if (have.has(id)) continue;
    opts.addEvent(draft);
    added++;
  }
  return { added, removed, total: wanted.size };
}

/**
 * True for a date the mirror's fetch window does not reach. The source said
 * nothing about such an event, so aging out of the window is never a delete.
 */
export function outsideWindow(date: string, now: Date, pastDays = 30, futureDays = 365): boolean {
  const from = dayKey(new Date(now.getTime() - pastDays * 86_400_000));
  const to = dayKey(new Date(now.getTime() + futureDays * 86_400_000));
  return date < from || date > to;
}

/**
 * One run at a time. A call during a run asks for one more after it, and its
 * promise settles when that one has finished, so a change made mid fetch is
 * never lost and two runs never work from the same read of the store.
 */
export function serialRuns(run: () => Promise<void>): () => Promise<void> {
  let active: Promise<void> | null = null;
  let again = false;
  const loop = async () => {
    try {
      do {
        again = false;
        await run();
      } while (again);
    } finally {
      active = null;
    }
  };
  return () => {
    if (active) {
      again = true;
      return active;
    }
    active = loop();
    return active;
  };
}

export interface MirrorStore {
  events: CalendarEvent[];
  addEvent: (e: Draft) => CalendarEvent;
  updateEvent: (id: string, updates: Partial<CalendarEvent>) => void;
  deleteEvent: (id: string) => void;
}

/**
 * The store calls a mirror uses, keeping `ref.current.events` true as they
 * happen. React state only catches up at the next render, and a follow up run
 * reading the old list would add the same events again.
 */
export function liveMirror(ref: { current: MirrorStore }) {
  return {
    existing: () => ref.current.events,
    addEvent: (e: Draft) => {
      const added = ref.current.addEvent(e);
      ref.current.events = [...ref.current.events, added];
      return added;
    },
    updateEvent: (id: string, updates: Partial<CalendarEvent>) => {
      ref.current.updateEvent(id, updates);
      ref.current.events = ref.current.events.map((e) => (e.id === id ? { ...e, ...updates } : e));
    },
    deleteEvent: (id: string) => {
      ref.current.deleteEvent(id);
      ref.current.events = ref.current.events.filter((e) => e.id !== id);
    },
  };
}
