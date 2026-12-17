import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import type { CalendarEvent, Element, Signal } from '@/lib/types';
import { cancelNotification } from '@/services/notifications';
import { SYNC } from '@/services/sync/specs';
import { useStoreSync } from '@/services/sync/useStoreSync';

interface CalendarContextType {
  events: CalendarEvent[];
  elements: Element[];
  signals: Signal[];
  ready: boolean;
  addEvent: (event: Omit<CalendarEvent, 'id'>) => CalendarEvent;
  updateEvent: (id: string, event: Partial<CalendarEvent>) => void;
  deleteEvent: (id: string) => void;
  setElements: React.Dispatch<React.SetStateAction<Element[]>>;
  setSignals: React.Dispatch<React.SetStateAction<Signal[]>>;
}

const CalendarContext = createContext<CalendarContextType | null>(null);

import {
  isObjectArray,
  loadJson,
  persist,
  type StoreSpec,
} from '@/services/persistentStore';
const KEYS = {
  events: 'skeypr_events',
  elements: 'skeypr_elements',
  signals: 'skeypr_signals',
} as const;

const defaultElements: Element[] = [
  { id: '1', color: '#191970', name: 'Sleep', desc: 'Mark your sleep schedule.', schedules: [{ id: '1', activeDays: ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'], timeRanges: [{ startTime: '22:00', endTime: '06:00' }] }] },
  { id: '2', color: '#A2CFFE', name: 'Self-Care', desc: 'Hygiene and self-care.', schedules: [{ id: '1', activeDays: ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'], timeRanges: [{ startTime: '07:00', endTime: '08:00' }] }] },
  { id: '3', color: '#FCD12A', name: 'Gym', desc: 'Physical training.', schedules: [{ id: '1', activeDays: ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'], timeRanges: [{ startTime: '06:00', endTime: '07:00' }] }] },
  { id: '4', color: '#505050', name: 'Commute', desc: 'Daily travel time.', schedules: [{ id: '1', activeDays: ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'], timeRanges: [{ startTime: '08:00', endTime: '09:00' }, { startTime: '17:00', endTime: '18:00' }] }] },
  { id: '5', color: '#FF8700', name: 'Meals', desc: 'Breakfast, lunch, and dinner.', schedules: [{ id: '1', activeDays: ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'], timeRanges: [{ startTime: '07:30', endTime: '08:00' }, { startTime: '12:00', endTime: '13:00' }, { startTime: '18:30', endTime: '19:30' }] }] },
  { id: '6', color: '#004225', name: 'Work', desc: 'Main work or school hours.', schedules: [{ id: '1', activeDays: ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'], timeRanges: [{ startTime: '09:00', endTime: '17:00' }] }] },
  { id: '7', color: '#CC0000', name: 'Leisure', desc: 'Free time and hobbies.', schedules: [{ id: '1', activeDays: ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'], timeRanges: [{ startTime: '19:30', endTime: '21:00' }] }] },
];

const defaultSignals: Signal[] = [
  { id: '1', color: '#A2CFFE', name: 'Medical', desc: 'Doctor appointments.' },
  { id: '2', color: '#FF8700', name: 'Social', desc: 'Parties and friends.' },
  { id: '3', color: '#CC0000', name: 'Urgent', desc: 'Deadlines and urgent tasks.' },
  { id: '4', color: '#191970', name: 'Creative', desc: 'Art and brainstorming.' },
  { id: '5', color: '#004225', name: 'Family', desc: 'Events at home.' },
  { id: '6', color: '#FCD12A', name: 'Date', desc: 'Anniversaries and romance.' },
  { id: '7', color: '#505050', name: 'Finance', desc: 'Paydays' },
];

const EVENTS_STORE: StoreSpec<CalendarEvent[]> = {
  key: KEYS.events, fallback: [], version: 1, migrations: [(d) => d], validate: isObjectArray,
};
const ELEMENTS_STORE: StoreSpec<Element[]> = {
  key: KEYS.elements, fallback: defaultElements, version: 1, migrations: [(d) => d], validate: isObjectArray,
};
const SIGNALS_STORE: StoreSpec<Signal[]> = {
  key: KEYS.signals, fallback: defaultSignals, version: 1, migrations: [(d) => d], validate: isObjectArray,
};

// Makes ids from one synchronous loop distinct whatever the clock and random do.
let idSeq = 0;

export function CalendarProvider({ children }: { children: ReactNode }) {
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [elements, setElements] = useState<Element[]>(defaultElements);
  const [signals, setSignals] = useState<Signal[]>(defaultSignals);
  const [ready, setReady] = useState(false);
  // Guard so we don't persist the initial defaults back over loaded data before hydration finishes.
  const hydrated = useRef(false);

  // Hydrate from storage on mount.
  useEffect(() => {
    let active = true;
    (async () => {
      const [e, el, sg] = await Promise.all([
        loadJson(EVENTS_STORE),
        loadJson(ELEMENTS_STORE),
        loadJson(SIGNALS_STORE),
      ]);
      if (!active) return;
      setEvents(e);
      setElements(el);
      setSignals(sg);
      hydrated.current = true;
      setReady(true);
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (hydrated.current) persist(KEYS.events, events);
  }, [events]);
  useEffect(() => {
    if (hydrated.current) persist(KEYS.elements, elements);
  }, [elements]);
  useEffect(() => {
    if (hydrated.current) persist(KEYS.signals, signals);
  }, [signals]);

  // Sync, once hydrated. An event deleted on another device takes its alarm
  // on this one with it.
  useStoreSync(SYNC.events, events, setEvents, {
    hydrated: ready,
    onRemoteDelete: (e) => {
      if (e.notificationId) void cancelNotification(e.notificationId);
    },
  });
  useStoreSync(SYNC.elements, elements, setElements, { hydrated: ready });
  useStoreSync(SYNC.signals, signals, setSignals, { hydrated: ready });

  const addEvent = (event: Omit<CalendarEvent, 'id'>): CalendarEvent => {
    const newEvent: CalendarEvent = { ...event, id: `${Date.now()}_${Math.round(Math.random() * 1e6)}_${++idSeq}` };
    setEvents((prev) => [...prev, newEvent]);
    return newEvent;
  };

  const updateEvent = (id: string, updates: Partial<CalendarEvent>) => {
    setEvents((prev) => prev.map((e) => (e.id === id ? { ...e, ...updates } : e)));
  };

  const deleteEvent = (id: string) => {
    // Cancel the event's scheduled notification so deletes never orphan an alarm.
    const victim = events.find((e) => e.id === id);
    if (victim?.notificationId) void cancelNotification(victim.notificationId);
    setEvents((prev) => prev.filter((e) => e.id !== id));
  };

  return (
    <CalendarContext.Provider
      value={{ events, elements, signals, ready, addEvent, updateEvent, deleteEvent, setElements, setSignals }}>
      {children}
    </CalendarContext.Provider>
  );
}

export function useCalendar() {
  const context = useContext(CalendarContext);
  if (!context) {
    throw new Error('useCalendar must be used within a CalendarProvider');
  }
  return context;
}
