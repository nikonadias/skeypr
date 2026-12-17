import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import { contactDedupeKeys } from '@/services/csvImport';
import {
  isObjectArray,
  loadStore,
  saveStore,
  type StoreSpec,
} from '@/services/persistentStore';
import { scheduleReminderNotification } from '@/services/notifications';
import { SYNC } from '@/services/sync/specs';
import { useStoreSync } from '@/services/sync/useStoreSync';
import {
  followUpReminderFields,
  insertTouch,
  makeTouch,
  outreachId,
  reviseTouch,
} from '@/services/outreachHelpers';
import { useReminders } from '@/state/RemindersContext';
import type {
  ContactList,
  OutreachContact,
  ParsedContact,
  TouchKind,
  TouchOutcome,
} from '@/types/outreach';

/**
 * Lists & Outreach store (ARCHITECTURE.md §2.1). AsyncStorage-persisted with
 * the same hydrate-then-mirror pattern as RemindersContext. Contacts are all
 * user-imported (CSV) or hand-entered — the device Contacts API is never read.
 * Follow-ups create real Reminders through RemindersContext so they surface in
 * the existing agenda/notification pipeline.
 */
interface OutreachContextType {
  lists: ContactList[];
  contacts: OutreachContact[];
  ready: boolean;
  /**
   * True when a stored blob existed but could not be read, so the store is
   * frozen read-only to protect it. The UI MUST surface this: otherwise the
   * user sees an empty contact list and concludes their data is gone, when the
   * opposite is true.
   */
  dataFrozen: boolean;
  addList: (name: string) => ContactList;
  renameList: (id: string, name: string) => void;
  deleteList: (id: string) => void;
  /** Dedupe-aware bulk insert from the CSV import flow. */
  importContacts: (listId: string, parsed: ParsedContact[]) => { added: number; skipped: number };
  addContact: (listId: string, parsed: ParsedContact) => OutreachContact;
  updateContact: (id: string, updates: Partial<OutreachContact>) => void;
  deleteContact: (id: string) => void;
  /** Logs a touch and returns its id (so auto-logged entries can be revised). */
  logTouch: (
    contactId: string,
    touch: { kind: TouchKind; outcome: TouchOutcome; note?: string; at?: string },
  ) => string;
  /** Revise an existing touch (upgrade an auto-logged call's outcome/note). */
  updateTouch: (
    contactId: string,
    touchId: string,
    updates: { kind?: TouchKind; outcome?: TouchOutcome; note?: string },
  ) => void;
  /** Sets nextFollowUpAt and creates (or replaces) a Reminder for it. */
  setFollowUp: (contactId: string, at: Date) => void;
  /** Clears nextFollowUpAt and deletes its Reminder. */
  clearFollowUp: (contactId: string) => void;
  /** Dedupe keys for every stored contact (feed to the CSV import planner). */
  existingDedupeKeys: () => Set<string>;
}

const OutreachContext = createContext<OutreachContextType | null>(null);

/**
 * AsyncStorage keys — exported so read-only consumers that live outside an
 * OutreachProvider (the call-queue voice command, src/services/callQueueMeta.ts)
 * can hydrate a snapshot of the same persisted data.
 */
export const OUTREACH_STORAGE_KEYS = {
  lists: 'skeypr_outreach_lists',
  contacts: 'skeypr_outreach_contacts',
} as const;

const KEYS = OUTREACH_STORAGE_KEYS;

/**
 * v0 -> v1. Legacy contacts predate schema versioning and may be missing the
 * collection fields entirely (a dropped CSV column, an interrupted write, an
 * older build). Guarantee they exist so downstream `.map`/`.length` cannot
 * throw during render and take the whole store down with them.
 */
function normalizeContacts(data: unknown): unknown {
  if (!Array.isArray(data)) return data;
  return data.map((entry) => {
    const c = entry as Record<string, unknown>;
    return {
      ...c,
      phones: Array.isArray(c.phones) ? c.phones : [],
      emails: Array.isArray(c.emails) ? c.emails : [],
      tags: Array.isArray(c.tags) ? c.tags : [],
      touches: Array.isArray(c.touches) ? c.touches : [],
      custom: typeof c.custom === 'object' && c.custom !== null ? c.custom : {},
    };
  });
}

/**
 * Store specs. These are the CRM — the one dataset in the app with no external
 * source to re-sync from — so both are validated and frozen on a failed read
 * rather than silently replaced with an empty array.
 */
export const LISTS_STORE: StoreSpec<ContactList[]> = {
  key: KEYS.lists,
  fallback: [],
  version: 1,
  migrations: [(d) => d],
  validate: isObjectArray,
};

export const CONTACTS_STORE: StoreSpec<OutreachContact[]> = {
  key: KEYS.contacts,
  fallback: [],
  version: 1,
  migrations: [normalizeContacts],
  validate: isObjectArray,
};

export function OutreachProvider({ children }: { children: ReactNode }) {
  const [lists, setLists] = useState<ContactList[]>([]);
  const [contacts, setContacts] = useState<OutreachContact[]>([]);
  const [ready, setReady] = useState(false);
  const [dataFrozen, setDataFrozen] = useState(false);
  const hydrated = useRef(false);
  // Per-store write permission. False when a blob existed but could not be read:
  // writing back would replace real contacts with the empty fallback.
  const listsWritable = useRef(true);
  const contactsWritable = useRef(true);
  const { addReminder, updateReminder, deleteReminder } = useReminders();

  useEffect(() => {
    let active = true;
    (async () => {
      const [l, c] = await Promise.all([loadStore(LISTS_STORE), loadStore(CONTACTS_STORE)]);
      if (!active) return;
      listsWritable.current = l.writable;
      contactsWritable.current = c.writable;
      setDataFrozen(!l.writable || !c.writable);
      setLists(l.value);
      setContacts(c.value);
      hydrated.current = true;
      setReady(true);
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (hydrated.current && listsWritable.current) saveStore(LISTS_STORE, lists);
  }, [lists]);
  useEffect(() => {
    if (hydrated.current && contactsWritable.current) saveStore(CONTACTS_STORE, contacts);
  }, [contacts]);

  // Sync. A frozen store (unreadable blob) is left alone by the engine too.
  useStoreSync(SYNC.outreachLists, lists, setLists, { hydrated: ready });
  useStoreSync(SYNC.outreachContacts, contacts, setContacts, { hydrated: ready });

  // --- Lists ---------------------------------------------------------------

  const addList = (name: string): ContactList => {
    const list: ContactList = { id: outreachId(), name: name.trim() || 'Untitled list', createdAt: new Date().toISOString() };
    setLists((prev) => [...prev, list]);
    return list;
  };

  const renameList = (id: string, name: string) =>
    setLists((prev) => prev.map((l) => (l.id === id ? { ...l, name } : l)));

  const deleteList = (id: string) => {
    // Clean up follow-up Reminders owned by contacts in this list.
    contacts.forEach((c) => {
      if (c.listId === id && c.followUpReminderId) deleteReminder(c.followUpReminderId);
    });
    setLists((prev) => prev.filter((l) => l.id !== id));
    setContacts((prev) => prev.filter((c) => c.listId !== id));
  };

  // --- Contacts ------------------------------------------------------------

  const toContact = (listId: string, p: ParsedContact): OutreachContact => ({
    id: outreachId(),
    listId,
    name: p.name,
    phones: p.phones,
    emails: p.emails,
    company: p.company,
    tags: p.tags,
    custom: p.custom,
    touches: [],
    createdAt: new Date().toISOString(),
  });

  const existingDedupeKeys = (): Set<string> => {
    const keys = new Set<string>();
    contacts.forEach((c) => contactDedupeKeys(c).forEach((k) => keys.add(k)));
    return keys;
  };

  const importContacts: OutreachContextType['importContacts'] = (listId, parsed) => {
    // Re-check against the live store (the plan's dedupe may be stale).
    const seen = existingDedupeKeys();
    const fresh: OutreachContact[] = [];
    let skipped = 0;
    for (const p of parsed) {
      const keys = contactDedupeKeys(p);
      if (keys.length > 0 && keys.some((k) => seen.has(k))) {
        skipped += 1;
        continue;
      }
      keys.forEach((k) => seen.add(k));
      fresh.push(toContact(listId, p));
    }
    if (fresh.length > 0) setContacts((prev) => [...prev, ...fresh]);
    return { added: fresh.length, skipped };
  };

  const addContact: OutreachContextType['addContact'] = (listId, parsed) => {
    const contact = toContact(listId, parsed);
    setContacts((prev) => [...prev, contact]);
    return contact;
  };

  const updateContact = (id: string, updates: Partial<OutreachContact>) =>
    setContacts((prev) => prev.map((c) => (c.id === id ? { ...c, ...updates } : c)));

  const deleteContact = (id: string) => {
    const victim = contacts.find((c) => c.id === id);
    if (victim?.followUpReminderId) deleteReminder(victim.followUpReminderId);
    setContacts((prev) => prev.filter((c) => c.id !== id));
  };

  // --- Touches + follow-ups ------------------------------------------------

  const logTouch: OutreachContextType['logTouch'] = (contactId, touch) => {
    const entry = makeTouch(touch);
    setContacts((prev) => prev.map((c) => (c.id === contactId ? insertTouch(c, entry) : c)));
    return entry.id;
  };

  const updateTouch: OutreachContextType['updateTouch'] = (contactId, touchId, updates) =>
    setContacts((prev) =>
      prev.map((c) => (c.id === contactId ? reviseTouch(c, touchId, updates) : c)),
    );

  const setFollowUp = (contactId: string, at: Date) => {
    const contact = contacts.find((c) => c.id === contactId);
    if (!contact) return;
    if (contact.followUpReminderId) deleteReminder(contact.followUpReminderId);
    const reminder = addReminder(followUpReminderFields(contact.name, at));
    // Persist the notification id onto the Reminder so replacing/clearing the
    // follow-up (deleteReminder) also cancels its scheduled alarm.
    void scheduleReminderNotification(reminder).then((nid) => {
      if (nid) updateReminder(reminder.id, { notificationId: nid });
    });
    setContacts((prev) =>
      prev.map((c) =>
        c.id === contactId
          ? { ...c, nextFollowUpAt: at.toISOString(), followUpReminderId: reminder.id }
          : c,
      ),
    );
  };

  const clearFollowUp = (contactId: string) => {
    const contact = contacts.find((c) => c.id === contactId);
    if (!contact) return;
    if (contact.followUpReminderId) deleteReminder(contact.followUpReminderId);
    setContacts((prev) =>
      prev.map((c) =>
        c.id === contactId
          ? { ...c, nextFollowUpAt: undefined, followUpReminderId: undefined }
          : c,
      ),
    );
  };

  return (
    <OutreachContext.Provider
      value={{
        dataFrozen,
        lists,
        contacts,
        ready,
        addList,
        renameList,
        deleteList,
        importContacts,
        addContact,
        updateContact,
        deleteContact,
        logTouch,
        updateTouch,
        setFollowUp,
        clearFollowUp,
        existingDedupeKeys,
      }}>
      {children}
    </OutreachContext.Provider>
  );
}

export function useOutreach() {
  const ctx = useContext(OutreachContext);
  if (!ctx) throw new Error('useOutreach must be used within an OutreachProvider');
  return ctx;
}
