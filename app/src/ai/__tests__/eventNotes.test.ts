import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  aiActionable,
  intakeActionable,
  mapsUrl,
  notesKey,
  rulesActionable,
  summarizeEventNotes,
  verifyActionable,
  wantsAi,
} from '@/ai/eventNotes';
import { setConsent } from '@/ai/privacy';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

/** A whole pasted invite: link, a venue over three lines, a blurb, an agenda, hosts. */
const BUILDER_MIAMI = `Builder Miami: AI Night
https://lu.ma/builder-miami

Location
The LAB Miami
400 NW 26th St
Miami, FL 33127

Join founders and builders for an evening of demos, conversation and community. Builder Miami brings together the people shipping the next wave of AI products in South Florida. Bring a friend and your laptop.

Agenda
6:00 PM Doors open and networking
7:00 PM Lightning demos
8:30 PM Closing remarks

Hosted by
Ana Rivera, Founder at Builder Miami
Marcus Lee, Partner at Sunshine Ventures
https://instagram.com/buildermiami`;

const EXPECTED = {
  address: '400 NW 26th St, Miami, FL 33127',
  link: 'https://lu.ma/builder-miami',
  agenda: [
    { time: '6:00 PM', label: 'Doors open and networking' },
    { time: '7:00 PM', label: 'Lightning demos' },
    { time: '8:30 PM', label: 'Closing remarks' },
  ],
};

/** A relay that answers with `reply` as the model's JSON, and records what was sent. */
function relay(reply: unknown) {
  const sent: string[] = [];
  const fn = (async (_url: string, init: { body: string }) => {
    sent.push((JSON.parse(init.body) as { messages: { content: string }[] }).messages[0].content);
    return { ok: true, status: 200, json: async () => ({ text: JSON.stringify(reply), servedBy: 'skeypr-capture' }) };
  }) as unknown as typeof fetch;
  return { fn, sent };
}

const failing = (async () => {
  throw new TypeError('Network request failed');
}) as unknown as typeof fetch;

/** Only the three fields; nothing about hosts or the blurb. */
const fields = (a: object) => {
  const { address, link, agenda } = a as Record<string, unknown>;
  return Object.fromEntries(Object.entries({ address, link, agenda }).filter(([, v]) => v !== undefined));
};

beforeEach(async () => {
  await AsyncStorage.clear();
  await setConsent({ skeyprCloud: true });
});

describe('the rules read', () => {
  it('takes a Builder Miami invite down to address, link and agenda', () => {
    const a = rulesActionable(BUILDER_MIAMI, 1);
    expect(fields(a)).toEqual(EXPECTED);
    expect(Object.keys(a).sort()).toEqual(['address', 'agenda', 'link', 'parsedAt', 'source', 'textKey']);
    expect(a.source).toBe('rules');
    expect(JSON.stringify(a)).not.toMatch(/Ana Rivera|Marcus|evening of demos|instagram/);
  });

  it('reads an address on one line', () => {
    expect(rulesActionable('Dinner at 1100 Biscayne Blvd, Miami, FL 33132 with the team').address).toBe('1100 Biscayne Blvd, Miami, FL 33132');
  });

  it('finds nothing in a short plain note', () => {
    expect(fields(rulesActionable('Bring the charger'))).toEqual({});
    expect(intakeActionable('Bring the charger')).toEqual({});
  });

  it('is stored at import for a long note', () => {
    expect(fields(intakeActionable(BUILDER_MIAMI).actionable!)).toEqual(EXPECTED);
  });
});

describe('the AI read', () => {
  it('keeps exactly address, link and agenda; hosts and blurb are dropped', async () => {
    const { fn, sent } = relay({
      address: '400 NW 26th St, Miami, FL [zip1]',
      link: '[link1]',
      agenda: [
        { time: '6:00 PM', label: 'Doors open and networking' },
        { time: '7:00 PM', label: 'Lightning demos' },
        { time: '8:30 PM', label: 'Closing remarks' },
      ],
      hosts: ['Ana Rivera', 'Marcus Lee'],
      blurb: 'An evening of demos',
    });
    const a = await summarizeEventNotes(BUILDER_MIAMI, { token: 'tok', fetchImpl: fn, now: 5 });
    expect(a.source).toBe('ai');
    expect(fields(a)).toEqual(EXPECTED);
    expect(Object.keys(a).sort()).toEqual(['address', 'agenda', 'link', 'parsedAt', 'source', 'textKey']);
    // No link or zip leaves the phone; the model points at them by token.
    expect(sent[0]).not.toMatch(/lu\.ma|33127/);
    expect(sent[0]).toContain('[link1]');
  });

  it('rejects an address that is not in the notes', async () => {
    const notes = BUILDER_MIAMI.replace('400 NW 26th St\nMiami, FL 33127\n', '');
    const { fn } = relay({ address: '123 Main St, Springfield, IL 62701', link: '[link1]', agenda: [] });
    const ai = await aiActionable(notes, 'tok', { fetchImpl: fn });
    expect(ai.address).toBeUndefined();
    expect(ai.link).toBe('https://lu.ma/builder-miami');
    const a = await summarizeEventNotes(notes, { token: 'tok', fetchImpl: fn });
    expect(a.address).toBeUndefined();
  });

  it('rejects a link, a time or a label that is not in the notes', () => {
    const out = verifyActionable(
      { link: 'https://evil.example', agenda: [{ time: '9:15 PM', label: 'Afterparty' }, { time: '7:00 PM', label: 'Lightning demos' }] },
      BUILDER_MIAMI,
      ['https://lu.ma/builder-miami'],
    );
    expect(out).toEqual({ agenda: [{ time: '7:00 PM', label: 'Lightning demos' }] });
  });

  it('falls back to the rules when the relay fails', async () => {
    const a = await summarizeEventNotes(BUILDER_MIAMI, { token: 'tok', fetchImpl: failing, now: 9 });
    expect(a.source).toBe('rules');
    expect(a.aiTried).toBe(true);
    expect(fields(a)).toEqual(EXPECTED);
  });

  it('falls back to the rules when signed out or consent is off', async () => {
    expect(fields(await summarizeEventNotes(BUILDER_MIAMI, { token: null }))).toEqual(EXPECTED);
    await setConsent({ skeyprCloud: false });
    const { fn, sent } = relay({});
    const a = await summarizeEventNotes(BUILDER_MIAMI, { token: 'tok', fetchImpl: fn });
    expect(sent).toEqual([]);
    expect(fields(a)).toEqual(EXPECTED);
  });
});

describe('asking once', () => {
  const key = notesKey(BUILDER_MIAMI);
  it('asks for a long note with no read, or a read of other text', () => {
    expect(wantsAi(BUILDER_MIAMI, null)).toBe(true);
    expect(wantsAi(BUILDER_MIAMI, { source: 'ai', parsedAt: 0, textKey: 'other' })).toBe(true);
  });
  it('never asks again after an AI answer, and never for a short note', () => {
    expect(wantsAi(BUILDER_MIAMI, { source: 'ai', parsedAt: 0, textKey: key })).toBe(false);
    expect(wantsAi('Bring the charger', null)).toBe(false);
  });
  it('asks again a day after a failed try', () => {
    const tried = { source: 'rules' as const, parsedAt: 1_000, textKey: key, aiTried: true };
    expect(wantsAi(BUILDER_MIAMI, tried, 2_000)).toBe(false);
    expect(wantsAi(BUILDER_MIAMI, tried, 1_000 + 24 * 3_600_000)).toBe(true);
  });
});

it('opens the address in Apple Maps', () => {
  expect(mapsUrl('400 NW 26th St, Miami, FL 33127')).toBe('https://maps.apple.com/?q=400%20NW%2026th%20St%2C%20Miami%2C%20FL%2033127');
});
