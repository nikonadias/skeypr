/**
 * Call notes: what gets typed while on a call with a prospect.
 *
 * One record per note, in its own store. The touch log on a contact also holds
 * notes, but a contact syncs as ONE document — two devices adding to the same
 * person's log is last-writer-wins on the whole person. A note that takes ten
 * minutes to type on an iPad while the phone logs the call would lose one side.
 * Here each note is its own document, so only the same note edited in two
 * places at once can collide.
 *
 * PURE: types and helpers only. The store is state/CallNotesContext.
 */

export interface CallNote {
  id: string;
  /** The person this call was with — an OutreachContact id. Absent = not filed yet. */
  contactId?: string;
  /** Optional heading. When empty, the first line of the body stands in. */
  title: string;
  body: string;
  /** When the call (the note) began — what the list is ordered and dated by. */
  startedAt: string;
  createdAt: string;
  updatedAt: string;
}

export const CALL_NOTES_KEY = 'skeypr_call_notes';
/** Past this a note stops being a call note and starts costing every save. */
export const MAX_NOTE_CHARS = 60_000;
export const MAX_TITLE_CHARS = 120;

export function newCallNoteId(): string {
  return `${Date.now()}_${Math.round(Math.random() * 1e6)}`;
}

/** A note nobody typed into. Never stored: opening the editor must not leave a blank row. */
export function isBlankNote(note: Pick<CallNote, 'title' | 'body'>): boolean {
  return !note.title.trim() && !note.body.trim();
}

/** What a list row calls the note: its title, else its first non-empty line. */
export function noteHeading(note: Pick<CallNote, 'title' | 'body'>, fallback = ''): string {
  const title = note.title.trim();
  if (title) return title;
  const first = note.body.split('\n').map((l) => l.trim()).find(Boolean);
  return first ? first.slice(0, 80) : fallback;
}

/** The line under the heading: the body after whatever the heading already showed. */
export function notePreview(note: Pick<CallNote, 'title' | 'body'>, max = 120): string {
  const lines = note.body.split('\n').map((l) => l.trim()).filter(Boolean);
  const rest = note.title.trim() ? lines : lines.slice(1);
  const text = rest.join(' ');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Newest call first. */
export function sortNotes<T extends Pick<CallNote, 'startedAt' | 'id'>>(notes: T[]): T[] {
  return [...notes].sort((a, b) => (a.startedAt === b.startedAt ? (a.id < b.id ? 1 : -1) : a.startedAt < b.startedAt ? 1 : -1));
}

/**
 * Notes matching every word of `query`, in the note or in the name of the
 * person it is filed under. `nameOf` resolves a contact id to a name.
 */
export function searchNotes(notes: CallNote[], query: string, nameOf: (contactId: string) => string | undefined = () => undefined): CallNote[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return notes;
  return notes.filter((n) => {
    const hay = `${n.title}\n${n.body}\n${n.contactId ? (nameOf(n.contactId) ?? '') : ''}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

export function notesForContact(notes: CallNote[], contactId: string): CallNote[] {
  return sortNotes(notes.filter((n) => n.contactId === contactId));
}

/** Shape guard for the persisted array: every element has the fields the app reads. */
export function isCallNoteArray(data: unknown): boolean {
  return (
    Array.isArray(data) &&
    data.every(
      (n) =>
        n !== null &&
        typeof n === 'object' &&
        typeof (n as CallNote).id === 'string' &&
        typeof (n as CallNote).body === 'string' &&
        typeof (n as CallNote).title === 'string' &&
        typeof (n as CallNote).startedAt === 'string',
    )
  );
}
