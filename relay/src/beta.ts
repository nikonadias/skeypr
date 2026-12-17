/**
 * Beta testers by application, from skeypr.com/beta.
 *
 * Eli, 2026-11-03: "add a beta testers list on the skeypr site, this is where
 * we will test early features ... the questionnaire so we can start helping
 * people actually manage their time. They will have to apply to join. Keep it
 * free: the calendar is completely free, and if they want the AI features
 * they apply, since we are fronting the cost."
 *
 * Pure rules, no storage: one application per email (lower cased), a
 * resubmission while waiting replaces the answers, a decided application
 * keeps its decision. Every answer is plain text, trimmed and capped. The
 * owner reads the list from the Mac (scripts/plus-applications.mjs beta) and
 * adds the person to TestFlight by hand.
 */

export type BetaStatus = 'pending' | 'approved' | 'declined';

export interface BetaApplication {
  /** Lower cased email, the key. */
  email: string;
  name: string;
  /** What they do, in their words. */
  does: string;
  /** What a normal week looks like and where the time goes. */
  week: string;
  /** What they would want Skeypr AI to take off their plate. */
  want: string;
  /** How they plan today (which calendar, paper, nothing). */
  plan: string;
  /** iphone, android or other. The beta is TestFlight, so iPhone first. */
  phone: 'iphone' | 'android' | 'other';
  at: number;
  status: BetaStatus;
  decidedAt: number | null;
}

export type BetaBook = Record<string, BetaApplication>;

export const SHORT_MAX = 120;
export const LONG_MAX = 1000;

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

export function cleanText(raw: unknown, max: number): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\r\n?/g, '\n')
    .trim()
    .slice(0, max);
}

export function cleanEmail(raw: unknown): string | null {
  const e = cleanText(raw, 320).toLowerCase();
  return EMAIL_RE.test(e) ? e : null;
}

export function cleanPhone(raw: unknown): BetaApplication['phone'] {
  return raw === 'iphone' || raw === 'android' ? raw : 'other';
}

export type BetaInput = { email: unknown; name: unknown; does?: unknown; week?: unknown; want?: unknown; plan?: unknown; phone?: unknown };

export type BetaValidation = { ok: true; value: Omit<BetaApplication, 'at' | 'status' | 'decidedAt'> } | { ok: false; error: 'missing_email' | 'missing_name' };

/** Name and a real email are enough to apply; everything else is optional. */
export function validate(input: BetaInput): BetaValidation {
  const email = cleanEmail(input.email);
  if (!email) return { ok: false, error: 'missing_email' };
  const name = cleanText(input.name, SHORT_MAX);
  if (!name) return { ok: false, error: 'missing_name' };
  return {
    ok: true,
    value: {
      email,
      name,
      does: cleanText(input.does, SHORT_MAX),
      week: cleanText(input.week, LONG_MAX),
      want: cleanText(input.want, LONG_MAX),
      plan: cleanText(input.plan, SHORT_MAX),
      phone: cleanPhone(input.phone),
    },
  };
}

export function apply(book: BetaBook, value: BetaValidation & { ok: true }, nowMs: number): { book: BetaBook; application: BetaApplication } {
  const prior = book[value.value.email];
  if (prior && prior.status !== 'pending') return { book, application: prior };
  const application: BetaApplication = { ...value.value, at: prior?.at ?? nowMs, status: 'pending', decidedAt: null };
  return { book: { ...book, [application.email]: application }, application };
}

export function decide(book: BetaBook, email: string, status: 'approved' | 'declined', nowMs: number): BetaBook {
  const key = email.toLowerCase();
  const prior = book[key];
  if (!prior) return book;
  return { ...book, [key]: { ...prior, status, decidedAt: nowMs } };
}

/** Waiting first (oldest first), then decided (newest first). */
export function listed(book: BetaBook): BetaApplication[] {
  const all = Object.values(book);
  const waiting = all.filter((a) => a.status === 'pending').sort((a, b) => a.at - b.at);
  const decided = all.filter((a) => a.status !== 'pending').sort((a, b) => (b.decidedAt ?? 0) - (a.decidedAt ?? 0));
  return [...waiting, ...decided];
}

/** Origins allowed to post the form: the site, and a local preview of it. */
export function originAllowed(origin: string | null): boolean {
  if (!origin) return false;
  if (origin === 'https://skeypr.com' || origin === 'https://www.skeypr.com') return true;
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}
