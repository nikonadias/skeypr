/**
 * Calendar feed subscriptions — the service layer over services/icsImport.ts.
 *
 * WHY THIS EXISTS: the ICS parser was already good, but it was wired to a
 * ONE-SHOT import against a SINGLE remembered URL (`skeypr_ics_url`). A student
 * who added their Canvas feed in week 1 saw nothing added after it — every
 * assignment created later was invisible, and no screen said the data was
 * stale. That is an import, not a service.
 *
 * A service means: many named feeds, kept fresh on their own, with the sync
 * state visible so the user can tell "up to date" from "quietly broken".
 *
 * PRIVACY: unchanged from icsImport — feeds are fetched directly from the
 * user's own provider and parsed on-device. No account login, no OAuth, no
 * credentials, and nothing about the calendar leaves the phone. A feed URL is a
 * capability token, so it lives in the local store and is never logged.
 */

/** How the feed is fetched/labelled. Detected from the URL, never asked for. */
export type FeedProvider = 'canvas' | 'google' | 'apple' | 'outlook' | 'other';

/**
 * What the feed mostly contains. Canvas feeds are coursework (assignment due
 * dates), which the agenda can treat differently from a normal appointment.
 */
export type FeedKind = 'coursework' | 'general';

export type SyncState = 'never' | 'fresh' | 'stale' | 'error';

export interface CalendarFeed {
  id: string;
  /** Normalized https URL. */
  url: string;
  label: string;
  provider: FeedProvider;
  kind: FeedKind;
  color: string;
  addedAt: string;
  /** ISO timestamp of the last SUCCESSFUL sync, or null if it has never worked. */
  lastSyncedAt: string | null;
  /** Events added by the most recent successful sync. */
  lastAdded: number;
  /** Message from the most recent failure, cleared on success. */
  lastError: string | null;
  enabled: boolean;
}

/** Refresh cadence. Coursework moves during the day, so feeds go stale quickly. */
export const SYNC_INTERVAL_HOURS = 6;

const PROVIDER_PATTERNS: { provider: FeedProvider; test: RegExp }[] = [
  { provider: 'canvas', test: /instructure\.com|\/feeds\/calendars\//i },
  { provider: 'google', test: /calendar\.google\.com|google\.com\/calendar/i },
  { provider: 'apple', test: /icloud\.com|caldav\.icloud/i },
  { provider: 'outlook', test: /outlook\.(office|office365|live)\.com|outlook\.com/i },
];

const PROVIDER_COLORS: Record<FeedProvider, string> = {
  canvas: '#E5643E',
  google: '#4E8CFF',
  apple: '#C8C8C8',
  outlook: '#3A7BD5',
  other: '#6FB7FF',
};

const PROVIDER_LABELS: Record<FeedProvider, string> = {
  canvas: 'Canvas',
  google: 'Google Calendar',
  apple: 'Apple Calendar',
  outlook: 'Outlook',
  other: 'Calendar feed',
};

export function detectProvider(url: string): FeedProvider {
  for (const { provider, test } of PROVIDER_PATTERNS) {
    if (test.test(url)) return provider;
  }
  return 'other';
}

/** Canvas feeds are assignment due dates; everything else is general. */
export function kindForProvider(provider: FeedProvider): FeedKind {
  return provider === 'canvas' ? 'coursework' : 'general';
}

export function colorForProvider(provider: FeedProvider): string {
  return PROVIDER_COLORS[provider];
}

export function labelForProvider(provider: FeedProvider): string {
  return PROVIDER_LABELS[provider];
}

/**
 * Normalize for storage and comparison: trim, upgrade webcal://, drop a
 * trailing slash. Case is preserved — feed paths often carry a case-sensitive
 * token, so lowercasing would break the URL.
 */
export function normalizeFeedUrl(raw: string): string {
  return raw.trim().replace(/^webcal:\/\//i, 'https://').replace(/\/+$/, '');
}

export function isValidFeedUrl(raw: string): boolean {
  const url = normalizeFeedUrl(raw);
  return /^https:\/\/[^\s]+\.[^\s]+/i.test(url);
}

/** True when `url` is already subscribed (compared normalized). */
export function findExistingFeed(feeds: CalendarFeed[], url: string): CalendarFeed | undefined {
  const normalized = normalizeFeedUrl(url);
  return feeds.find((f) => f.url === normalized);
}

export function makeFeed(
  url: string,
  opts: { id: string; now?: Date; label?: string } ,
): CalendarFeed {
  const normalized = normalizeFeedUrl(url);
  const provider = detectProvider(normalized);
  return {
    id: opts.id,
    url: normalized,
    label: opts.label?.trim() || labelForProvider(provider),
    provider,
    kind: kindForProvider(provider),
    color: colorForProvider(provider),
    addedAt: (opts.now ?? new Date()).toISOString(),
    lastSyncedAt: null,
    lastAdded: 0,
    lastError: null,
    enabled: true,
  };
}

export function hoursSinceSync(feed: CalendarFeed, now: Date = new Date()): number | null {
  if (!feed.lastSyncedAt) return null;
  const then = Date.parse(feed.lastSyncedAt);
  if (Number.isNaN(then)) return null;
  return (now.getTime() - then) / 3_600_000;
}

/**
 * Sync state for display. `error` outranks staleness: a feed that failed an
 * hour ago is broken, not fresh, even though it synced recently before that.
 */
export function syncState(feed: CalendarFeed, now: Date = new Date()): SyncState {
  if (feed.lastError) return 'error';
  const hours = hoursSinceSync(feed, now);
  if (hours === null) return 'never';
  return hours >= SYNC_INTERVAL_HOURS ? 'stale' : 'fresh';
}

/**
 * Feeds due for a background refresh. Disabled feeds are skipped; feeds that
 * previously errored ARE retried, because the usual cause is a dropped network
 * rather than a bad URL, and a feed that gives up silently is the failure mode
 * this whole service exists to remove.
 */
export function feedsNeedingSync(feeds: CalendarFeed[], now: Date = new Date()): CalendarFeed[] {
  return feeds.filter((f) => f.enabled && syncState(f, now) !== 'fresh');
}

/** Roll-up for the header: the worst state across all enabled feeds. */
export function overallSyncState(feeds: CalendarFeed[], now: Date = new Date()): SyncState | null {
  const active = feeds.filter((f) => f.enabled);
  if (active.length === 0) return null;
  const states = active.map((f) => syncState(f, now));
  if (states.includes('error')) return 'error';
  if (states.includes('never')) return 'never';
  if (states.includes('stale')) return 'stale';
  return 'fresh';
}
