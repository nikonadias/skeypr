import { copyAsync, documentDirectory, getInfoAsync, makeDirectoryAsync } from 'expo-file-system/legacy';

import { attachmentFileName, sanitizeAttachmentName, type HourAttachment } from '@/services/hourNotes';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import { makeSteps, normalizeGoalSteps, type NewStep } from '@/lib/goals';
import {
  isObjectArray,
  loadJson,
  loadStore,
  persist,
  type StoreSpec,
} from '@/services/persistentStore';
import { SYNC } from '@/services/sync/specs';
import { useStoreSync } from '@/services/sync/useStoreSync';
import { deleteVoiceMemo, isSafeMemoFileName, pruneVoiceMemos, type VoiceMemo } from '@/services/voiceMemos';

/**
 * Ramble is a dual system:
 *  - DAILY = journal: the user captures notes (typed or voice). The agent does NOT
 *    respond. These entries are the week's raw memory.
 *  - WEEKLY = debrief: the agent reviews the week's journal + goals + calendar, has a
 *    conversation, takes actions (tool calls), then writes a WeeklySummary into long-term
 *    memory and stamps lastDebriefAt.
 *
 * Rambles (Eli, 2026-10-31): a diary has pages. There is one Main ramble, the
 * running stream every capture lands in, and the person can start as many
 * named rambles as they like, each a fresh page with nothing from before on
 * it. An entry belongs to one ramble through `rambleId`; no id means Main, so
 * every entry written before rambles existed is already in the right place.
 */

export interface Goal {
  id: string;
  text: string;
  createdAt: string;
  /**
   * Optional structure layered on by the questionnaire (src/app/questionnaire.tsx).
   * Old persisted goals are plain {id,text,createdAt} and keep working untouched.
   */
  /** Element (CalendarContext) this goal maps onto, so actual hours can be measured. */
  elementId?: string;
  /** Weekly hours the user wants to invest toward this goal. */
  targetHoursPerWeek?: number;
  /** The user's own "why" — motivation note. */
  why?: string;
}

/**
 * One small, doable piece of a goal (Eli, 2026-12-16: the app gets your goals
 * and breaks them down into actionable steps). The agent writes them with
 * plan_goal; the Goals screen ticks them off. `eventId` is the calendar block
 * schedule_step put it on, when it has one.
 */
export interface GoalStep {
  id: string;
  goalId: string;
  title: string;
  /** YYYY-MM-DD, the day it is meant to happen. */
  due?: string;
  /** How long one sitting of it should take. */
  sizeMinutes?: number;
  done: boolean;
  /** ISO timestamp of when it was ticked. */
  doneAt?: string;
  eventId?: string;
}

export interface JournalEntry {
  id: string;
  at: string; // ISO timestamp
  kind: 'note' | 'voice';
  content: string;
  /**
   * The recording this entry was transcribed from, when there was one and it
   * could be kept. Absent on typed notes, and on every voice entry written
   * before 2026-08-30 — until then the WAV was transcribed and then dropped,
   * which is why "I can't even listen to it" had nothing to play.
   */
  audio?: VoiceMemo;
  /** The ramble this entry is on. Absent means Main. */
  rambleId?: string;
  /**
   * Files put on this entry (Eli, 2026-11-18: "within ramble lets add the
   * ability to add attachments lets limit the attachments so that they are
   * not huge"). Copied into the app's own folder on this device; the entry
   * syncs, the files do not, so on another device the name shows and the file
   * is not there.
   */
  attachments?: HourAttachment[];
}

/** The most one attachment may weigh. */
export const RAMBLE_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const RAMBLE_ATTACHMENT_DIR = `${documentDirectory ?? ''}ramble-attachments/`;

export type AttachOutcome = { ok: true; entry: JournalEntry } | { ok: false; reason: 'too-big'; size: number } | { ok: false; reason: 'failed' };

/** A page of the diary beside Main. Entries point at it by id. */
export interface Ramble {
  id: string;
  title: string;
  createdAt: string;
}

export interface WeeklySummary {
  id: string;
  weekStart: string; // ISO date the debrief covered up to
  createdAt: string;
  summary: string;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

interface RambleContextType {
  goals: Goal[];
  journal: JournalEntry[];
  rambles: Ramble[];
  summaries: WeeklySummary[];
  lastDebriefAt: string | null;
  ready: boolean;
  /** True once there are entries and it's been ~a week since the last debrief. */
  debriefDue: boolean;
  /** The new goal, or null when the text was empty. */
  addGoal: (text: string, extra?: Partial<Omit<Goal, 'id' | 'text' | 'createdAt'>>) => Goal | null;
  /** Merge updates (element link, weekly target, why…) into an existing goal. */
  updateGoal: (id: string, updates: Partial<Omit<Goal, 'id'>>) => void;
  /** Remove a goal and every step under it. */
  removeGoal: (id: string) => void;
  /** Every step of every goal, in the order they were planned. */
  goalSteps: GoalStep[];
  /**
   * The latest goals and steps, read through a ref. The agent runs several
   * tool rounds from one render's closure; a goal it added two rounds ago has
   * to be there when it plans the steps.
   */
  getGoals: () => Goal[];
  getGoalSteps: () => GoalStep[];
  /** Add steps under a goal. Returns them as stored, ids included. */
  addSteps: (goalId: string, steps: NewStep[]) => GoalStep[];
  updateStep: (id: string, updates: Partial<Omit<GoalStep, 'id' | 'goalId'>>) => void;
  removeSteps: (ids: string[]) => void;
  /** Put removed steps back as they were, ids included. Undo for a removal. */
  restoreSteps: (steps: GoalStep[]) => void;
  /** Write an entry. No rambleId (or null) puts it on Main. */
  addNote: (kind: JournalEntry['kind'], content: string, audio?: VoiceMemo, rambleId?: string | null) => JournalEntry;
  /** Put a file on the ramble as its own entry. Refuses anything over RAMBLE_ATTACHMENT_MAX_BYTES. */
  attachFile: (file: { uri: string; name?: string | null; mimeType?: string | null; size?: number | null }, rambleId?: string | null) => Promise<AttachOutcome>;
  /** Start a fresh page. An empty title gets today's date as its name. */
  addRamble: (title: string) => Ramble;
  renameRamble: (id: string, title: string) => void;
  /** Remove a ramble and every entry on it, recordings included. Main cannot be removed. */
  removeRamble: (id: string) => void;
  /** Back from the Vault. New ids: the old ones carry a sync delete. Null title is Main. Says where to look on disk. */
  restoreRamble: (item: { title: string | null; entries: Omit<JournalEntry, 'id' | 'rambleId'>[] }) => { key: string; id: string } | null;
  /** The entries on one ramble (null = Main), oldest first. */
  entriesIn: (rambleId: string | null) => JournalEntry[];
  /** Clear one ramble's entries (null = Main) and delete their recordings. */
  clearRamble: (rambleId: string | null) => void;
  /** Clear every entry on every ramble. The rambles themselves stay. */
  clearJournal: () => void;
  /** Record a completed debrief: store its summary and reset the weekly clock. */
  completeDebrief: (summary: string) => void;
  /** Journal entries on/after a given date, across every ramble. */
  entriesSince: (since: Date) => JournalEntry[];
}

const RambleContext = createContext<RambleContextType | null>(null);

const KEYS = {
  goals: 'skeypr_goals',
  goalSteps: 'skeypr_goal_steps',
  journal: 'skeypr_journal',
  rambles: 'skeypr_rambles',
  summaries: 'skeypr_weekly_summaries',
  lastDebrief: 'skeypr_last_debrief',
} as const;

function id() {
  return `${Date.now()}_${Math.round(Math.random() * 1e6)}`;
}

/** "Nov 1" in the phone's language: the name a ramble gets when the person gives none. */
export function defaultRambleTitle(now: Date = new Date()): string {
  return now.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const GOALS_STORE: StoreSpec<Goal[]> = {
  key: KEYS.goals, fallback: [], version: 1, migrations: [(d) => d], validate: isObjectArray,
};
/** New in 1.3. An install from before has no key and starts empty; a malformed step is dropped on load. */
const GOAL_STEPS_STORE: StoreSpec<GoalStep[]> = {
  key: KEYS.goalSteps, fallback: [], version: 1, migrations: [(d) => d], validate: isObjectArray,
};
/**
 * v1 → v2 added `audio`. The transform is a normaliser rather than an identity:
 * an entry whose audio field is the wrong shape (or names a file outside the
 * memo directory) loses the field and keeps its words, instead of reaching a
 * player that would resolve it to nothing.
 */
export function normalizeJournalAudio(data: unknown): unknown {
  if (!Array.isArray(data)) return data;
  return data.map((entry) => {
    if (typeof entry !== 'object' || entry === null) return entry;
    const e = entry as Record<string, unknown>;
    if (!('audio' in e)) return e;
    const audio = e.audio as Record<string, unknown> | null | undefined;
    const file = audio && typeof audio.file === 'string' ? audio.file : null;
    if (!file || !isSafeMemoFileName(file)) {
      const { audio: _dropped, ...rest } = e;
      return rest;
    }
    return e;
  });
}

const JOURNAL_STORE: StoreSpec<JournalEntry[]> = {
  key: KEYS.journal,
  fallback: [],
  version: 2,
  migrations: [(d) => d, normalizeJournalAudio],
  validate: isObjectArray,
};
const RAMBLES_STORE: StoreSpec<Ramble[]> = {
  key: KEYS.rambles, fallback: [], version: 1, migrations: [(d) => d], validate: isObjectArray,
};
const SUMMARIES_STORE: StoreSpec<WeeklySummary[]> = {
  key: KEYS.summaries, fallback: [], version: 1, migrations: [(d) => d], validate: isObjectArray,
};
// Scalar: any JSON value is acceptable, so no shape guard beyond parseability.
const LAST_DEBRIEF_STORE: StoreSpec<string | null> = {
  key: KEYS.lastDebrief, fallback: null, version: 1, migrations: [(d) => d], validate: () => true,
};

function computeDebriefDue(journal: JournalEntry[], lastDebriefAt: string | null): boolean {
  if (journal.length === 0) return false;
  if (!lastDebriefAt) {
    const oldest = new Date(journal[0].at).getTime();
    return Date.now() - oldest >= WEEK_MS;
  }
  return Date.now() - new Date(lastDebriefAt).getTime() >= WEEK_MS;
}

/** Does this entry sit on the given ramble? Entries without an id are Main's. */
export function onRamble(entry: Pick<JournalEntry, 'rambleId'>, rambleId: string | null): boolean {
  return rambleId === null ? !entry.rambleId : entry.rambleId === rambleId;
}

export function RambleProvider({ children }: { children: ReactNode }) {
  const [goals, setGoals] = useState<Goal[]>([]);
  const [goalSteps, setGoalSteps] = useState<GoalStep[]>([]);
  const goalsRef = useRef<Goal[]>(goals);
  const stepsRef = useRef<GoalStep[]>(goalSteps);
  useEffect(() => {
    goalsRef.current = goals;
    stepsRef.current = goalSteps;
  }, [goals, goalSteps]);
  const [journal, setJournal] = useState<JournalEntry[]>([]);
  const [rambles, setRambles] = useState<Ramble[]>([]);
  const [summaries, setSummaries] = useState<WeeklySummary[]>([]);
  const [lastDebriefAt, setLastDebriefAt] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const hydrated = useRef(false);

  useEffect(() => {
    let active = true;
    (async () => {
      const [g, j, r, s, l, gs] = await Promise.all([
        loadJson(GOALS_STORE),
        loadStore(JOURNAL_STORE),
        loadJson(RAMBLES_STORE),
        loadJson(SUMMARIES_STORE),
        loadJson(LAST_DEBRIEF_STORE),
        loadJson(GOAL_STEPS_STORE),
      ]);
      if (!active) return;
      setGoals(g);
      setGoalSteps(normalizeGoalSteps(gs));
      setJournal(j.value);
      setRambles(r);
      setSummaries(s);
      setLastDebriefAt(l);
      hydrated.current = true;
      setReady(true);

      // Reclaim recordings no surviving entry points at — undone captures,
      // transcription failures, a crash between the copy and the store write.
      // ONLY when the journal actually loaded: pruning against a frozen store
      // would delete every memo the app owns while its entries sit quarantined.
      if (j.writable) {
        const keep = j.value.map((e) => e.audio?.file).filter((f): f is string => !!f);
        void pruneVoiceMemos(keep);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (hydrated.current) persist(KEYS.goals, goals);
  }, [goals]);
  useEffect(() => {
    if (hydrated.current) persist(KEYS.goalSteps, goalSteps);
  }, [goalSteps]);
  useEffect(() => {
    if (hydrated.current) persist(KEYS.journal, journal);
  }, [journal]);
  useEffect(() => {
    if (hydrated.current) persist(KEYS.rambles, rambles);
  }, [rambles]);
  useEffect(() => {
    if (hydrated.current) persist(KEYS.summaries, summaries);
  }, [summaries]);
  useEffect(() => {
    if (hydrated.current) persist(KEYS.lastDebrief, lastDebriefAt);
  }, [lastDebriefAt]);

  // Sync: goals, journal text, rambles and summaries. A journal entry's audio is a
  // file on the device that recorded it and stays there (localOnly).
  useStoreSync(SYNC.goals, goals, setGoals, { hydrated: ready });
  useStoreSync(SYNC.goalSteps, goalSteps, setGoalSteps, { hydrated: ready });
  useStoreSync(SYNC.journal, journal, setJournal, { hydrated: ready });
  useStoreSync(SYNC.rambles, rambles, setRambles, { hydrated: ready });
  useStoreSync(SYNC.weeklySummaries, summaries, setSummaries, { hydrated: ready });

  const addGoal: RambleContextType['addGoal'] = (text, extra) => {
    const t = text.trim();
    if (!t) return null;
    const goal: Goal = { ...extra, id: id(), text: t, createdAt: new Date().toISOString() };
    goalsRef.current = [...goalsRef.current, goal];
    setGoals((prev) => [...prev, goal]);
    return goal;
  };
  const removeGoal = (gid: string) => {
    goalsRef.current = goalsRef.current.filter((g) => g.id !== gid);
    stepsRef.current = stepsRef.current.filter((s) => s.goalId !== gid);
    setGoals((prev) => prev.filter((g) => g.id !== gid));
    setGoalSteps((prev) => prev.filter((s) => s.goalId !== gid));
  };

  const updateGoal: RambleContextType['updateGoal'] = (gid, updates) =>
    setGoals((prev) => prev.map((g) => (g.id === gid ? { ...g, ...updates } : g)));

  const getGoals = useCallback(() => goalsRef.current, []);
  const getGoalSteps = useCallback(() => stepsRef.current, []);

  const addSteps: RambleContextType['addSteps'] = (goalId, steps) => {
    const made = makeSteps(goalId, steps, id);
    if (made.length === 0) return [];
    stepsRef.current = [...stepsRef.current, ...made];
    setGoalSteps((prev) => [...prev, ...made]);
    return made;
  };
  const updateStep: RambleContextType['updateStep'] = (sid, updates) => {
    const apply = (list: GoalStep[]) => list.map((s) => (s.id === sid ? { ...s, ...updates } : s));
    stepsRef.current = apply(stepsRef.current);
    setGoalSteps(apply);
  };
  const removeSteps: RambleContextType['removeSteps'] = (ids) => {
    const gone = new Set(ids);
    stepsRef.current = stepsRef.current.filter((s) => !gone.has(s.id));
    setGoalSteps((prev) => prev.filter((s) => !gone.has(s.id)));
  };
  const restoreSteps: RambleContextType['restoreSteps'] = (back) => {
    const missing = (list: GoalStep[]) => back.filter((s) => !list.some((x) => x.id === s.id));
    stepsRef.current = [...stepsRef.current, ...missing(stepsRef.current)];
    setGoalSteps((prev) => [...prev, ...missing(prev)]);
  };

  const addNote: RambleContextType['addNote'] = (kind, content, audio, rambleId) => {
    const entry: JournalEntry = {
      id: id(),
      at: new Date().toISOString(),
      kind,
      content,
      ...(audio ? { audio } : {}),
      ...(rambleId ? { rambleId } : {}),
    };
    setJournal((prev) => [...prev, entry]);
    return entry;
  };

  const attachFile: RambleContextType['attachFile'] = async (file, rambleId) => {
    try {
      // The picker's size when it gave one, the file's own when it did not.
      // A file whose size cannot be read at all is refused: the cap is the point.
      let size = typeof file.size === 'number' && file.size > 0 ? file.size : 0;
      if (!size) {
        const info = await getInfoAsync(file.uri);
        size = info.exists && typeof info.size === 'number' ? info.size : 0;
      }
      if (!size) return { ok: false, reason: 'failed' };
      if (size > RAMBLE_ATTACHMENT_MAX_BYTES) return { ok: false, reason: 'too-big', size };
      const attId = id();
      const name = sanitizeAttachmentName(file.name ?? 'attachment');
      await makeDirectoryAsync(RAMBLE_ATTACHMENT_DIR, { intermediates: true });
      const target = `${RAMBLE_ATTACHMENT_DIR}${attachmentFileName(attId, file.name ?? file.uri)}`;
      await copyAsync({ from: file.uri, to: target });
      const entry: JournalEntry = {
        id: id(),
        at: new Date().toISOString(),
        kind: 'note',
        content: name,
        attachments: [{ id: attId, name, uri: target, mimeType: file.mimeType ?? undefined, size, addedAt: new Date().toISOString() }],
        ...(rambleId ? { rambleId } : {}),
      };
      setJournal((prev) => [...prev, entry]);
      return { ok: true, entry };
    } catch {
      return { ok: false, reason: 'failed' };
    }
  };

  const addRamble: RambleContextType['addRamble'] = (title) => {
    const ramble: Ramble = { id: id(), title: title.trim() || defaultRambleTitle(), createdAt: new Date().toISOString() };
    setRambles((prev) => [...prev, ramble]);
    return ramble;
  };

  const renameRamble: RambleContextType['renameRamble'] = (rid, title) => {
    const t = title.trim();
    if (!t) return;
    setRambles((prev) => prev.map((r) => (r.id === rid ? { ...r, title: t } : r)));
  };

  /** Drop the recordings behind a set of entries. Leaving them is storage the person cannot see. */
  const deleteMemosOf = (entries: JournalEntry[]) => {
    const memos = entries.map((e) => e.audio).filter((m): m is VoiceMemo => !!m);
    void Promise.all(memos.map((m) => deleteVoiceMemo(m)));
  };

  const removeRamble: RambleContextType['removeRamble'] = (rid) => {
    deleteMemosOf(journal.filter((e) => e.rambleId === rid));
    setJournal((prev) => prev.filter((e) => e.rambleId !== rid));
    setRambles((prev) => prev.filter((r) => r.id !== rid));
  };

  const restoreRamble: RambleContextType['restoreRamble'] = (item) => {
    const ramble = item.title === null ? null : { id: id(), title: item.title, createdAt: new Date().toISOString() };
    const back = item.entries.map((e, i): JournalEntry => ({ ...e, id: `${id()}_${i}`, ...(ramble ? { rambleId: ramble.id } : {}) }));
    if (ramble) setRambles((prev) => [...prev, ramble]);
    setJournal((prev) => [...prev, ...back]);
    const last = back[back.length - 1];
    if (last) return { key: KEYS.journal, id: last.id };
    return ramble ? { key: KEYS.rambles, id: ramble.id } : null;
  };

  const entriesIn: RambleContextType['entriesIn'] = (rambleId) => journal.filter((e) => onRamble(e, rambleId));

  const clearRamble: RambleContextType['clearRamble'] = (rambleId) => {
    deleteMemosOf(journal.filter((e) => onRamble(e, rambleId)));
    setJournal((prev) => prev.filter((e) => !onRamble(e, rambleId)));
  };

  const clearJournal = () => {
    // Delete the audio with the entries. Clearing the journal and leaving the
    // WAVs behind is invisible state: storage the user cannot see or reach.
    deleteMemosOf(journal);
    setJournal([]);
  };

  const completeDebrief = (summary: string) => {
    const now = new Date().toISOString();
    setSummaries((prev) => [...prev, { id: id(), weekStart: now, createdAt: now, summary }]);
    setLastDebriefAt(now);
  };

  const entriesSince: RambleContextType['entriesSince'] = (since) =>
    journal.filter((e) => new Date(e.at) >= since);

  return (
    <RambleContext.Provider
      value={{
        goals,
        journal,
        rambles,
        summaries,
        lastDebriefAt,
        ready,
        debriefDue: computeDebriefDue(journal, lastDebriefAt),
        addGoal,
        updateGoal,
        removeGoal,
        goalSteps,
        getGoals,
        getGoalSteps,
        addSteps,
        updateStep,
        removeSteps,
        restoreSteps,
        addNote,
        attachFile,
        addRamble,
        renameRamble,
        removeRamble,
        restoreRamble,
        entriesIn,
        clearRamble,
        clearJournal,
        completeDebrief,
        entriesSince,
      }}>
      {children}
    </RambleContext.Provider>
  );
}

export function useRamble() {
  const ctx = useContext(RambleContext);
  if (!ctx) throw new Error('useRamble must be used within a RambleProvider');
  return ctx;
}
