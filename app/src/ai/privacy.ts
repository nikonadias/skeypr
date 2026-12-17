import AsyncStorage from '@react-native-async-storage/async-storage';

import { requireAiRegion } from '@/lib/region';


/**
 * Privacy firewall — nothing identifying should ever reach the cloud "top model".
 *
 * Two layers:
 *  1) abstractWeek(): the ON-DEVICE model rewrites raw notes into an anonymous thematic
 *     brief (themes/feelings/time-use, third person, no names/places/contacts).
 *  2) redactPII(): a deterministic scrubber that runs as a HARD backstop on everything
 *     leaving the device — even if the abstraction misses something, structured PII is gone.
 *
 * Goal: even if the cloud side (or its provider) is fully breached, there is no PII and
 * no way to tell who the user is.
 */

const PATTERNS: { re: RegExp; with: string }[] = [
  { re: /\bhttps?:\/\/\S+/gi, with: '[link]' },
  // The local part is bounded: unbounded, a long run of dots scans back from every
  // word boundary and a pasted page stalls the phone for seconds.
  { re: /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,}\b/g, with: '[email]' },
  // phone-ish: 7+ digits possibly separated by spaces, dashes, dots, parens, leading +
  { re: /\+?\d[\d\s().-]{6,}\d/g, with: '[phone]' },
  { re: /(^|[^\w@])@\w{2,}/g, with: '$1[handle]' },
  // long digit runs (ids, cards, account numbers)
  { re: /\b\d{5,}\b/g, with: '[number]' },
];

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Deterministically remove structured PII. Pass `names` (e.g. the user's username and any
 * known contacts) to redact those tokens too.
 */
function redactPII(text: string, names: string[] = []): string {
  let out = text;
  for (const p of PATTERNS) out = out.replace(p.re, p.with);
  for (const n of names) {
    const t = n.trim();
    if (t.length < 2) continue;
    // `\b` only fires next to an ASCII word char, so CJK names, "J.R.", "$am",
    // etc. slipped through and leaked to the cloud. Scripts without word breaks
    // (CJK) or names with non-word edges get a plain substring replace — this is
    // an OUTBOUND privacy scrubber, so over-redaction is the safe failure mode.
    // Pure ASCII-word names keep boundaried replace so "Sam" doesn't gut "Sample".
    if (/^[A-Za-z0-9 ]+$/.test(t)) {
      out = out.replace(new RegExp(`\\b${escapeRe(t)}\\b`, 'gi'), '[name]');
    } else {
      out = out.replace(new RegExp(escapeRe(t), 'gi'), '[name]');
    }
  }
  return out;
}

// Names the cloud scrub should strip from EVERY outgoing message (set by the app,
// e.g. the user's own name). Lets interactive turns be name-stripped without touching
// what's shown on screen.
let GLOBAL_NAMES: string[] = [];
export function setRedactionNames(names: string[]): void {
  GLOBAL_NAMES = names.filter((n) => n && n.trim().length >= 2);
}

/** Hard backstop applied to anything leaving the device for the cloud. */
export function scrubForCloud(text: string): string {
  return redactPII(text, GLOBAL_NAMES);
}

/** What scrubForCloudIndexed hands back: the outbound text, and the way home. */
export interface IndexedScrub {
  text: string;
  /** Put the real emails and phone numbers back into a string the model returned. */
  restore: (s: string) => string;
}

const LINK_RE = PATTERNS[0]!.re;
const EMAIL_PATTERN = PATTERNS[1]!.re;
const PHONE_PATTERN = PATTERNS[2]!.re;
const MAX_KEPT = 99;

/** Placeholder to real value. One per conversation, and it never leaves the phone. */
export type PlaceholderTable = Map<string, string>;

/**
 * The same backstop, but emails and phone numbers become NUMBERED placeholders
 * ([email1], [phone2]) and the real values stay in a table on the device.
 *
 * A list of people typed with their details used to lose every email and
 * number on the way out and get nothing back. Now the model sorts placeholders
 * into the right contact, and restore() fills them in after the reply — the
 * details reach the card without ever reaching the model.
 *
 * Pass a `kept` table to number across several texts: a conversation needs one
 * table, or the second send's [phone1] is a different person from the first's.
 */
export function scrubForCloudIndexed(text: string, kept: PlaceholderTable = new Map()): IndexedScrub {
  const number = (kind: 'email' | 'phone', value: string): string => {
    for (const [token, v] of kept) if (v === value && token.startsWith(`[${kind}`)) return token;
    const n = [...kept.keys()].filter((k) => k.startsWith(`[${kind}`)).length + 1;
    if (n > MAX_KEPT) return `[${kind}]`;
    const token = `[${kind}${n}]`;
    kept.set(token, value);
    return token;
  };
  let out = text.replace(LINK_RE, '[link]');
  out = out.replace(EMAIL_PATTERN, (m) => number('email', m));
  out = out.replace(PHONE_PATTERN, (m) => number('phone', m.trim()));
  out = redactPII(out, GLOBAL_NAMES);
  return {
    text: out,
    restore: (s) => s.replace(/\[(?:email|phone)\d+\]/g, (token) => kept.get(token) ?? token),
  };
}

/** A tool result field that is a pointer, not prose, and the shape it must have to pass. */
const STRUCTURAL: Record<string, RegExp> = {
  id: /^\S{1,200}$/,
  date: /^\d{4}-\d{2}-\d{2}/,
  from: /^\d{4}-\d{2}-\d{2}/,
  to: /^\d{4}-\d{2}-\d{2}/,
  time: /^\d{1,2}:\d{2}$/,
  start_time: /^\d{1,2}:\d{2}$/,
  due: /^\d{4}-\d{2}-\d{2}/,
  goal_id: /^\S{1,200}$/,
  step_id: /^\S{1,200}$/,
  event_id: /^\S{1,200}$/,
};

/**
 * Scrub a tool result field by field. Regexing the serialised JSON read every
 * date and event id as a phone number, so the model could neither read the
 * calendar nor point at anything in it. Ids, dates and times pass when they
 * have the right shape; every other string is scrubbed, so a field nobody
 * listed here fails safe. Placeholders land in `table` so the reply can come home.
 */
export function scrubToolValue(value: unknown, table: PlaceholderTable, key?: string): unknown {
  if (typeof value === 'string') {
    const shape = key ? STRUCTURAL[key] : undefined;
    return shape?.test(value) ? value : scrubForCloudIndexed(value, table).text;
  }
  if (Array.isArray(value)) return value.map((v) => scrubToolValue(v, table, key));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubToolValue(v, table, k)]));
  }
  return value;
}

/** Put real values back into every string of a parsed value, at any depth. */
export function restoreValue(value: unknown, restore: (s: string) => string): unknown {
  if (typeof value === 'string') return restore(value);
  if (Array.isArray(value)) return value.map((v) => restoreValue(v, restore));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, restoreValue(v, restore)]));
  }
  return value;
}

/**
 * Turn raw weekly context into a privacy-safe brief. The model-based abstraction
 * step went with the on-device LLM, so this is now purely the deterministic
 * scrubber — which was always the layer that actually guaranteed anything.
 * `names` are extra tokens to strip.
 */
export async function abstractWeek(rawText: string, names: string[] = []): Promise<string> {
  return redactPII(rawText, names);
}

// ── AI consent (App Store Guideline 5.1.2(i) — ARCHITECTURE.md §2.4) ────────
//
// Per-destination consent flags, persisted on-device. Everything defaults to
// OFF except on-device inference (which never leaves the phone and is always
// allowed). Every cloud path must call getConsent()/requireConsent() and FAIL
// CLOSED — a storage error reads as "no consent". The onboarding screen
// (src/app/onboarding.tsx) and Settings → Privacy write these flags.

export type ConsentKey = 'onDevice' | 'skeyprCloud' | 'thirdPartyModels';

export interface AiConsent {
  /** On-device Whisper/Gemma — nothing leaves the phone. Always true. */
  onDevice: true;
  /** Skeypr's own relay/cloud (digests, sync). */
  skeyprCloud: boolean;
  /** Third-party model providers (Claude / Gemini). OpenAI is blocked, 2026-11-03. */
  thirdPartyModels: boolean;
}

export const DEFAULT_CONSENT: AiConsent = {
  onDevice: true,
  skeyprCloud: false,
  thirdPartyModels: false,
};

/** Thrown by cloud gates when the user has not consented to a destination. */
export class ConsentRequiredError extends Error {
  readonly consent: ConsentKey;

  constructor(consent: ConsentKey) {
    super(`User has not consented to ${consent} AI processing`);
    this.name = 'ConsentRequiredError';
    this.consent = consent;
  }
}

/** Coerce a persisted blob into a valid AiConsent — anything off spec fails closed. */
export function normalizeConsent(raw: unknown): AiConsent {
  if (typeof raw !== 'object' || raw === null) return { ...DEFAULT_CONSENT };
  const o = raw as Record<string, unknown>;
  return {
    onDevice: true, // cannot be turned off
    skeyprCloud: o.skeyprCloud === true,
    thirdPartyModels: o.thirdPartyModels === true,
  };
}

const CONSENT_KEY = 'skeypr_ai_consent';
const ONBOARDING_KEY = 'skeypr_ai_onboarding_done';

export async function getConsent(): Promise<AiConsent> {
  try {
    const raw = await AsyncStorage.getItem(CONSENT_KEY);
    return normalizeConsent(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...DEFAULT_CONSENT }; // fail closed
  }
}

/** Persist consent changes. `onDevice` is not patchable — it is always on. */
export async function setConsent(
  patch: Partial<Omit<AiConsent, 'onDevice'>>,
): Promise<AiConsent> {
  const next = normalizeConsent({ ...(await getConsent()), ...patch });
  try {
    await AsyncStorage.setItem(CONSENT_KEY, JSON.stringify(next));
  } catch {
    // storage failure: the in-memory value is returned but the next read
    // falls back to defaults — still fail closed.
  }
  return next;
}

/**
 * Throw ConsentRequiredError unless the user has opted in to `key`. In a build
 * for a region that carries no generative AI (src/lib/region.ts, the China
 * build) it throws RegionBlockedError before any consent is read, so every
 * cloud path fails closed there whatever the person switched on.
 */
export async function requireConsent(key: Exclude<ConsentKey, 'onDevice'>): Promise<void> {
  requireAiRegion();
  const consent = await getConsent();
  if (!consent[key]) throw new ConsentRequiredError(key);
}

// ── Onboarding shown-once flag ──────────────────────────────────────────────

export async function hasCompletedAiOnboarding(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(ONBOARDING_KEY)) === '1';
  } catch {
    return false;
  }
}

export async function setAiOnboardingComplete(): Promise<void> {
  try {
    await AsyncStorage.setItem(ONBOARDING_KEY, '1');
  } catch {
    // ignore — worst case the consent screen shows again next launch
  }
}
