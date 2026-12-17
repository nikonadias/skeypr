import {
  isObjectArray,
  loadJson,
  persist,
  type StoreSpec,
} from '@/services/persistentStore';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import { dayKey } from '@/lib/calendarUtils';
import { SYNC } from '@/services/sync/specs';
import { useStoreSync } from '@/services/sync/useStoreSync';
import type { Habit } from '@/lib/types';

interface HabitsContextType {
  habits: Habit[];
  ready: boolean;
  addHabit: (h: { name: string; color: string; target: number }) => void;
  removeHabit: (id: string) => void;
  /** Manual habits: add one completion to today. */
  incrementToday: (id: string) => void;
  /** Set an exact value for today (the editor's number field). */
  setTodayValue: (id: string, value: number) => void;
}

const HabitsContext = createContext<HabitsContextType | null>(null);
const KEY = 'skeypr_habits';

/** v0 -> v1: guarantee every habit has a log object so downstream reads are safe. */
function normalizeHabits(data: unknown): unknown {
  if (!Array.isArray(data)) return data;
  return data.map((h) => {
    const habit = h as Record<string, unknown>;
    return {
      ...habit,
      log: typeof habit.log === 'object' && habit.log !== null ? habit.log : {},
    };
  });
}

const HABITS_STORE: StoreSpec<Habit[]> = {
  key: KEY, fallback: [], version: 1, migrations: [normalizeHabits], validate: isObjectArray,
};

function id() {
  return `${Date.now()}_${Math.round(Math.random() * 1e6)}`;
}

const defaultHabits: Habit[] = [
  { id: 'h_move', name: 'Move', color: '#3CD73E', target: 1, log: {}, createdAt: new Date(0).toISOString() },
];

export function HabitsProvider({ children }: { children: ReactNode }) {
  const [habits, setHabits] = useState<Habit[]>(defaultHabits);
  const [ready, setReady] = useState(false);
  const hydrated = useRef(false);

  useEffect(() => {
    let active = true;
    (async () => {
      const loaded = await loadJson(HABITS_STORE);
      if (active) {
        setHabits(loaded);
        hydrated.current = true;
        setReady(true);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (hydrated.current) persist(KEY, habits);
  }, [habits]);

  useStoreSync(SYNC.habits, habits, setHabits, { hydrated: ready });

  const addHabit: HabitsContextType['addHabit'] = (h) => {
    setHabits((prev) => [
      ...prev,
      { id: id(), name: h.name.trim(), color: h.color, target: h.target, log: {}, createdAt: new Date().toISOString() },
    ]);
  };
  const removeHabit = (hid: string) => setHabits((prev) => prev.filter((h) => h.id !== hid));

  const incrementToday = (hid: string) => {
    const k = dayKey(new Date());
    setHabits((prev) =>
      prev.map((h) => (h.id === hid ? { ...h, log: { ...(h.log ?? {}), [k]: ((h.log ?? {})[k] ?? 0) + 1 } } : h)),
    );
  };

  const setTodayValue = (hid: string, value: number) => {
    const k = dayKey(new Date());
    setHabits((prev) =>
      prev.map((h) => (h.id === hid ? { ...h, log: { ...h.log, [k]: value } } : h)),
    );
  };

  return (
    <HabitsContext.Provider value={{ habits, ready, addHabit, removeHabit, incrementToday, setTodayValue }}>
      {children}
    </HabitsContext.Provider>
  );
}

export function useHabits() {
  const ctx = useContext(HabitsContext);
  if (!ctx) throw new Error('useHabits must be used within a HabitsProvider');
  return ctx;
}
