/**
 * Skeypr Plus by application — while Skeypr is free, Plus is not sold. A
 * person asks for it from the app; the owner reads the list and grants it by
 * hand (POST /admin/tier), which marks the application approved.
 *
 * The list lives on the singleton `__global__` MeterDO under its own storage
 * key, so one read answers "what is waiting" without walking every account.
 * Kept pure here so every rule is unit-testable without a Durable Object.
 */

export type ApplicationStatus = 'pending' | 'approved' | 'declined';

export interface PlusApplication {
  uid: string;
  email: string | null;
  /** What they want it for, in their words. Optional, capped. */
  note: string;
  at: number;
  status: ApplicationStatus;
  decidedAt: number | null;
}

export type ApplicationBook = Record<string, PlusApplication>;

export const NOTE_MAX = 500;

/** Trimmed, control characters out, capped. */
export function cleanNote(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, NOTE_MAX);
}

/**
 * Apply, or update the note on an application still waiting. An approved or
 * declined application keeps its decision; asking again does not reopen it.
 */
export function apply(
  book: ApplicationBook,
  input: { uid: string; email: string | null; note: string },
  nowMs: number,
): { book: ApplicationBook; application: PlusApplication } {
  const prior = book[input.uid];
  if (prior && prior.status !== 'pending') return { book, application: prior };
  const application: PlusApplication = {
    uid: input.uid,
    email: input.email,
    note: input.note,
    at: prior?.at ?? nowMs,
    status: 'pending',
    decidedAt: null,
  };
  return { book: { ...book, [input.uid]: application }, application };
}

/** Record the owner's decision. Granting Plus to someone who never applied leaves no record. */
export function decide(book: ApplicationBook, uid: string, status: 'approved' | 'declined', nowMs: number): ApplicationBook {
  const prior = book[uid];
  if (!prior) return book;
  return { ...book, [uid]: { ...prior, status, decidedAt: nowMs } };
}

export function remove(book: ApplicationBook, uid: string): ApplicationBook {
  if (!book[uid]) return book;
  const next = { ...book };
  delete next[uid];
  return next;
}

/** Waiting first (oldest first), then decided (newest first). */
export function listed(book: ApplicationBook): PlusApplication[] {
  const all = Object.values(book);
  const waiting = all.filter((a) => a.status === 'pending').sort((a, b) => a.at - b.at);
  const decided = all.filter((a) => a.status !== 'pending').sort((a, b) => (b.decidedAt ?? 0) - (a.decidedAt ?? 0));
  return [...waiting, ...decided];
}
