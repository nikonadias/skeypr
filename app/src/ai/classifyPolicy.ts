import type { CloudDetected } from './captureSchema';
import { normalizeCloudItems } from './captureSchema';
import { heuristicCapture, type CaptureIntent } from './captureText';
import { heuristicClassifyMulti, parserGaveUp, parserOutOfDepth, type Detected } from './classify';
import { CAPTURE_MODEL, classifyViaCloud, CloudPausedError, CloudQuotaError, REASON_MODEL, type CloudAllowance } from './cloudCapture';
import { isHardCapture } from './nameList';
import { getConsent } from './privacy';

/**
 * Who gets the cloud, and when.
 *
 *   signed out, or AI capture switched off   → the parser, and nothing leaves the phone
 *   signed in (free or plus)                  → the relay first (8 s), the parser on any failure
 *                                               or once the relay says today's ceiling is met
 *
 * While Skeypr is free, free and Plus capture the same way: the old 1.1
 * "3 a day when out of depth" taste is gone. The relay's per-account spend
 * ceiling is what keeps this affordable, not a count people can see.
 *
 * Every outcome carries a `notice` the composer can show — "2 left today",
 * "limit reached", "paused", "offline" — because a fallback that happens
 * silently reads as broken. The relay is the authority on allowance; the
 * `allowance` on a reply is folded into the entitlement cache by the caller.
 */

export type Tier = 'free' | 'plus';

export interface PolicyContext {
  token: string | null;
  tier: Tier;
  /** What the entitlement cache believes is left today (null = unknown). */
  remaining: number | null;
  now?: Date;
  /** Test seam. */
  classify?: typeof classifyViaCloud;
  consent?: () => Promise<boolean>;
}

export type PolicyNotice =
  | { kind: 'quota'; allowance: CloudAllowance | null; upgradeable: boolean }
  | { kind: 'paused'; resetsAt: number | null }
  /** The relay or the network failed; `detail` is the error text, shown so a failure is reportable. */
  | { kind: 'offline'; detail?: string }
  | null;

export interface PolicyResult<T> {
  items: T;
  source: 'parser' | 'cloud';
  allowance?: CloudAllowance;
  notice: PolicyNotice;
  /** What happened on the way to `items`, for the on-device capture trace. */
  trace?: PolicyTrace;
}

export interface PolicyTrace {
  parser: Detected[];
  asked: boolean;
  model?: string;
  cloud?: Detected[];
  /** Why the cloud's answer was not the one shown. */
  why?: 'failed' | 'empty' | 'all-notes' | 'lost-a-cue';
}

async function aiOn(ctx: PolicyContext): Promise<boolean> {
  if (!ctx.token) return false;
  const consent = ctx.consent ?? (async () => (await getConsent()).skeyprCloud);
  return consent();
}

/** One relay call, mapped to what the UI needs to say if it fails. */
async function askCloud(
  text: string,
  ctx: PolicyContext,
): Promise<{ items: CloudDetected[]; allowance?: CloudAllowance } | { notice: Exclude<PolicyNotice, null> }> {
  const call = ctx.classify ?? classifyViaCloud;
  try {
    // A list of people, several lines or a long paragraph goes to the
    // reasoning model; a one-line phrase stays on the fast one.
    const reply = await call(text, ctx.token!, { now: ctx.now, ...(isHardCapture(text) ? { hard: true } : {}) });
    return { items: normalizeCloudItems(reply.items, ctx.now), allowance: reply.allowance };
  } catch (error) {
    if (error instanceof CloudQuotaError) return { notice: { kind: 'quota', allowance: error.allowance, upgradeable: error.upgradeable } };
    if (error instanceof CloudPausedError) return { notice: { kind: 'paused', resetsAt: error.resetsAt } };
    return { notice: { kind: 'offline' } };
  }
}

/**
 * The model's weak spot, measured over the live relay on 2026-09-20: it drops
 * the repeat. "every 30 min for the rest of the day" came back as ONE
 * reminder, "gym mon wed fri 6am" as one event. When the phrase carries an
 * interval, bound or weekday cue that the parser honoured and the cloud
 * answer does not, the parser's answer is the better one — even on Plus.
 */
function cloudLostACue(phrase: string, local: Detected[], cloud: Detected[]): boolean {
  return parserOutOfDepth(phrase, cloud) && !parserOutOfDepth(phrase, local);
}

/** The Add tab: several items from one line. */
export async function classifyForAdd(text: string, ctx: PolicyContext): Promise<PolicyResult<Detected[]>> {
  const phrase = text.trim();
  if (!phrase) return { items: [], source: 'parser', notice: null };
  const local = heuristicClassifyMulti(phrase);
  const quiet: PolicyTrace = { parser: local, asked: false };
  if (!(await aiOn(ctx))) return { items: local, source: 'parser', notice: null, trace: quiet };

  const worthAsking =
    ctx.tier === 'plus' || ctx.remaining === null || ctx.remaining > 0;
  if (!worthAsking) return { items: local, source: 'parser', notice: null, trace: quiet };

  const model = isHardCapture(phrase) ? REASON_MODEL : CAPTURE_MODEL;
  const reply = await askCloud(phrase, ctx);
  if ('notice' in reply) {
    return { items: local, source: 'parser', notice: reply.notice, trace: { parser: local, asked: true, model, why: 'failed' } };
  }
  const cloud = reply.items as Detected[];
  // An empty or all-note answer is not an improvement on the parser's, and
  // neither is one that lost a cue the parser kept. (A list of people answered
  // with fewer items than people counts as a lost cue — see parserOutOfDepth.)
  const why = cloud.length === 0 ? 'empty' : parserGaveUp(cloud) ? 'all-notes' : cloudLostACue(phrase, local, cloud) ? 'lost-a-cue' : null;
  if (why) {
    return { items: local, source: 'parser', allowance: reply.allowance, notice: null, trace: { parser: local, asked: true, model, cloud, why } };
  }
  return { items: cloud, source: 'cloud', allowance: reply.allowance, notice: null, trace: { parser: local, asked: true, model, cloud } };
}

/** A cloud item as the single intent the voice pipeline saves. Notes and contacts stay with the parser. */
export function toCaptureIntent(d: Detected): CaptureIntent | null {
  switch (d.type) {
    case 'event':
      return { kind: 'event', title: d.title, date: d.date, startTime: d.startTime, duration: d.duration, ...(d.weekdays ? { weekdays: d.weekdays } : {}) };
    case 'reminder':
      return {
        kind: 'reminder',
        title: d.title,
        date: d.date,
        time: d.time,
        ...(d.recurrence ? { recurrence: d.recurrence } : {}),
        ...(d.customInterval && (d.customUnit === 'minutes' || d.customUnit === 'hours')
          ? { customInterval: d.customInterval, customUnit: d.customUnit }
          : {}),
        ...(d.until ? { until: d.until } : {}),
        ...(d.weekdays ? { weekdays: d.weekdays } : {}),
        ...(d.tone ? { tone: d.tone } : {}),
      };
    case 'task':
      return { kind: 'task', title: d.title, date: d.date ?? new Date().toISOString().slice(0, 10) };
    default:
      return null;
  }
}

/** Voice: one transcript, one intent. Same policy, first actionable cloud item wins. */
export async function classifyForVoice(text: string, ctx: PolicyContext): Promise<PolicyResult<CaptureIntent>> {
  const phrase = text.trim();
  const local = heuristicCapture(phrase);
  if (!phrase || !(await aiOn(ctx))) return { items: local, source: 'parser', notice: null };

  const localItems = heuristicClassifyMulti(phrase);
  const worthAsking =
    ctx.tier === 'plus' || ctx.remaining === null || ctx.remaining > 0;
  if (!worthAsking) return { items: local, source: 'parser', notice: null };

  const reply = await askCloud(phrase, ctx);
  if ('notice' in reply) return { items: local, source: 'parser', notice: reply.notice };
  const cloudItems = reply.items as Detected[];
  if (cloudLostACue(phrase, localItems, cloudItems)) {
    return { items: local, source: 'parser', allowance: reply.allowance, notice: null };
  }
  const first = cloudItems.map(toCaptureIntent).find((i): i is CaptureIntent => i !== null);
  if (!first) return { items: local, source: 'parser', allowance: reply.allowance, notice: null };
  return { items: first, source: 'cloud', allowance: reply.allowance, notice: null };
}
