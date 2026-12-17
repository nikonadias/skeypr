import { loadReminderNotifyDefault, presetValue, reminderNotifyDefault } from '@/lib/reminderNotifyDefault';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import type { Reminder, ReminderCategory } from '@/lib/types';
import {
  cancelNotification,
  cancelRemindersFor,
  rearmIntervalSeries,
  scheduleReminderNotification,
} from '@/services/notifications';
import { SYNC } from '@/services/sync/specs';
import { useStoreSync } from '@/services/sync/useStoreSync';

/**
 * Reminders are time-based to-dos (optionally recurring) that fire a notification.
 * Distinct from CalendarEvents (which occupy a visual block on the calendar) and
 * from Ramble journal notes. Categories are user-defined colored buckets, mirroring
 * the Elements/Signals pattern in CalendarContext. Ported from the old Capacitor app,
 * which defined the types but never shipped a store on this (Expo) port.
 */
interface RemindersContextType {
  reminders: Reminder[];
  categories: ReminderCategory[];
  ready: boolean;
  addReminder: (r: Omit<Reminder, 'id' | 'completed'> & { completed?: boolean }) => Reminder;
  updateReminder: (id: string, updates: Partial<Reminder>) => void;
  deleteReminder: (id: string) => void;
  toggleComplete: (id: string) => void;
  addCategory: (c: Omit<ReminderCategory, 'id'>) => void;
  updateCategory: (id: string, updates: Partial<ReminderCategory>) => void;
  deleteCategory: (id: string) => void;
}

const RemindersContext = createContext<RemindersContextType | null>(null);

import {
  isObjectArray,
  loadJson,
  persist,
  type StoreSpec,
} from '@/services/persistentStore';
const KEYS = {
  reminders: 'skeypr_reminders',
  categories: 'skeypr_reminder_categories',
} as const;

const defaultCategories: ReminderCategory[] = [
  { id: 'c_personal', name: 'Personal', color: '#90CAF9' },
  { id: 'c_work', name: 'Work', color: '#006400' },
  { id: 'c_health', name: 'Health', color: '#FF4500' },
];

function id() {
  return `${Date.now()}_${Math.round(Math.random() * 1e6)}`;
}

const REMINDERS_STORE: StoreSpec<Reminder[]> = {
  key: KEYS.reminders, fallback: [], version: 1, migrations: [(d) => d], validate: isObjectArray,
};
const CATEGORIES_STORE: StoreSpec<ReminderCategory[]> = {
  key: KEYS.categories, fallback: defaultCategories, version: 1, migrations: [(d) => d], validate: isObjectArray,
};

export function RemindersProvider({ children }: { children: ReactNode }) {
  useEffect(() => {
    void loadReminderNotifyDefault();
  }, []);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [categories, setCategories] = useState<ReminderCategory[]>(defaultCategories);
  const [ready, setReady] = useState(false);
  const hydrated = useRef(false);

  useEffect(() => {
    let active = true;
    (async () => {
      const [r, c] = await Promise.all([
        loadJson(REMINDERS_STORE),
        loadJson(CATEGORIES_STORE),
      ]);
      if (!active) return;
      setReminders(r);
      setCategories(c);
      hydrated.current = true;
      setReady(true);
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (hydrated.current) persist(KEYS.reminders, reminders);
  }, [reminders]);
  useEffect(() => {
    if (hydrated.current) persist(KEYS.categories, categories);
  }, [categories]);

  // Sync. A reminder that arrives from another device needs THIS device's
  // alarm: notificationId is device-only, so the incoming record has none;
  // schedule one and keep its id locally (the engine strips it before hashing,
  // so this write does not echo back up).
  useStoreSync(SYNC.reminders, reminders, setReminders, {
    hydrated: ready,
    onRemoteUpsert: (r) => {
      void cancelRemindersFor(r.id)
        .then(() => scheduleReminderNotification(r))
        .then((nid) => {
          if (nid) setReminders((prev) => prev.map((x) => (x.id === r.id ? { ...x, notificationId: nid } : x)));
        });
    },
    onRemoteDelete: (r) => {
      if (r.notificationId) void cancelNotification(r.notificationId);
      void cancelRemindersFor(r.id);
    },
  });
  useStoreSync(SYNC.reminderCategories, categories, setCategories, { hydrated: ready });

  // A series ("every 5 minutes until 6pm") and a bi-weekly or quarterly reminder
  // are dated fires laid out ahead, because iOS keeps only the 64 soonest pending
  // notifications and a calendar trigger cannot say them. Top them up once after
  // hydration and every time the app comes back to the foreground, which also
  // retires alarms for anything finished; the ref keeps the listener reading the
  // current list without re-subscribing on every change.
  const remindersRef = useRef(reminders);
  useEffect(() => {
    remindersRef.current = reminders;
  });
  useEffect(() => {
    if (!ready) return;
    void rearmIntervalSeries(remindersRef.current);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void rearmIntervalSeries(remindersRef.current);
    });
    return () => sub.remove();
  }, [ready]);

  const addReminder: RemindersContextType['addReminder'] = (r) => {
    // A reminder made without a Notify choice (by voice, by the Add agent)
    // takes the person's usual one, so every reminder alerts the same way.
    const usual = r.notifications ? undefined : presetValue(reminderNotifyDefault());
    const reminder: Reminder = { completed: false, ...r, ...(usual && usual.value > 0 ? { notifications: [usual] } : null), id: id() };
    setReminders((prev) => [...prev, reminder]);
    return reminder;
  };
  const updateReminder = (rid: string, updates: Partial<Reminder>) =>
    setReminders((prev) => prev.map((r) => (r.id === rid ? { ...r, ...updates } : r)));
  const deleteReminder = (rid: string) => {
    // Cancel the reminder's scheduled notifications so deletes never orphan an
    // alarm: the stored id first, then a sweep by reminder id, because a series
    // or a weekday set has many fires and the record only ever kept one id.
    const victim = reminders.find((r) => r.id === rid);
    if (victim?.notificationId) void cancelNotification(victim.notificationId);
    void cancelRemindersFor(rid);
    setReminders((prev) => prev.filter((r) => r.id !== rid));
  };
  const toggleComplete = (rid: string) => {
    const target = remindersRef.current.find((r) => r.id === rid);
    setReminders((prev) => prev.map((r) => (r.id === rid ? { ...r, completed: !r.completed } : r)));
    if (!target) return;
    // Done takes its alarm with it, however many fires it has; undone gets the
    // alarm back from the next occurrence.
    if (target.notificationId) void cancelNotification(target.notificationId);
    const swept = cancelRemindersFor(rid);
    if (target.completed) {
      void swept
        .then(() => scheduleReminderNotification({ ...target, completed: false, notificationId: undefined }))
        .then((nid) => {
          // Toggled back while that ran: the alarm goes again.
          if (remindersRef.current.find((r) => r.id === rid)?.completed) return cancelRemindersFor(rid);
          setReminders((prev) => prev.map((r) => (r.id === rid ? { ...r, notificationId: nid ?? undefined } : r)));
          return undefined;
        });
    }
  };

  const addCategory: RemindersContextType['addCategory'] = (c) =>
    setCategories((prev) => [...prev, { ...c, id: id() }]);
  const updateCategory = (cid: string, updates: Partial<ReminderCategory>) =>
    setCategories((prev) => prev.map((c) => (c.id === cid ? { ...c, ...updates } : c)));
  const deleteCategory = (cid: string) =>
    setCategories((prev) => prev.filter((c) => c.id !== cid));

  return (
    <RemindersContext.Provider
      value={{
        reminders,
        categories,
        ready,
        addReminder,
        updateReminder,
        deleteReminder,
        toggleComplete,
        addCategory,
        updateCategory,
        deleteCategory,
      }}>
      {children}
    </RemindersContext.Provider>
  );
}

export function useReminders() {
  const ctx = useContext(RemindersContext);
  if (!ctx) throw new Error('useReminders must be used within a RemindersProvider');
  return ctx;
}
