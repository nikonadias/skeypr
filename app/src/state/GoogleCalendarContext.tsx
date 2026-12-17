import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { googleAvailable } from '@/services/googleSignIn';
import { liveMirror, mirrorDrafts, serialRuns } from '@/services/linkedCalendar';
import {
  connectGoogleCalendar,
  GCAL_PREFIX,
  disconnectGoogleCalendar,
  isGoogleCalendarConnected,
  listGoogleCalendars,
  loadGoogleSelected,
  mirrorGoogleCalendars,
  saveGoogleSelected,
  type GoogleCalendarInfo,
} from '@/services/googleCalendar';
import { useCalendar } from '@/state/CalendarContext';

/** Foreground syncs closer together than this are skipped; Google rate limits, and nothing moves that fast. */
const SYNC_GAP_MS = 5 * 60 * 1000;

/**
 * Google Calendar signed in directly. Mounted once inside CalendarProvider;
 * keeps the chosen calendars current on launch, on return to the foreground,
 * and whenever the selection changes, so nothing is imported by hand.
 */
interface GoogleCalendarContextType {
  available: boolean;
  connected: boolean;
  calendars: GoogleCalendarInfo[];
  selected: string[];
  syncing: boolean;
  total: number | null;
  /** Why the last connect or sync failed, in the words of the error. */
  error: string | null;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  setSelected: (ids: string[]) => Promise<void>;
}

const GoogleCalendarContext = createContext<GoogleCalendarContextType | null>(null);

export function GoogleCalendarProvider({ children }: { children: ReactNode }) {
  const { events, addEvent, updateEvent, deleteEvent, ready } = useCalendar();
  const [connected, setConnected] = useState(false);
  const [calendars, setCalendars] = useState<GoogleCalendarInfo[]>([]);
  const [selected, setSelectedState] = useState<string[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [total, setTotal] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const latest = useRef({ events, addEvent, updateEvent, deleteEvent, calendars, selected });
  useEffect(() => {
    latest.current = { events, addEvent, updateEvent, deleteEvent, calendars, selected };
  });
  const lastSync = useRef(0);
  // Bumped on disconnect, so a fetch still in flight changes nothing after it.
  const generation = useRef(0);
  const disconnected = useRef(false);

  const runSync = useMemo(
    () =>
      serialRuns(async () => {
        if (disconnected.current) return;
        const started = generation.current;
        const stale = () => generation.current !== started;
        const l = latest.current;
        let failure: string | null = null as string | null;
        setSyncing(true);
        try {
          const out = await mirrorGoogleCalendars({
            selected: l.selected,
            calendars: l.calendars,
            ...liveMirror(latest),
            cancelled: stale,
            onCalendarError: (_id, e) => {
              failure = e instanceof Error ? e.message : 'sync failed';
            },
          });
          if (stale()) return;
          setTotal(out.total);
          setError(failure);
        } catch (e) {
          if (!stale()) setError(e instanceof Error ? e.message : 'sync failed');
        } finally {
          setSyncing(false);
        }
      }),
    [],
  );

  const sync = useCallback(
    async (force = false) => {
      const now = Date.now();
      if (!force && now - lastSync.current < SYNC_GAP_MS) return;
      lastSync.current = now;
      await runSync();
    },
    [runSync],
  );

  const refreshList = useCallback(async () => {
    const list = await listGoogleCalendars();
    setCalendars(list);
    // A calendar no longer on the account has no switch left to turn it off,
    // and every sync would fail on it. The list came back whole, so drop it.
    setSelectedState((prev) => {
      const kept = prev.filter((id) => list.some((c) => c.id === id));
      if (kept.length === prev.length) return prev;
      void saveGoogleSelected(kept);
      return kept;
    });
  }, []);

  useEffect(() => {
    if (!googleAvailable) return;
    let alive = true;
    void (async () => {
      if (!(await isGoogleCalendarConnected())) return;
      const ids = await loadGoogleSelected();
      if (!alive) return;
      setConnected(true);
      setSelectedState(ids);
      await refreshList().catch((e) => setError(e instanceof Error ? e.message : 'list failed'));
    })();
    return () => {
      alive = false;
    };
  }, [refreshList]);

  useEffect(() => {
    if (!connected || !ready || calendars.length === 0) return;
    void sync(true);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void sync();
    });
    return () => sub.remove();
  }, [connected, ready, calendars.length, selected, sync]);

  const connect = useCallback(async () => {
    setError(null);
    try {
      if (!(await connectGoogleCalendar())) return;
      disconnected.current = false;
      setConnected(true);
      await refreshList();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'connect failed');
    }
  }, [refreshList]);

  const setSelected = useCallback(async (ids: string[]) => {
    setSelectedState(ids);
    await saveGoogleSelected(ids);
  }, []);

  const disconnect = useCallback(async () => {
    // Any run in flight is abandoned first, then no drafts removes what came from Google.
    generation.current += 1;
    disconnected.current = true;
    const m = latest.current;
    mirrorDrafts({ prefix: GCAL_PREFIX, drafts: [], existing: m.events, addEvent: m.addEvent, updateEvent: m.updateEvent, deleteEvent: m.deleteEvent });
    await disconnectGoogleCalendar();
    setSelectedState([]);
    setCalendars([]);
    setConnected(false);
    setTotal(null);
  }, []);

  const value = useMemo<GoogleCalendarContextType>(
    () => ({ available: googleAvailable, connected, calendars, selected, syncing, total, error, connect, disconnect, setSelected }),
    [connected, calendars, selected, syncing, total, error, connect, disconnect, setSelected],
  );
  return <GoogleCalendarContext.Provider value={value}>{children}</GoogleCalendarContext.Provider>;
}

export function useGoogleCalendar(): GoogleCalendarContextType {
  const ctx = useContext(GoogleCalendarContext);
  if (!ctx) throw new Error('useGoogleCalendar must be used within a GoogleCalendarProvider');
  return ctx;
}
