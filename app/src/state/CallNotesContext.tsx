import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import {
  CALL_NOTES_KEY,
  isBlankNote,
  isCallNoteArray,
  MAX_NOTE_CHARS,
  MAX_TITLE_CHARS,
  newCallNoteId,
  type CallNote,
} from '@/services/callNotes';
import { isFrozen, loadJson, persist, type StoreSpec } from '@/services/persistentStore';
import { SYNC } from '@/services/sync/specs';
import { useStoreSync } from '@/services/sync/useStoreSync';

/**
 * The call-notes store. Hydrate-then-mirror through persistentStore like every
 * other store, and synced one document per note (see services/callNotes).
 *
 * The editor does NOT write here on every keystroke — it holds a draft and
 * commits after a pause (components/useDraft). This store rewrites its whole
 * array on each change and the sync engine pushes half a second later; typing
 * straight into it would do both several times a second for the length of a call.
 *
 * Mounted exactly once, in the root layout, for the reason Outreach is: a
 * second live instance's stale mirror would erase the other's writes.
 */

const NOTES_STORE: StoreSpec<CallNote[]> = {
  key: CALL_NOTES_KEY,
  fallback: [],
  version: 1,
  migrations: [(d) => d],
  validate: isCallNoteArray,
};

export interface CallNotePatch {
  title?: string;
  body?: string;
  /** `null` unfiles the note from its person. */
  contactId?: string | null;
}

interface CallNotesContextType {
  notes: CallNote[];
  ready: boolean;
  /** True when the stored notes could not be read; nothing is written while so. */
  dataFrozen: boolean;
  /**
   * Save a note. An unknown id creates it (the editor mints the id up front so
   * a draft has somewhere to land); a note that ends up blank is removed.
   */
  saveNote: (id: string, patch: CallNotePatch, startedAt?: string) => void;
  deleteNote: (id: string) => void;
  /** Unfile every note of a person who was deleted, keeping the words. */
  unfileContact: (contactId: string) => void;
}

const CallNotesContext = createContext<CallNotesContextType | null>(null);

export function CallNotesProvider({ children }: { children: ReactNode }) {
  const [notes, setNotes] = useState<CallNote[]>([]);
  const [ready, setReady] = useState(false);
  const [dataFrozen, setDataFrozen] = useState(false);
  const hydrated = useRef(false);

  useEffect(() => {
    let active = true;
    (async () => {
      const stored = await loadJson(NOTES_STORE);
      if (!active) return;
      setNotes(stored);
      setDataFrozen(isFrozen(CALL_NOTES_KEY));
      hydrated.current = true;
      setReady(true);
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (hydrated.current) persist(CALL_NOTES_KEY, notes);
  }, [notes]);

  useStoreSync(SYNC.callNotes, notes, setNotes, { hydrated: ready });

  const saveNote = useCallback<CallNotesContextType['saveNote']>((id, patch, startedAt) => {
    setNotes((prev) => {
      const now = new Date().toISOString();
      const existing = prev.find((n) => n.id === id);
      const base: CallNote = existing ?? { id, title: '', body: '', startedAt: startedAt ?? now, createdAt: now, updatedAt: now };
      const next: CallNote = {
        ...base,
        ...(patch.title !== undefined ? { title: patch.title.slice(0, MAX_TITLE_CHARS) } : {}),
        ...(patch.body !== undefined ? { body: patch.body.slice(0, MAX_NOTE_CHARS) } : {}),
        updatedAt: now,
      };
      if (patch.contactId === null) delete next.contactId;
      else if (patch.contactId !== undefined) next.contactId = patch.contactId;

      const unchanged =
        existing && existing.title === next.title && existing.body === next.body && existing.contactId === next.contactId;
      if (unchanged) return prev;
      const rest = prev.filter((n) => n.id !== id);
      if (isBlankNote(next)) return existing ? rest : prev;
      return [...rest, next];
    });
  }, []);

  const deleteNote = useCallback((id: string) => {
    setNotes((prev) => (prev.some((n) => n.id === id) ? prev.filter((n) => n.id !== id) : prev));
  }, []);

  const unfileContact = useCallback((contactId: string) => {
    setNotes((prev) => {
      if (!prev.some((n) => n.contactId === contactId)) return prev;
      const now = new Date().toISOString();
      return prev.map((n) => {
        if (n.contactId !== contactId) return n;
        const { contactId: _gone, ...rest } = n;
        return { ...rest, updatedAt: now };
      });
    });
  }, []);

  const value = useMemo(
    () => ({ notes, ready, dataFrozen, saveNote, deleteNote, unfileContact }),
    [notes, ready, dataFrozen, saveNote, deleteNote, unfileContact],
  );

  return <CallNotesContext.Provider value={value}>{children}</CallNotesContext.Provider>;
}

export function useCallNotes() {
  const ctx = useContext(CallNotesContext);
  if (!ctx) throw new Error('useCallNotes must be used within a CallNotesProvider');
  return ctx;
}

export { newCallNoteId };
