import { remindersAsEvents } from '@/lib/remindersOnCalendar';
import { useReminders } from '@/state/RemindersContext';
import { dedupeForDisplay } from '@/lib/dedupeEvents';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { featureOn } from '@/lib/releaseChannel';
import type { CalendarEvent } from '@/lib/types';
import { healthAvailable, healthEvents, isHealthOn, readHealth, requestRead, saveHealthOn, withoutDirect, type HealthSession } from '@/services/appleHealth';
import { setSleepWindow } from '@/services/sleepWindow';
import { useCalendar } from '@/state/CalendarContext';
import { useLanguage } from '@/state/LanguageContext';

const READ_GAP_MS = 5 * 60 * 1000;

/**
 * What Apple Health holds, in this running app and nowhere else. See
 * src/services/appleHealth.ts. This context is imported by the calendar screens,
 * Settings and the Vault only; src/services/__tests__/appleHealth.test.ts fails if an AI,
 * sync, assistant, export, notification or widget file reaches for it.
 */
export interface AppleHealthState {
  available: boolean;
  on: boolean;
  /** For display. Never hand these to a store, a tx() call or an event detail screen. */
  shown: CalendarEvent[];
  /** The same, for the open Vault's day list. */
  sessions: HealthSession[];
  failed: boolean;
  turnOn: () => Promise<void>;
  turnOff: () => Promise<void>;
}

const OFF: AppleHealthState = { available: false, on: false, shown: [], sessions: [], failed: false, turnOn: async () => {}, turnOff: async () => {} };
const AppleHealthContext = createContext<AppleHealthState>(OFF);

export function AppleHealthProvider({ children }: { children: ReactNode }) {
  const { events } = useCalendar();
  const { t } = useLanguage();
  const available = useMemo(() => featureOn('health') && healthAvailable(), []);
  const [on, setOn] = useState(false);
  const [sessions, setSessions] = useState<HealthSession[]>([]);
  const [failed, setFailed] = useState(false);
  const lastRead = useRef(0);
  const live = useRef(false);

  const read = useCallback(async (force = false) => {
    const now = Date.now();
    if (!force && now - lastRead.current < READ_GAP_MS) return;
    lastRead.current = now;
    try {
      const got = await readHealth(new Date(now));
      if (live.current) {
        setSessions(got);
        setFailed(false);
      }
    } catch {
      // The store is encrypted while the phone is locked. What is on screen stays until the next read.
      if (live.current) setFailed(true);
    }
  }, []);

  useEffect(() => {
    if (!available) return;
    let alive = true;
    void isHealthOn().then((v) => {
      if (alive && v) setOn(true);
    });
    return () => {
      alive = false;
    };
  }, [available]);

  useEffect(() => {
    live.current = on;
    if (!on) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read only sets state after its await
    void read(true);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void read();
    });
    return () => sub.remove();
  }, [on, read]);

  const turnOn = useCallback(async () => {
    // Asked here and nowhere else, when the person turns it on. iOS never says what they chose.
    try {
      await requestRead();
      await saveHealthOn(true);
      setOn(true);
    } catch {
      setFailed(true);
    }
  }, []);

  const turnOff = useCallback(async () => {
    live.current = false;
    setOn(false);
    setSessions([]);
    setFailed(false);
    await saveHealthOn(false);
    await setSleepWindow(null);
  }, []);

  const shown = useMemo(() => healthEvents(withoutDirect(sessions, events), t), [sessions, events, t]);
  const visible = useMemo(() => withoutDirect(sessions, events), [sessions, events]);
  const value = useMemo(() => ({ available, on, shown, sessions: visible, failed, turnOn, turnOff }), [available, on, shown, visible, failed, turnOn, turnOff]);
  return <AppleHealthContext.Provider value={value}>{children}</AppleHealthContext.Provider>;
}

export function useAppleHealth(): AppleHealthState {
  return useContext(AppleHealthContext);
}

/** The person's events plus Apple Health, for drawing a calendar. Display only. */
export function useEventsOnScreen(events: CalendarEvent[], opts: { reminders?: boolean } = {}): CalendarEvent[] {
  const { shown } = useAppleHealth();
  const { reminders, categories } = useReminders();
  // The same holiday from two calendars is drawn once (see lib/dedupeEvents).
  const once = useMemo(() => dedupeForDisplay(events), [events]);
  // The calendar views ask for reminders too (see lib/remindersOnCalendar).
  const due = useMemo(() => (opts.reminders ? remindersAsEvents(reminders, categories) : []), [opts.reminders, reminders, categories]);
  return useMemo(() => (shown.length || due.length ? [...once, ...due, ...shown] : once), [once, due, shown]);
}
