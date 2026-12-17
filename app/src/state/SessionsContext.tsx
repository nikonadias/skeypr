import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { SYNC } from '@/services/sync/specs';
import { useStoreSync } from '@/services/sync/useStoreSync';
import { isOpenSession, type Session, type SessionKind, type SessionSource } from '@/types/sessions';

/**
 * Tracked time Sessions (student mode) — how long assignments/study/commutes
 * ACTUALLY take, as opposed to CalendarEvents (planned time). AsyncStorage
 * persistence copied from RemindersContext. At most one session runs at a
 * time; starting a new one closes the previous.
 *
 * Sessions are started and stopped by the user (or by a voice command). There
 * is no commute detector any more — nothing here reads location or sensors.
 */

export interface StartSessionInput {
  kind: SessionKind;
  label: string;
  courseOrTag?: string;
  source?: SessionSource;
  linkedElementId?: string;
}

interface SessionsContextType {
  sessions: Session[];
  /** The currently-running session, if any. */
  activeSession: Session | null;
  ready: boolean;
  startSession: (input: StartSessionInput) => Session;
  /** Stop the given (or the active) session. Returns the closed session. */
  stopSession: (id?: string) => Session | null;
  /** Insert a fully-formed (already ended) session, e.g. auto commutes. */
  addSession: (s: Omit<Session, 'id'>) => Session;
  updateSession: (id: string, updates: Partial<Session>) => void;
  deleteSession: (id: string) => void;
  /** Delete everything, or only one kind (e.g. all commute data). */
  deleteAllSessions: (kind?: SessionKind) => void;
}

const SessionsContext = createContext<SessionsContextType | null>(null);

import {
  isObjectArray,
  loadJson,
  persist,
  type StoreSpec,
} from '@/services/persistentStore';
const STORAGE_KEY = 'skeypr_sessions';
const MAX_SESSIONS = 2000;

function id() {
  return `${Date.now()}_${Math.round(Math.random() * 1e6)}`;
}

/** Keep the in-memory list bounded too (persistence trims to the same cap). */
function trim(list: Session[]): Session[] {
  return list.length > MAX_SESSIONS ? list.slice(-MAX_SESSIONS) : list;
}

const SESSIONS_STORE: StoreSpec<Session[]> = {
  key: STORAGE_KEY, fallback: [], version: 1, migrations: [(d) => d], validate: isObjectArray,
};

export function SessionsProvider({ children }: { children: ReactNode }) {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [ready, setReady] = useState(false);
  const hydrated = useRef(false);
  const justHydrated = useRef(false);

  useEffect(() => {
    let active = true;
    (async () => {
      const s = await loadJson(SESSIONS_STORE);
      if (!active) return;
      setSessions(trim(s));
      hydrated.current = true;
      justHydrated.current = true;
      setReady(true);
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!hydrated.current) return;
    if (justHydrated.current) {
      // First run after hydration is the data we just loaded — skip the
      // redundant write-back of the identical blob on every launch.
      justHydrated.current = false;
      return;
    }
    persist(STORAGE_KEY, sessions);
  }, [sessions]);

  useStoreSync(SYNC.sessions, sessions, setSessions, { hydrated: ready });

  const startSession = useCallback((input: StartSessionInput): Session => {
    const now = new Date().toISOString();
    const session: Session = {
      id: id(),
      kind: input.kind,
      label: input.label.trim() || input.kind,
      courseOrTag: input.courseOrTag?.trim() || undefined,
      startedAt: now,
      source: input.source ?? 'manual',
      linkedElementId: input.linkedElementId,
    };
    setSessions((prev) =>
      trim([
        // Close any session still running — one activity at a time.
        ...prev.map((s) => (isOpenSession(s) ? { ...s, endedAt: now } : s)),
        session,
      ]),
    );
    return session;
  }, []);

  const stopSession = useCallback(
    (sid?: string): Session | null => {
      const target = sid
        ? sessions.find((s) => s.id === sid)
        : sessions.find(isOpenSession);
      if (!target || !isOpenSession(target)) return null;
      const closed = { ...target, endedAt: new Date().toISOString() };
      setSessions((prev) => prev.map((s) => (s.id === closed.id ? closed : s)));
      return closed;
    },
    [sessions],
  );

  const addSession = useCallback((s: Omit<Session, 'id'>): Session => {
    const session: Session = { ...s, id: id() };
    setSessions((prev) => trim([...prev, session]));
    return session;
  }, []);

  const updateSession = useCallback((sid: string, updates: Partial<Session>) => {
    setSessions((prev) => prev.map((s) => (s.id === sid ? { ...s, ...updates } : s)));
  }, []);

  const deleteSession = useCallback((sid: string) => {
    setSessions((prev) => prev.filter((s) => s.id !== sid));
  }, []);

  const deleteAllSessions = useCallback((kind?: SessionKind) => {
    setSessions((prev) => (kind ? prev.filter((s) => s.kind !== kind) : []));
  }, []);

  const activeSession = useMemo(() => sessions.find(isOpenSession) ?? null, [sessions]);

  const value = useMemo(
    () => ({
      sessions,
      activeSession,
      ready,
      startSession,
      stopSession,
      addSession,
      updateSession,
      deleteSession,
      deleteAllSessions,
    }),
    [
      sessions,
      activeSession,
      ready,
      startSession,
      stopSession,
      addSession,
      updateSession,
      deleteSession,
      deleteAllSessions,
    ],
  );

  return <SessionsContext.Provider value={value}>{children}</SessionsContext.Provider>;
}

export function useSessions() {
  const ctx = useContext(SessionsContext);
  if (!ctx) throw new Error('useSessions must be used within a SessionsProvider');
  return ctx;
}
