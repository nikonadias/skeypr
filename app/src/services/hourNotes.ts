/**
 * Hour notes — a note and/or attachments pinned to one hour of one day.
 *
 * Pure logic only (no React, no native modules) so the pyramid↔clock mapping is
 * unit-testable. Persistence and file copying live in HourNotesContext.
 *
 * The day pyramid draws 13 hour markers, so 12 gaps. Gap `i` is hour `i` on the
 * AM (right) side and hour `23 − i` on the PM (left) side — the same convention
 * the element bands and the now-marker use.
 */

export interface HourAttachment {
  id: string;
  /** Name as the user's file picker reported it, sanitized for display. */
  name: string;
  /** Local file:// URI inside the app's documents directory. */
  uri: string;
  mimeType?: string;
  /** Bytes, when the picker reported a size. */
  size?: number;
  addedAt: string;
}

export interface HourNote {
  /** `${date}#${hour}` — one note per hour per day. */
  id: string;
  /** Local date, `YYYY-MM-DD`. */
  date: string;
  /** 0–23, local time. */
  hour: number;
  text: string;
  attachments: HourAttachment[];
  createdAt: string;
  updatedAt: string;
}

/** Gaps in the pyramid: 13 markers → 12 gaps per side. */
export const PYRAMID_GAPS = 12;

export function hourNoteId(date: string, hour: number): string {
  return `${date}#${hour}`;
}

/** Hour occupying gap `gap` on the given side of the pyramid. */
export function hourForGap(gap: number, side: 'am' | 'pm'): number {
  const clamped = Math.max(0, Math.min(PYRAMID_GAPS - 1, Math.floor(gap)));
  return side === 'am' ? clamped : 23 - clamped;
}

/** Inverse of hourForGap: where an hour lives on the pyramid. */
export function gapForHour(hour: number): { gap: number; side: 'am' | 'pm' } {
  const h = Math.max(0, Math.min(23, Math.floor(hour)));
  return h < 12 ? { gap: h, side: 'am' } : { gap: 23 - h, side: 'pm' };
}

/** "12 AM", "9 AM", "12 PM", "9 PM" — matches the pyramid's own axis labels. */
export function formatHourLabel(hour: number): string {
  const h = ((Math.floor(hour) % 24) + 24) % 24;
  const suffix = h < 12 ? 'AM' : 'PM';
  const display = h % 12 === 0 ? 12 : h % 12;
  return `${display} ${suffix}`;
}

/** "9 AM – 10 AM", for the sheet header. */
export function formatHourRange(hour: number): string {
  return `${formatHourLabel(hour)} – ${formatHourLabel(hour + 1)}`;
}

/**
 * A note with no text and no attachments is not worth storing — callers delete
 * instead, so an accidental tap never leaves a ghost marker on the timeline.
 */
export function isEmptyNote(note: Pick<HourNote, 'text' | 'attachments'>): boolean {
  return note.text.trim().length === 0 && note.attachments.length === 0;
}

/** Strip path separators and control characters from a picker-supplied name. */
export function sanitizeAttachmentName(raw: string, fallback = 'attachment'): string {
  const cleaned = raw
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[/\\]/g, '_')
    .trim();
  return cleaned.length > 0 ? cleaned.slice(0, 120) : fallback;
}

/** File extension (with dot) from a name or URI, or '' when there isn't one. */
export function extensionOf(nameOrUri: string): string {
  const base = nameOrUri.split(/[?#]/)[0] ?? '';
  const match = /\.([A-Za-z0-9]{1,8})$/.exec(base);
  return match ? `.${match[1]!.toLowerCase()}` : '';
}

/**
 * On-disk filename for a copied attachment. The id keeps it unique — two files
 * called "photo.jpg" from different hours must not collide.
 */
export function attachmentFileName(id: string, originalName: string): string {
  return `${id}${extensionOf(originalName)}`;
}

/** Human size for the attachment row ("1.2 MB"). */
export function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Hours (0–23) that have a note on `date`, for marking the timeline. */
export function markedHoursForDate(notes: HourNote[], date: string): number[] {
  return notes
    .filter((n) => n.date === date && !isEmptyNote(n))
    .map((n) => n.hour)
    .sort((a, b) => a - b);
}

export function findNote(notes: HourNote[], date: string, hour: number): HourNote | undefined {
  return notes.find((n) => n.id === hourNoteId(date, hour));
}
