import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { liveMirror, loadSelected, mirrorDrafts, outsideWindow, saveSelected, serialRuns, type LinkedCalendarInfo, type LinkedProvider } from '@/services/linkedCalendar';
import { featureOn } from '@/lib/releaseChannel';
import { notionProvider } from '@/services/notionCalendar';
import { outlookProvider } from '@/services/outlookCalendar';
import { whoopProvider } from '@/services/whoop';
import { useCalendar } from '@/state/CalendarContext';
import { useLanguage } from '@/state/LanguageContext';

const SYNC_GAP_MS = 5 * 60 * 1000;

export interface LinkedState {
  provider: LinkedProvider;
  connected: boolean;
  calendars: LinkedCalendarInfo[];
  selected: string[];
  syncing: boolean;
  total: number | null;
  error: string | null;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  setSelected: (ids: string[]) => Promise<void>;
}

function useLinked(provider: LinkedProvider): LinkedState {
  const { events, addEvent, updateEvent, deleteEvent, ready } = useCalendar();
  const { t } = useLanguage();
  const tRef = useRef(t);
  const [connected, setConnected] = useState(false);
  const [calendars, setCalendars] = useState<LinkedCalendarInfo[]>([]);
  const [selected, setSelectedState] = useState<string[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [total, setTotal] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef({ events, addEvent, updateEvent, deleteEvent, calendars, selected });
  useEffect(() => {
    latest.current = { events, addEvent, updateEvent, deleteEvent, calendars, selected };
    tRef.current = t;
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
        setSyncing(true);
        try {
          const l = latest.current;
          const now = new Date();
          const drafts = await provider.events(l.calendars.filter((c) => l.selected.includes(c.id)), now, tRef.current);
          if (generation.current !== started) return;
          const { existing, ...store } = liveMirror(latest);
          const m = latest.current;
          const out = mirrorDrafts({
            prefix: provider.prefix,
            drafts,
            existing: existing(),
            ...store,
            // Aged out of the fetch window is not gone from the source; a calendar turned off still takes all of it.
            keep: (e) => !provider.rolling && outsideWindow(e.date, now) && m.selected.some((id) => e.externalId!.startsWith(`${provider.prefix}${id}|`)),
          });
          setTotal(out.total);
          setError(null);
        } catch (e) {
          if (generation.current === started) setError(e instanceof Error ? e.message : 'sync failed');
        } finally {
          setSyncing(false);
        }
      }),
    [provider],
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

  useEffect(() => {
    if (!provider.available) return;
    let alive = true;
    void (async () => {
      if (!(await provider.isConnected())) return;
      const ids = await loadSelected(provider.key);
      if (!alive) return;
      setConnected(true);
      setSelectedState(ids);
      try {
        setCalendars(await provider.list(tRef.current));
      } catch (e) {
        setError(e instanceof Error ? e.message : 'list failed');
      }
    })();
    return () => {
      alive = false;
    };
  }, [provider]);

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
      if (!(await provider.connect())) return;
      disconnected.current = false;
      setConnected(true);
      setCalendars(await provider.list(tRef.current));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'connect failed');
    }
  }, [provider]);

  const setSelected = useCallback(
    async (ids: string[]) => {
      setSelectedState(ids);
      await saveSelected(provider.key, ids);
    },
    [provider],
  );

  const disconnect = useCallback(async () => {
    // Any run in flight is abandoned first. No drafts: the mirror removes what came from here.
    generation.current += 1;
    disconnected.current = true;
    const m = latest.current;
    mirrorDrafts({ prefix: provider.prefix, drafts: [], existing: m.events, addEvent: m.addEvent, updateEvent: m.updateEvent, deleteEvent: m.deleteEvent });
    await provider.disconnect();
    await saveSelected(provider.key, []);
    setSelectedState([]);
    setCalendars([]);
    setConnected(false);
    setTotal(null);
  }, [provider]);

  return useMemo(
    () => ({ provider, connected, calendars, selected, syncing, total, error, connect, disconnect, setSelected }),
    [provider, connected, calendars, selected, syncing, total, error, connect, disconnect, setSelected],
  );
}

const LinkedCalendarsContext = createContext<LinkedState[] | null>(null);

export function LinkedCalendarsProvider({ children }: { children: ReactNode }) {
  const outlook = useLinked(outlookProvider);
  const notion = useLinked(notionProvider);
  const whoop = useLinked(whoopProvider);
  const value = useMemo(() => [outlook, notion, whoop].filter((s) => s.provider.available && featureOn(s.provider.key)), [outlook, notion, whoop]);
  return <LinkedCalendarsContext.Provider value={value}>{children}</LinkedCalendarsContext.Provider>;
}

export function useLinkedCalendars(): LinkedState[] {
  const ctx = useContext(LinkedCalendarsContext);
  if (!ctx) throw new Error('useLinkedCalendars must be used within a LinkedCalendarsProvider');
  return ctx;
}
