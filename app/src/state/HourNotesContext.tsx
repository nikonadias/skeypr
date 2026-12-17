import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  isObjectArray,
  loadJson,
  persist,
  type StoreSpec,
} from '@/services/persistentStore';
import { SYNC } from '@/services/sync/specs';
import { useStoreSync } from '@/services/sync/useStoreSync';
import {
  copyAsync,
  deleteAsync,
  documentDirectory,
  makeDirectoryAsync,
} from 'expo-file-system/legacy';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import {
  attachmentFileName,
  findNote,
  hourNoteId,
  isEmptyNote,
  sanitizeAttachmentName,
  type HourAttachment,
  type HourNote,
} from '@/services/hourNotes';

/**
 * Hour-note store: one note (text + attachments) per hour per day, persisted
 * with the same hydrate-then-mirror pattern as the other contexts.
 *
 * Attachments are COPIED into the app's document directory. The picker hands
 * back a cache URI, and the OS clears the cache whenever it likes — keeping the
 * original URI would leave notes pointing at files that vanish. Copies are
 * deleted when their attachment or note is removed, so the directory does not
 * grow forever.
 */

const KEY = 'skeypr_hour_notes';

const NOTES_STORE: StoreSpec<HourNote[]> = {
  key: KEY, fallback: [], version: 1, migrations: [(d) => d], validate: isObjectArray,
};
const ATTACHMENT_DIR = `${documentDirectory ?? ''}hour-attachments/`;

export interface PickedFile {
  uri: string;
  name?: string;
  mimeType?: string;
  size?: number;
}

interface HourNotesContextType {
  notes: HourNote[];
  ready: boolean;
  noteFor: (date: string, hour: number) => HourNote | undefined;
  /** Create or update the text of an hour's note. Empty + no files deletes it. */
  setNoteText: (date: string, hour: number, text: string) => Promise<void>;
  /** Copy a picked file into app storage and attach it to the hour. */
  addAttachment: (date: string, hour: number, file: PickedFile) => Promise<void>;
  removeAttachment: (date: string, hour: number, attachmentId: string) => Promise<void>;
  deleteNote: (date: string, hour: number) => Promise<void>;
}

const HourNotesContext = createContext<HourNotesContextType | null>(null);

function newId(): string {
  return `${Date.now()}_${Math.round(Math.random() * 1e6)}`;
}

/** Best-effort delete: a missing file is the desired end state, not an error. */
async function deleteFileQuietly(uri: string): Promise<void> {
  try {
    await deleteAsync(uri, { idempotent: true });
  } catch {
    // ignore
  }
}

export function HourNotesProvider({ children }: { children: ReactNode }) {
  const [notes, setNotes] = useState<HourNote[]>([]);
  const [ready, setReady] = useState(false);
  const hydrated = useRef(false);

  useEffect(() => {
    let active = true;
    (async () => {
      const stored = await loadJson(NOTES_STORE);
      if (!active) return;
      setNotes(stored);
      hydrated.current = true;
      setReady(true);
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (hydrated.current) persist(KEY, notes);
  }, [notes]);

  // Sync the text; attachments are files on this device (localOnly).
  useStoreSync(SYNC.hourNotes, notes, setNotes, { hydrated: ready });

  const noteFor = (date: string, hour: number) => findNote(notes, date, hour);

  /** Apply `mutate` to the hour's note, dropping it when nothing is left. */
  const update = (
    date: string,
    hour: number,
    mutate: (current: HourNote) => HourNote,
  ): void => {
    setNotes((prev) => {
      const id = hourNoteId(date, hour);
      const now = new Date().toISOString();
      const existing = prev.find((n) => n.id === id);
      const base: HourNote =
        existing ??
        { id, date, hour, text: '', attachments: [], createdAt: now, updatedAt: now };
      const next = { ...mutate(base), updatedAt: now };
      const rest = prev.filter((n) => n.id !== id);
      // An empty note is deleted rather than stored, so a stray tap never
      // leaves a marker on the timeline.
      return isEmptyNote(next) ? rest : [...rest, next];
    });
  };

  const setNoteText: HourNotesContextType['setNoteText'] = async (date, hour, text) => {
    // `update` drops the note when it ends up empty, so clearing the text of a
    // note with no attachments deletes it — no separate cleanup needed.
    update(date, hour, (current) => ({ ...current, text }));
  };

  const addAttachment: HourNotesContextType['addAttachment'] = async (date, hour, file) => {
    const id = newId();
    const name = sanitizeAttachmentName(file.name ?? 'attachment');
    let uri = file.uri;
    try {
      await makeDirectoryAsync(ATTACHMENT_DIR, { intermediates: true });
      const target = `${ATTACHMENT_DIR}${attachmentFileName(id, file.name ?? file.uri)}`;
      await copyAsync({ from: file.uri, to: target });
      uri = target;
    } catch (error) {
      // Copy failed (permissions, out of space). Keep the original URI rather
      // than losing the attachment outright, but say so — it may not survive.
      console.warn('[hour-notes] could not copy attachment into app storage:', error);
    }
    const attachment: HourAttachment = {
      id,
      name,
      uri,
      mimeType: file.mimeType,
      size: file.size,
      addedAt: new Date().toISOString(),
    };
    update(date, hour, (current) => ({
      ...current,
      attachments: [...current.attachments, attachment],
    }));
  };

  const removeAttachment: HourNotesContextType['removeAttachment'] = async (
    date,
    hour,
    attachmentId,
  ) => {
    const note = findNote(notes, date, hour);
    const victim = note?.attachments.find((a) => a.id === attachmentId);
    if (victim?.uri.startsWith(ATTACHMENT_DIR)) await deleteFileQuietly(victim.uri);
    update(date, hour, (current) => ({
      ...current,
      attachments: current.attachments.filter((a) => a.id !== attachmentId),
    }));
  };

  const deleteNote: HourNotesContextType['deleteNote'] = async (date, hour) => {
    const note = findNote(notes, date, hour);
    for (const attachment of note?.attachments ?? []) {
      if (attachment.uri.startsWith(ATTACHMENT_DIR)) await deleteFileQuietly(attachment.uri);
    }
    setNotes((prev) => prev.filter((n) => n.id !== hourNoteId(date, hour)));
  };

  return (
    <HourNotesContext.Provider
      value={{ notes, ready, noteFor, setNoteText, addAttachment, removeAttachment, deleteNote }}>
      {children}
    </HourNotesContext.Provider>
  );
}

export function useHourNotes() {
  const ctx = useContext(HourNotesContext);
  if (!ctx) throw new Error('useHourNotes must be used within a HourNotesProvider');
  return ctx;
}
