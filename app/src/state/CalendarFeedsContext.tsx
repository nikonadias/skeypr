import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import {
  feedsNeedingSync,
  findExistingFeed,
  isValidFeedUrl,
  makeFeed,
  normalizeFeedUrl,
  SYNC_INTERVAL_HOURS,
  type CalendarFeed,
} from '@/services/calendarFeeds';
import {
  duplicateFeedIds,
  duplicateImportIds,
  eventsOfFeed,
  FEED_WINDOW_DAYS,
  feedEventPrefix,
  fetchICS,
  importEventsFromICS,
} from '@/services/icsImport';
import { moveEventAlarm } from '@/services/notifications';
import {
  isObjectArray,
  loadStore,
  saveStore,
  type StoreSpec,
} from '@/services/persistentStore';
import { SYNC } from '@/services/sync/specs';
import { useStoreSync } from '@/services/sync/useStoreSync';
import { getOnboardingFlags } from '@/lib/onboardingFlags';
import { holidayFeedUrl, regionalPreset } from '@/services/holidayCalendars';
import { useCalendar } from '@/state/CalendarContext';

/**
 * Calendar feed subscriptions store.
 *
 * Turns the one-shot .ics import into a service: many feeds, refreshed on their
 * own when stale and whenever the app comes back to the foreground, with the
 * sync state exposed so the UI can show "up to date" vs "quietly broken".
 */

export const CALENDAR_FEEDS_KEY = 'skeypr_calendar_feeds';
/** The pre-service single-URL key. Migrated into a real feed, then left alone. */
const LEGACY_URL_KEY = 'skeypr_ics_url';
/**
 * Device only: feed id to when its last sync began, cleared when it ends. An
 * entry at launch means a sync never finished, and one that killed the app
 * must not run again at every launch.
 */
export const FEED_ATTEMPTS_KEY = 'skeypr_feed_attempts';

async function readAttempts(): Promise<Record<string, string>> {
  try {
    const raw = await AsyncStorage.getItem(FEED_ATTEMPTS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

async function markAttempt(id: string, at: string | null): Promise<void> {
  try {
    const all = await readAttempts();
    if (at) all[id] = at;
    else delete all[id];
    await AsyncStorage.setItem(FEED_ATTEMPTS_KEY, JSON.stringify(all));
  } catch {
    // The back off is a guard, never a reason for a sync to fail.
  }
}

/** Automatic syncs only: a person pressing refresh always gets one. */
export function backedOff(attemptAt: string | undefined, now: Date = new Date()): boolean {
  const at = attemptAt ? Date.parse(attemptAt) : NaN;
  return Number.isFinite(at) && now.getTime() - at < SYNC_INTERVAL_HOURS * 3_600_000;
}

const FEEDS_STORE: StoreSpec<CalendarFeed[]> = {
  key: CALENDAR_FEEDS_KEY,
  fallback: [],
  version: 1,
  migrations: [(d) => d],
  validate: isObjectArray,
};

export interface SyncOutcome {
  ok: boolean;
  added: number;
  skipped: number;
  error?: string;
}

interface CalendarFeedsContextType {
  feeds: CalendarFeed[];
  ready: boolean;
  /** Ids currently syncing, so each row can show its own spinner. */
  syncing: string[];
  /** True when the store failed to load and is frozen read-only. */
  dataFrozen: boolean;
  addFeed: (url: string, label?: string) => Promise<SyncOutcome & { feedId?: string }>;
  /** Its events stay unless asked: the panel says so today. */
  removeFeed: (id: string, opts?: { removeEvents?: boolean }) => void;
  renameFeed: (id: string, label: string) => void;
  setEnabled: (id: string, enabled: boolean) => void;
  syncFeed: (id: string) => Promise<SyncOutcome>;
  syncAll: () => Promise<void>;
}

const CalendarFeedsContext = createContext<CalendarFeedsContextType | null>(null);

function feedId(): string {
  return `feed_${Date.now()}_${Math.round(Math.random() * 1e6)}`;
}

export function CalendarFeedsProvider({ children }: { children: ReactNode }) {
  const { events, addEvent, updateEvent, deleteEvent } = useCalendar();
  const [feeds, setFeeds] = useState<CalendarFeed[]>([]);
  const [ready, setReady] = useState(false);
  const [syncing, setSyncing] = useState<string[]>([]);
  const [dataFrozen, setDataFrozen] = useState(false);
  const hydrated = useRef(false);
  const writable = useRef(true);

  // Latest events/addEvent for the sync routine without making it a dependency
  // (a resubscribe on every calendar change would restart syncs mid-flight).
  // Written in an effect, not during render: a render React discards or replays
  // would otherwise leave the ref pointing at a version of the calendar that was
  // never committed.
  const calendarRef = useRef({ events, addEvent, updateEvent, deleteEvent });
  useEffect(() => {
    calendarRef.current = { events, addEvent, updateEvent, deleteEvent };
  });
  const inFlight = useRef(new Map<string, Promise<SyncOutcome>>());

  useEffect(() => {
    let active = true;
    (async () => {
      const loaded = await loadStore(FEEDS_STORE);
      if (!active) return;
      writable.current = loaded.writable;
      setDataFrozen(!loaded.writable);

      let initial = loaded.value;
      // A new person starts with the holidays where their phone is (Eli,
      // 2026-10-31). Only on a first launch (the tour not yet done), so nobody
      // who already runs Skeypr wakes up to a calendar they did not add.
      if (loaded.writable && initial.length === 0) {
        try {
          const flags = await getOnboardingFlags();
          const home = regionalPreset();
          if (!flags.tourDone && home) {
            // The same id on every install, so a reinstall that signs in meets
            // its old row instead of adding another.
            const url = holidayFeedUrl(home.googleId);
            initial = [makeFeed(url, { id: `feed_preset_${feedEventPrefix(url).slice(4, -1)}`, label: home.label })];
          }
        } catch {
          // no region, no preset
        }
      }
      // One-time migration: users who set up the old single-URL import keep it.
      if (loaded.writable && initial.length === 0) {
        try {
          const legacy = await AsyncStorage.getItem(LEGACY_URL_KEY);
          if (legacy && isValidFeedUrl(legacy)) {
            initial = [makeFeed(legacy, { id: feedId() })];
          }
        } catch {
          // A missing legacy key is the normal case, not an error.
        }
      }
      if (!active) return;
      setFeeds(initial);
      hydrated.current = true;
      setReady(true);
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (hydrated.current && writable.current) saveStore(FEEDS_STORE, feeds);
  }, [feeds]);

  // Sync the subscriptions; each device fetches on its own schedule (lastSyncedAt is localOnly).
  useStoreSync(SYNC.calendarFeeds, feeds, setFeeds, { hydrated: ready });

  // Two installs of one feed union on sign in, since their ids differ. Collapse
  // to one row and one copy of each event, the same pick on every device.
  useEffect(() => {
    if (!ready) return;
    const extra = duplicateFeedIds(feeds);
    if (extra.length > 0) setFeeds((prev) => prev.filter((f) => !extra.includes(f.id)));
  }, [feeds, ready]);
  useEffect(() => {
    if (!ready) return;
    for (const id of duplicateImportIds(events)) calendarRef.current.deleteEvent(id);
  }, [events, ready]);

  const patchFeed = useCallback((id: string, patch: Partial<CalendarFeed>) => {
    setFeeds((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  }, []);

  /** Fetch + import one feed. Records success/failure on the feed itself so the
   *  UI can render state rather than the user guessing. */
  const runSync = useCallback(
    (feed: CalendarFeed): Promise<SyncOutcome> => {
      // Launch and foreground can land together; two passes would both add.
      const running = inFlight.current.get(feed.id);
      if (running) return running;
      const run = (async (): Promise<SyncOutcome> => {
        setSyncing((prev) => (prev.includes(feed.id) ? prev : [...prev, feed.id]));
        await markAttempt(feed.id, new Date().toISOString());
        try {
          const ics = await fetchICS(feed.url);
          const { events: current, addEvent: add, updateEvent: update, deleteEvent: remove } = calendarRef.current;
          const res = importEventsFromICS({
            ics,
            color: feed.color,
            existing: current,
            addEvent: add,
            updateEvent: update,
            deleteEvent: remove,
            feedPrefix: feedEventPrefix(feed.url),
            until: new Date(Date.now() + FEED_WINDOW_DAYS * 86_400_000),
          });
          for (const moved of res.moved ?? []) {
            const nid = await moveEventAlarm(moved);
            calendarRef.current.updateEvent(moved.id, { notificationId: nid ?? undefined });
          }
          patchFeed(feed.id, {
            lastSyncedAt: new Date().toISOString(),
            lastAdded: res.added,
            lastError: null,
          });
          return { ok: true, added: res.added, skipped: res.skipped };
        } catch (e) {
          const error = e instanceof Error ? e.message : 'Could not reach that calendar.';
          // Keep lastSyncedAt: "last worked at X, currently failing" is more
          // useful to the user than blanking the history on one bad network call.
          patchFeed(feed.id, { lastError: error });
          return { ok: false, added: 0, skipped: 0, error };
        } finally {
          await markAttempt(feed.id, null);
          inFlight.current.delete(feed.id);
          setSyncing((prev) => prev.filter((x) => x !== feed.id));
        }
      })();
      inFlight.current.set(feed.id, run);
      return run;
    },
    [patchFeed],
  );

  const addFeed = useCallback(
    async (url: string, label?: string) => {
      const normalized = normalizeFeedUrl(url);
      if (!isValidFeedUrl(normalized)) {
        return { ok: false, added: 0, skipped: 0, error: 'invalid-url' };
      }
      const existing = findExistingFeed(feeds, normalized);
      if (existing) {
        const outcome = await runSync(existing);
        return { ...outcome, feedId: existing.id };
      }
      const feed = makeFeed(normalized, { id: feedId(), label });
      setFeeds((prev) => [...prev, feed]);
      // Sync immediately: a subscription that shows nothing until some later
      // background pass reads as broken.
      const outcome = await runSync(feed);
      return { ...outcome, feedId: feed.id };
    },
    [feeds, runSync],
  );

  const syncFeed = useCallback(
    async (id: string) => {
      const feed = feeds.find((f) => f.id === id);
      if (!feed) return { ok: false, added: 0, skipped: 0, error: 'not-found' };
      return runSync(feed);
    },
    [feeds, runSync],
  );

  const syncAll = useCallback(async () => {
    const attempts = await readAttempts();
    const due = feedsNeedingSync(feeds).filter((f) => !backedOff(attempts[f.id]));
    for (const feed of due) {
      // Sequential on purpose — several providers rate-limit, and a phone on
      // cellular does not benefit from parallel feed fetches.
      await runSync(feed);
    }
  }, [feeds, runSync]);

  const removeFeed = useCallback(
    (id: string, opts?: { removeEvents?: boolean }) => {
      const feed = feeds.find((f) => f.id === id);
      if (feed && opts?.removeEvents) {
        const { events: current, deleteEvent: remove } = calendarRef.current;
        for (const e of eventsOfFeed(current, feed.url)) remove(e.id);
      }
      setFeeds((prev) => prev.filter((f) => f.id !== id));
    },
    [feeds],
  );

  const renameFeed = useCallback(
    (id: string, label: string) => patchFeed(id, { label: label.trim() || 'Calendar feed' }),
    [patchFeed],
  );

  const setEnabled = useCallback(
    (id: string, enabled: boolean) => patchFeed(id, { enabled }),
    [patchFeed],
  );

  // Refresh stale feeds once after hydration, then whenever the app returns to
  // the foreground — the moment a user is most likely to look at their agenda.
  const syncAllRef = useRef(syncAll);
  useEffect(() => {
    syncAllRef.current = syncAll;
  });
  useEffect(() => {
    if (!ready) return;
    void syncAllRef.current();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void syncAllRef.current();
    });
    return () => sub.remove();
  }, [ready]);

  return (
    <CalendarFeedsContext.Provider
      value={{
        feeds,
        ready,
        syncing,
        dataFrozen,
        addFeed,
        removeFeed,
        renameFeed,
        setEnabled,
        syncFeed,
        syncAll,
      }}
    >
      {children}
    </CalendarFeedsContext.Provider>
  );
}

export function useCalendarFeeds(): CalendarFeedsContextType {
  const ctx = useContext(CalendarFeedsContext);
  if (!ctx) throw new Error('useCalendarFeeds must be used inside CalendarFeedsProvider');
  return ctx;
}
