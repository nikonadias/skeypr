import {
  SYNC_INTERVAL_HOURS,
  detectProvider,
  feedsNeedingSync,
  findExistingFeed,
  hoursSinceSync,
  isValidFeedUrl,
  kindForProvider,
  makeFeed,
  normalizeFeedUrl,
  overallSyncState,
  syncState,
  type CalendarFeed,
} from '@/services/calendarFeeds';

const NOW = new Date('2026-08-29T12:00:00.000Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

function feed(over: Partial<CalendarFeed> = {}): CalendarFeed {
  return { ...makeFeed('https://example.com/cal.ics', { id: 'f1', now: NOW }), ...over };
}

describe('detectProvider', () => {
  it.each([
    ['https://fiu.instructure.com/feeds/calendars/user_abc.ics', 'canvas'],
    ['https://calendar.google.com/calendar/ical/x/private-y/basic.ics', 'google'],
    ['webcal://p12-caldav.icloud.com/published/2/abc', 'apple'],
    ['https://outlook.office365.com/owa/calendar/x/reachcalendar.ics', 'outlook'],
    ['https://example.edu/some/random.ics', 'other'],
  ])('%s -> %s', (url, expected) => {
    expect(detectProvider(url)).toBe(expected);
  });

  it('treats Canvas feeds as coursework and everything else as general', () => {
    expect(kindForProvider('canvas')).toBe('coursework');
    expect(kindForProvider('google')).toBe('general');
  });
});

describe('normalizeFeedUrl', () => {
  it('upgrades webcal:// to https://', () => {
    expect(normalizeFeedUrl('webcal://example.com/a.ics')).toBe('https://example.com/a.ics');
  });

  it('trims whitespace and a trailing slash', () => {
    expect(normalizeFeedUrl('  https://example.com/a/  ')).toBe('https://example.com/a');
  });

  it('preserves case — feed paths carry case-sensitive tokens', () => {
    const url = 'https://x.instructure.com/feeds/calendars/user_AbCdEf.ics';
    expect(normalizeFeedUrl(url)).toBe(url);
  });

  it('rejects things that are not feed links', () => {
    expect(isValidFeedUrl('not a url')).toBe(false);
    expect(isValidFeedUrl('http://insecure.com/a.ics')).toBe(false);
    expect(isValidFeedUrl('https://ok.com/a.ics')).toBe(true);
  });
});

describe('makeFeed', () => {
  it('labels and colors itself from the provider so the user names nothing', () => {
    const f = makeFeed('https://fiu.instructure.com/feeds/calendars/u.ics', { id: 'f', now: NOW });
    expect(f.label).toBe('Canvas');
    expect(f.kind).toBe('coursework');
    expect(f.color).toBeDefined();
    expect(f.enabled).toBe(true);
    expect(f.lastSyncedAt).toBeNull();
  });

  it('honours an explicit label', () => {
    expect(makeFeed('https://a.com/b.ics', { id: 'f', label: 'Work' }).label).toBe('Work');
  });
});

describe('syncState', () => {
  it('is never before a first successful sync', () => {
    expect(syncState(feed(), NOW)).toBe('never');
    expect(hoursSinceSync(feed(), NOW)).toBeNull();
  });

  it('is fresh inside the interval and stale past it', () => {
    expect(syncState(feed({ lastSyncedAt: hoursAgo(1) }), NOW)).toBe('fresh');
    expect(syncState(feed({ lastSyncedAt: hoursAgo(SYNC_INTERVAL_HOURS + 1) }), NOW)).toBe('stale');
  });

  it('reports error over freshness — a feed that just failed is broken, not fresh', () => {
    const f = feed({ lastSyncedAt: hoursAgo(1), lastError: 'Feed responded 404' });
    expect(syncState(f, NOW)).toBe('error');
  });
});

describe('feedsNeedingSync', () => {
  it('picks up stale, never-synced and errored feeds but leaves fresh ones alone', () => {
    const fresh = feed({ id: 'fresh', lastSyncedAt: hoursAgo(1) });
    const stale = feed({ id: 'stale', lastSyncedAt: hoursAgo(48) });
    const never = feed({ id: 'never' });
    const errored = feed({ id: 'err', lastSyncedAt: hoursAgo(1), lastError: 'offline' });

    const due = feedsNeedingSync([fresh, stale, never, errored], NOW).map((f) => f.id);
    expect(due).toEqual(['stale', 'never', 'err']);
  });

  it('skips disabled feeds', () => {
    const off = feed({ id: 'off', enabled: false });
    expect(feedsNeedingSync([off], NOW)).toEqual([]);
  });

  it('retries an errored feed rather than giving up silently', () => {
    const errored = feed({ lastError: 'network' });
    expect(feedsNeedingSync([errored], NOW)).toHaveLength(1);
  });
});

describe('overallSyncState', () => {
  it('is null with no active feeds', () => {
    expect(overallSyncState([], NOW)).toBeNull();
    expect(overallSyncState([feed({ enabled: false })], NOW)).toBeNull();
  });

  it('reports the worst state across feeds', () => {
    const fresh = feed({ id: 'a', lastSyncedAt: hoursAgo(1) });
    const stale = feed({ id: 'b', lastSyncedAt: hoursAgo(48) });
    const errored = feed({ id: 'c', lastError: 'x' });
    expect(overallSyncState([fresh], NOW)).toBe('fresh');
    expect(overallSyncState([fresh, stale], NOW)).toBe('stale');
    expect(overallSyncState([fresh, stale, errored], NOW)).toBe('error');
  });
});

describe('findExistingFeed', () => {
  it('matches regardless of webcal/trailing slash so a re-paste re-syncs instead of duplicating', () => {
    const existing = feed({ url: 'https://example.com/a.ics' });
    expect(findExistingFeed([existing], 'webcal://example.com/a.ics/')).toBe(existing);
  });
});
