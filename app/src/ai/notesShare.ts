import type { CallNote } from '@/services/callNotes';
import type { OutreachContact } from '@/types/outreach';

/**
 * The call notes an assistant may read, reduced to what the relay keeps.
 *
 * This is the one place call notes and the touch log are read for sharing,
 * and it runs only while some connected assistant holds the notes scope — a
 * line the person ticks separately, which starts unticked. What is NOT here
 * never leaves the device: the journal, hour notes, voice memos, attachments,
 * extra CSV columns and follow-up reminders.
 *
 * The relay strips unknown fields again on its side; this is the first wall.
 */

export interface SharedNote {
  id: string;
  title?: string;
  body: string;
  contactId?: string;
  contactName?: string;
  startedAt: string;
  updatedAt?: string;
}

export interface SharedTouch {
  kind: 'call' | 'text' | 'email' | 'meet';
  outcome: string;
  at: string;
  note?: string;
}

export interface NotesShare {
  uploadedAt: number;
  items: SharedNote[];
  touches: Record<string, SharedTouch[]>;
}

/** The relay's own limits (skeypr-relay src/connect/types.ts). Trimmed here so an upload is never refused whole. */
export const MAX_SHARED_NOTES = 200;
export const MAX_SHARED_NOTE_CHARS = 8_000;
export const MAX_SHARED_TOUCHES = 20;
export const MAX_SHARED_TOUCH_NOTE = 500;
/** Kept under the relay's 1,000,000 with room for the JSON around the text. */
export const MAX_SHARE_BYTES = 900_000;
/** Only people shared as contacts can carry a call log: the relay's cap on contacts. */
const MAX_TOUCH_CONTACTS = 300;

export function buildNotesShare(notes: CallNote[], contacts: OutreachContact[], now: number = Date.now()): NotesShare {
  const nameOf = new Map(contacts.map((c) => [c.id, c.name.trim()]));
  const newest = notes
    .filter((n) => n.body.trim())
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, MAX_SHARED_NOTES);

  const touches: Record<string, SharedTouch[]> = {};
  const withLog = contacts
    .filter((c) => c.touches.length > 0)
    .sort((a, b) => (b.touches[0]?.at ?? '').localeCompare(a.touches[0]?.at ?? ''))
    .slice(0, MAX_TOUCH_CONTACTS);
  for (const c of withLog) {
    touches[c.id] = c.touches.slice(0, MAX_SHARED_TOUCHES).map((t) => ({
      kind: t.kind,
      outcome: t.outcome,
      at: t.at,
      ...(t.note?.trim() ? { note: t.note.trim().slice(0, MAX_SHARED_TOUCH_NOTE) } : {}),
    }));
  }

  const items: SharedNote[] = [];
  // The touch log is small and bounded; the notes fill what is left, newest first.
  let budget = MAX_SHARE_BYTES - JSON.stringify(touches).length;
  for (const n of newest) {
    const contactName = n.contactId ? nameOf.get(n.contactId) : undefined;
    const item: SharedNote = {
      id: n.id,
      ...(n.title.trim() ? { title: n.title.trim() } : {}),
      body: n.body.trim().slice(0, MAX_SHARED_NOTE_CHARS),
      // A note filed under someone who was since deleted is shared unfiled.
      ...(n.contactId && contactName ? { contactId: n.contactId, contactName } : {}),
      startedAt: n.startedAt,
      updatedAt: n.updatedAt,
    };
    const size = JSON.stringify(item).length + 1;
    if (size > budget) break;
    budget -= size;
    items.push(item);
  }
  return { uploadedAt: now, items, touches };
}

/** Same notes, same log → same upload; the clock is left out on purpose. */
export function notesFingerprint(share: NotesShare): string {
  return JSON.stringify([share.items, share.touches]);
}
