import type { AgendaItem, EventActionable } from '@/lib/types';

import { CAPTURE_MODEL, CloudUnavailableError, relayGenerate } from './cloudCapture';
import { findLinks, rulesActionable, shape, verifyActionable } from './eventNotesRules';
import { requireConsent, scrubForCloudIndexed } from './privacy';

export * from './eventNotesRules';

/**
 * Read a pasted invite down to what a person acts on (Eli, 2026-12-16: "I want
 * to be able to tap the address, and I only want the actionable information").
 *
 *  - the rules (./eventNotesRules) are deterministic: free, offline, run at import.
 *  - `summarizeEventNotes` asks the relay once, when a long note is opened,
 *    and falls back to the rules on any failure.
 *
 * Nothing here invents: every field the model returns is checked against the
 * notes and dropped when it is not there. The notes themselves are never
 * rewritten; they stay in the event's `description`.
 */

/** Plenty for an invite; a pasted page past this is not one. */
const MAX_SENT_CHARS = 6_000;
const NOTES_TIMEOUT_MS = 10_000;

const SYSTEM = `You read the notes of one calendar event, often a whole pasted invite, and keep only what the person needs to act on.
Reply with JSON only, in this shape: {"address": string, "link": string, "agenda": [{"time": string, "label": string}]}.
address: the street address of the place, joined onto one line with commas (street, city, state, zip), every word copied exactly from the notes. Leave it out when the notes have no street address. Never add a country, a venue you know, or any word not in the notes.
link: the token, exactly as written, of the link that opens the event page or joins the call, for example "[link2]". Leave it out when there is none. Never pick an unsubscribe, profile or social link.
agenda: one entry per line of the notes that has a clock time, the time copied exactly as written and the label a few words copied from that line. An empty list when no line has a time.
Leave out everything else: hosts, speakers, sponsors, the description, the RSVP text.`;

const NOTES_SCHEMA = {
  type: 'object',
  properties: {
    address: { type: 'string' },
    link: { type: 'string' },
    agenda: {
      type: 'array',
      items: { type: 'object', properties: { time: { type: 'string' }, label: { type: 'string' } }, required: ['time', 'label'] },
    },
  },
} as const;

/**
 * Ask the relay. Links go out as `[linkN]` and zip codes as `[zipN]` so no
 * URL or postcode leaves the phone, and the model can only point at a link
 * the notes already hold. Throws the relay's errors; the caller falls back.
 */
export async function aiActionable(
  text: string,
  accessToken: string,
  options: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<{ address?: string; link?: string; agenda?: AgendaItem[] }> {
  await requireConsent('skeyprCloud');
  const source = text.slice(0, MAX_SENT_CHARS);
  const links = findLinks(source);
  const kept = new Map<string, string>();
  let masked = source;
  links.forEach((url, i) => {
    kept.set(`[link${i + 1}]`, url);
    masked = masked.split(url).join(`[link${i + 1}]`);
  });
  let zips = 0;
  masked = masked.replace(/\b\d{5}(?:-\d{4})?\b/g, (zip) => {
    const token = `[zip${++zips}]`;
    kept.set(token, zip);
    return token;
  });
  const scrubbed = scrubForCloudIndexed(masked);
  const restore = (s: string) => scrubbed.restore(s).replace(/\[(?:link|zip)\d+\]/g, (t) => kept.get(t) ?? t);

  const reply = await relayGenerate(
    {
      model: CAPTURE_MODEL,
      system: SYSTEM,
      messages: [{ role: 'user', content: scrubbed.text }],
      maxOutputTokens: 512,
      temperature: 0,
      json: true,
      jsonSchema: NOTES_SCHEMA,
    },
    accessToken,
    { timeoutMs: NOTES_TIMEOUT_MS, ...options },
  );
  let raw: { address?: unknown; link?: unknown; agenda?: unknown };
  try {
    raw = JSON.parse(reply.text) as typeof raw;
  } catch {
    throw new CloudUnavailableError('model returned unparseable JSON');
  }
  const str = (v: unknown) => (typeof v === 'string' ? restore(v) : undefined);
  return verifyActionable(
    {
      address: str(raw.address),
      link: str(raw.link),
      agenda: Array.isArray(raw.agenda)
        ? raw.agenda.map((i: { time?: unknown; label?: unknown }) => ({ time: str(i?.time), label: str(i?.label) }))
        : undefined,
    },
    source,
    links,
  );
}

/**
 * The one entry point for a note being opened: the AI's verified answer, each
 * field it left out filled by the rules, or the rules alone when the AI could
 * not be asked (signed out, consent off, offline, out of allowance).
 */
export async function summarizeEventNotes(
  text: string,
  options: { token?: string | null; fetchImpl?: typeof fetch; now?: number } = {},
): Promise<EventActionable> {
  const now = options.now ?? Date.now();
  const rules = rulesActionable(text, now);
  if (!options.token) return { ...rules, aiTried: true };
  try {
    const ai = await aiActionable(text, options.token, { fetchImpl: options.fetchImpl });
    return {
      ...shape({ address: ai.address ?? rules.address, link: ai.link ?? rules.link, agenda: ai.agenda ?? rules.agenda }),
      parsedAt: now,
      source: 'ai',
      textKey: rules.textKey,
    };
  } catch {
    return { ...rules, aiTried: true };
  }
}

