import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import {
  askCalendarPermission,
  calendarPermission,
  deviceCalendarsSupported,
  listDeviceCalendars,
  loadSelected,
  mirrorDeviceCalendars,
  saveSelected,
  type DeviceCalendar,
  type MirrorResult,
} from '@/services/deviceCalendars';
import { liveMirror, serialRuns } from '@/services/linkedCalendar';
import { useCalendar } from '@/state/CalendarContext';

/**
 * The phone's own calendars (EventKit), mirrored into Skeypr for the ones the
 * person switched on. Mounted once inside CalendarProvider, like the feeds:
 * it syncs on launch, on every return to the foreground, and whenever the
 * selection changes.
 */
interface DeviceCalendarsContextType {
  supported: boolean;
  permission: 'granted' | 'denied' | 'undetermined' | 'unknown';
  calendars: DeviceCalendar[];
  selected: string[];
  syncing: boolean;
  last: MirrorResult | null;
  /** Ask iOS for access, then list the calendars. True when granted. */
  connect: () => Promise<boolean>;
  setSelected: (ids: string[]) => Promise<void>;
  sync: () => Promise<void>;
}

const DeviceCalendarsContext = createContext<DeviceCalendarsContextType | null>(null);

export function DeviceCalendarsProvider({ children }: { children: ReactNode }) {
  const { events, addEvent, updateEvent, deleteEvent, ready } = useCalendar();
  const supported = deviceCalendarsSupported();
  const [permission, setPermission] = useState<DeviceCalendarsContextType['permission']>('unknown');
  const [calendars, setCalendars] = useState<DeviceCalendar[]>([]);
  const [selected, setSelectedState] = useState<string[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [last, setLast] = useState<MirrorResult | null>(null);
  const [hydrated, setHydrated] = useState(false);

  const latest = useRef({ events, addEvent, updateEvent, deleteEvent, calendars, selected });
  useEffect(() => {
    latest.current = { events, addEvent, updateEvent, deleteEvent, calendars, selected };
  });

  const refreshList = useCallback(async () => {
    try {
      setCalendars(await listDeviceCalendars());
    } catch {
      setCalendars([]);
    }
  }, []);

  useEffect(() => {
    if (!supported) {
      setHydrated(true);
      return;
    }
    let alive = true;
    void (async () => {
      const [perm, ids] = await Promise.all([calendarPermission(), loadSelected()]);
      if (!alive) return;
      setPermission(perm);
      setSelectedState(ids);
      if (perm === 'granted') await refreshList();
      if (alive) setHydrated(true);
    })();
    return () => {
      alive = false;
    };
  }, [supported, refreshList]);

  const runMirror = useMemo(
    () =>
      serialRuns(async () => {
        const { calendars: cals, selected: ids } = latest.current;
        setSyncing(true);
        try {
          setLast(await mirrorDeviceCalendars({ selected: ids, calendars: cals, ...liveMirror(latest) }));
        } catch {
          // EventKit hiccup: keep what is on screen, the next foreground tries again.
        } finally {
          setSyncing(false);
        }
      }),
    [],
  );

  const sync = useCallback(async () => {
    if (!supported || permission !== 'granted') return;
    await runMirror();
  }, [supported, permission, runMirror]);

  // Launch, foreground, and every change of selection.
  const syncRef = useRef(sync);
  useEffect(() => {
    syncRef.current = sync;
  });
  useEffect(() => {
    if (!hydrated || !ready || permission !== 'granted') return;
    void syncRef.current();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void syncRef.current();
    });
    return () => sub.remove();
  }, [hydrated, ready, permission, selected]);

  const connect = useCallback(async () => {
    const ok = await askCalendarPermission();
    setPermission(ok ? 'granted' : 'denied');
    if (ok) await refreshList();
    return ok;
  }, [refreshList]);

  const setSelected = useCallback(async (ids: string[]) => {
    setSelectedState(ids);
    await saveSelected(ids);
  }, []);

  const value = useMemo<DeviceCalendarsContextType>(
    () => ({ supported, permission, calendars, selected, syncing, last, connect, setSelected, sync }),
    [supported, permission, calendars, selected, syncing, last, connect, setSelected, sync],
  );
  return <DeviceCalendarsContext.Provider value={value}>{children}</DeviceCalendarsContext.Provider>;
}

export function useDeviceCalendars(): DeviceCalendarsContextType {
  const ctx = useContext(DeviceCalendarsContext);
  if (!ctx) throw new Error('useDeviceCalendars must be used within a DeviceCalendarsProvider');
  return ctx;
}
