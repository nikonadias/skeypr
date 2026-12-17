import type { AgendaItem, EventActionable } from '@/lib/types';

/**
 * The deterministic half of reading an event's notes (see ./eventNotes for
 * the AI half). Pure: no storage, no network, so the importers can run it on
 * every event they bring in.
 */

/** Past this many characters or lines, a note is an invite worth reading for the person. */
const LONG_CHARS = 200;
const LONG_LINES = 5;
/** A rules result after a failed AI try is asked again once this has passed. */
export const AI_RETRY_MS = 24 * 3_600_000;

const URL_RE = /\bhttps?:\/\/[^\s<>"'()\[\]{}]+/gi;
/** Pages that are the event itself, or the call to join it, before any other link. */
const EVENT_HOSTS = /(^|\.)(lu\.ma|luma\.com|eventbrite\.[a-z.]+|partiful\.com|meetup\.com|zoom\.us|meet\.google\.com|teams\.microsoft\.com|teams\.live\.com|webex\.com|whereby\.com|posh\.vip|dice\.fm|ra\.co)$/i;
const SKIP_LINK = /unsubscribe|optout|opt-out|(^|\.)(instagram|twitter|x|facebook|linkedin|tiktok|youtube)\.com$/i;

const STREET_SUFFIX =
  'St|Street|Ave|Avenue|Blvd|Boulevard|Rd|Road|Dr|Drive|Ln|Lane|Way|Ct|Court|Pl|Place|Pkwy|Parkway|Hwy|Highway|Ter|Terrace|Cir|Circle|Sq|Square|Trl|Trail|Plz|Plaza|Causeway';
const STREET_RE = new RegExp(
  `\\b\\d{1,6}\\s+(?:[NSEW]\\.?\\s+|(?:North|South|East|West)\\s+)?[A-Za-z0-9.'\\s]{1,40}?\\b(?:${STREET_SUFFIX})\\b\\.?(?:\\s+(?:[NSEW]{1,2}|North|South|East|West)\\b)?(?:,?\\s*(?:Suite|Ste\\.?|Unit|Floor|Fl\\.?|#)\\s*[\\w-]+)?`,
  'i',
);
const CITY_LINE_RE = /^[A-Za-z][A-Za-z .'-]{1,40},\s*[A-Z]{2}\.?(?:\s+\d{5}(?:-\d{4})?)?\b/;
const SUITE_LINE_RE = /^(?:Suite|Ste\.?|Unit|Floor|Fl\.?|#)\s*[\w-]+$/i;
const CITY_TAIL_RE = /^,?\s*[A-Za-z][A-Za-z .'-]{1,40},\s*[A-Z]{2}\.?(?:\s+\d{5}(?:-\d{4})?)?/;

const TIME = '\\d{1,2}(?::\\d{2})?\\s*(?:[ap]\\.?\\s?m\\.?)';
const AGENDA_LINE_RE = new RegExp(
  `^[\\s*•·>]*(${TIME}(?:\\s*(?:-|–|—|to)\\s*${TIME}|\\s*(?:-|–|—|to)\\s*\\d{1,2}(?::\\d{2})?)?)\\s*(?:[-–—:|•·]\\s*)?(.+)$`,
  'i',
);

/** Lowercase alphanumeric words: what "appears in the notes" is measured on. */
function words(s: string): string[] {
  return s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
}
const compact = (s: string) => words(s).join('');

/** A cheap fingerprint of the exact notes text, so a changed note is read again. */
export function notesKey(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return `${text.length}:${(h >>> 0).toString(36)}`;
}

/** A pasted invite rather than a line someone typed. */
export function isLongNotes(text: string | undefined): boolean {
  if (!text) return false;
  const t = text.trim();
  return t.length >= LONG_CHARS || t.split(/\n/).filter((l) => l.trim()).length >= LONG_LINES;
}

export function findLinks(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(URL_RE)) {
    const url = m[0].replace(/[.,;:!?]+$/, '');
    if (!out.includes(url)) out.push(url);
  }
  return out;
}

function hostOf(url: string): string {
  const m = /^https?:\/\/([^/?#:]+)/i.exec(url);
  return m ? m[1].toLowerCase().replace(/^www\./, '') : '';
}

/** The event page or the join link: a known event host first, else the first link that is not noise. */
export function pickLink(links: string[]): string | undefined {
  const usable = links.filter((l) => !SKIP_LINK.test(hostOf(l)) && !/unsubscribe|opt-?out/i.test(l));
  return usable.find((l) => EVENT_HOSTS.test(hostOf(l))) ?? usable[0];
}

/** A US street address, joined onto one line with the city line under it. */
export function findAddress(text: string): string | undefined {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  for (let i = 0; i < lines.length; i++) {
    const m = STREET_RE.exec(lines[i]);
    if (!m) continue;
    let street = m[0].trim().replace(/[,\s]+$/, '');
    const tail = CITY_TAIL_RE.exec(lines[i].slice(m.index + m[0].length));
    if (tail) return `${street}, ${tail[0].replace(/^,?\s*/, '').trim()}`;
    // The lines under it: a suite, then the city. Anything else ends the address.
    for (const next of lines.slice(i + 1).filter((l) => l).slice(0, 2)) {
      if (SUITE_LINE_RE.test(next)) {
        street = `${street}, ${next.replace(/[,\s]+$/, '')}`;
        continue;
      }
      const city = CITY_LINE_RE.exec(next);
      if (city) street = `${street}, ${city[0].trim()}`;
      break;
    }
    return street;
  }
  return undefined;
}

/** Lines that start with a clock time. Nothing without a time is an agenda. */
export function findAgenda(text: string): AgendaItem[] {
  const out: AgendaItem[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = AGENDA_LINE_RE.exec(raw.trim());
    if (!m) continue;
    const label = m[2].trim().replace(/^[-–—:|•·]\s*/, '');
    if (label) out.push({ time: m[1].trim(), label });
  }
  return out;
}

export function shape(parts: { address?: string; link?: string; agenda?: AgendaItem[] }): Omit<EventActionable, 'parsedAt' | 'source' | 'textKey'> {
  return {
    ...(parts.address ? { address: parts.address } : {}),
    ...(parts.link ? { link: parts.link } : {}),
    ...(parts.agenda && parts.agenda.length ? { agenda: parts.agenda } : {}),
  };
}

export function rulesActionable(text: string, now = Date.now()): EventActionable {
  return {
    ...shape({ address: findAddress(text), link: pickLink(findLinks(text)), agenda: findAgenda(text) }),
    parsedAt: now,
    source: 'rules',
    textKey: notesKey(text),
  };
}

/** Something to show above the notes: an address, a link or a time. */
export function hasActionable(a: EventActionable | null | undefined): boolean {
  return !!a && !!(a.address || a.link || a.agenda?.length);
}

/**
 * Keep only what the notes really say. An address counts when it has a number
 * and every word of it is in the notes; an agenda line when its time and every
 * word of its label are. A link must be one of the notes' own links.
 */
export function verifyActionable(
  candidate: { address?: unknown; link?: unknown; agenda?: unknown },
  source: string,
  links: string[],
): { address?: string; link?: string; agenda?: AgendaItem[] } {
  const have = new Set(words(source));
  const whole = compact(source);
  const allIn = (s: string) => words(s).length > 0 && words(s).every((w) => have.has(w));
  const out: { address?: string; link?: string; agenda?: AgendaItem[] } = {};

  if (typeof candidate.address === 'string') {
    const a = candidate.address.replace(/\s*\n\s*/g, ', ').replace(/\s+/g, ' ').trim();
    if (/\d/.test(a) && allIn(a)) out.address = a;
  }
  if (typeof candidate.link === 'string' && links.includes(candidate.link.trim())) out.link = candidate.link.trim();
  if (Array.isArray(candidate.agenda)) {
    const items = candidate.agenda
      .filter((i): i is AgendaItem => !!i && typeof i.time === 'string' && typeof i.label === 'string')
      .map((i) => ({ time: i.time.trim(), label: i.label.trim() }))
      .filter((i) => /\d/.test(i.time) && whole.includes(compact(i.time)) && allIn(i.label));
    if (items.length) out.agenda = items;
  }
  return out;
}

/** Ask the AI for this note now: a long note never asked, or asked and failed a day ago. */
export function wantsAi(text: string | undefined, stored: EventActionable | null | undefined, now = Date.now()): boolean {
  if (!isLongNotes(text)) return false;
  if (!stored || stored.textKey !== notesKey(text!)) return true;
  if (stored.source === 'ai') return false;
  return !stored.aiTried || now - stored.parsedAt >= AI_RETRY_MS;
}

/** What an importer stores with a new event: the rules read of a long note, else nothing. */
export function intakeActionable(description: string | undefined): { actionable?: EventActionable } {
  if (!description || !isLongNotes(description)) return {};
  return { actionable: rulesActionable(description) };
}

/** The address as an Apple Maps search. */
export function mapsUrl(address: string): string {
  return `https://maps.apple.com/?q=${encodeURIComponent(address)}`;
}

/** A link as a person reads it: host and path, no scheme, no query. */
export function linkLabel(url: string): string {
  return url.replace(/^https?:\/\/(www\.)?/i, '').replace(/[?#].*$/, '').replace(/\/$/, '');
}
