/**
 * Build region: which App Store record this binary is for.
 *
 * Eli, 2026-11-03, after Apple rejected 1.2.0 because China mainland was a
 * selected territory and the store copy named ChatGPT: "have a global version
 * and then a China version ... make sure that we do not break the Chinese law."
 *
 * One code base, two binaries. The region is baked at build time from
 * EXPO_PUBLIC_REGION ("global" by default, "cn" for the China build) and never
 * read from the device locale or the storefront at runtime: a Chinese reviewer
 * installs the China binary and sees no generative AI anywhere, whatever the
 * phone is set to, and a global user travelling in China keeps the app they
 * bought.
 *
 * What "cn" turns off, by construction and not by a toggle a person can flip:
 *   - every cloud model call (requireConsent throws RegionBlockedError before
 *     any consent is read, so cloud capture and the reasoning model fall back
 *     to the deterministic parser, which is the behaviour they already have
 *     when the relay is unreachable);
 *   - the assistant connector (Claude, Grok): ConnectHub shows only
 *     Calendars, ConnectView is never mounted, connectClient throws;
 *   - the AI consent onboarding, which would otherwise describe cloud models.
 * On-device speech to text (Whisper) stays: it generates nothing and sends
 * nothing. The China binary is the calendar.
 *
 * Still owed before a China build can ship, none of it code: an ICP filing
 * from a Chinese entity or a licensed local publisher (Apple requires it for
 * any China mainland listing since October 2023), and a backend reachable from
 * the mainland (Firebase and Google sign in are not). docs/CHINA-VARIANT.md.
 */

export type Region = 'global' | 'cn';

function readRegion(): Region {
  const raw = (process.env.EXPO_PUBLIC_REGION ?? 'global').trim().toLowerCase();
  return raw === 'cn' ? 'cn' : 'global';
}

export const REGION: Region = readRegion();

/** True when this binary may offer generative AI (cloud models, the assistant connector). */
export const AI_ALLOWED: boolean = REGION !== 'cn';

/** Thrown by every AI gate in a region whose build carries no generative AI. */
export class RegionBlockedError extends Error {
  readonly region: Region;

  constructor(region: Region = REGION) {
    super(`Generative AI is not part of the ${region} build`);
    this.name = 'RegionBlockedError';
    this.region = region;
  }
}

/** Throw unless this build may call a model. Cheap, synchronous, no storage. */
export function requireAiRegion(): void {
  if (!AI_ALLOWED) throw new RegionBlockedError();
}

/** For tests: evaluate the rule for a given region value without rebuilding. */
export function aiAllowedFor(region: string | undefined): boolean {
  return (region ?? 'global').trim().toLowerCase() !== 'cn';
}
