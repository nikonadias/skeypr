import { normalizeCloudItems } from './captureSchema';
import { heuristicClassifyMulti, parserGaveUp, parserOutOfDepth, type Detected } from './classify';
import { classifyViaCloud, CloudQuotaError } from './cloudCapture';

/**
 * Classify with the cloud as a FALLBACK, never as the front door.
 *
 * Order matters and is deliberate:
 *  1. the deterministic parser — free, instant, offline, and right about the
 *     ordinary phrasings;
 *  2. the relay, only when (1) produced nothing but journal notes OR left out
 *     something the phrase plainly asked for (an interval, a bound, a weekday
 *     set) — see parserOutOfDepth;
 *  3. whatever (1) said, if the relay is unreachable, out of quota, or slow.
 *
 * So the network is never in the critical path for a phrase the app already
 * understands, and a dead relay degrades to exactly the behaviour that shipped
 * before rather than to an error.
 *
 * Lives apart from ./classify so that module stays pure: this file is the only
 * path from the parser to storage (consent) and the network.
 */
export async function classifyEntryWithCloud(
  input: string,
  cloud: {
    token?: string | null;
    classify?: typeof classifyViaCloud;
    now?: Date;
    onQuotaExceeded?: () => void;
  } = {},
): Promise<{ items: Detected[]; source: 'parser' | 'cloud' }> {
  const text = input.trim();
  if (!text) return { items: [], source: 'parser' };

  const local = heuristicClassifyMulti(text);
  const worthACall = parserOutOfDepth(text, local);
  if (!cloud.token || !worthACall) return { items: local, source: 'parser' };

  try {
    const call = cloud.classify ?? classifyViaCloud;
    const { items } = await call(text, cloud.token, { now: cloud.now });
    const normalized = normalizeCloudItems(items, cloud.now) as Detected[];
    // An empty or all-note cloud answer is not an improvement — keep the local
    // one rather than churning the UI for nothing.
    if (normalized.length === 0 || parserGaveUp(normalized)) return { items: local, source: 'parser' };
    return { items: normalized, source: 'cloud' };
  } catch (error) {
    if (error instanceof CloudQuotaError) cloud.onQuotaExceeded?.();
    return { items: local, source: 'parser' };
  }
}
