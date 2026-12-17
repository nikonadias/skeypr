import AsyncStorage from '@react-native-async-storage/async-storage';

import { normalizeCloudItems, CAPTURE_JSON_SCHEMA, buildSystemPrompt, SCHEMA_VERSION } from '../captureSchema';
import { heuristicClassifyMulti, parserOutOfDepth, type Detected } from '../classify';
import { classifyForAdd } from '../classifyPolicy';
import { classifyViaCloud, REASON_MODEL, CAPTURE_MODEL } from '../cloudCapture';
import { detectNameList, isHardCapture } from '../nameList';
import { scrubForCloudIndexed } from '../privacy';
import { CAPTURE_TRACE_MAX, readCaptureTrace, recordCapture } from '@/services/captureTrace';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

/**
 * The bug of 2026-10-06: a typed list of names with an instruction at the end
 * was filed as ONE journal note. These pin every layer that let it through.
 */

const BLOCK = 'John Smith\nMaria Lopez\nDavid Chen\nAdd these to my contacts';

describe('detectNameList', () => {
  it('reads people one per line with a trailing instruction', () => {
    const list = detectNameList(BLOCK)!;
    expect(list.people.map((p) => p.name)).toEqual(['John Smith', 'Maria Lopez', 'David Chen']);
    expect(list.instruction).toBe('Add these to my contacts');
    expect(list.wantsContacts).toBe(true);
  });

  it('reads the instruction first', () => {
    const list = detectNameList('Save these people:\nJohn Smith\nMaria Lopez')!;
    expect(list.people).toHaveLength(2);
    expect(list.wantsContacts).toBe(true);
  });

  it('accepts lower-case names once the instruction says they are contacts', () => {
    const list = detectNameList('john smith\nmaria lopez\nadd them to my contacts')!;
    expect(list.people.map((p) => p.name)).toEqual(['john smith', 'maria lopez']);
  });

  it('keeps the company, phone and email that sit on a line', () => {
    const list = detectNameList('Maria Lopez - Stripe 305-555-0100\nJohn Smith (Acme) john@acme.com\nadd to my leads')!;
    expect(list.people[0]).toEqual({ name: 'Maria Lopez', company: 'Stripe', phone: '3055550100' });
    expect(list.people[1]).toEqual({ name: 'John Smith', company: 'Acme', email: 'john@acme.com' });
  });

  it('strips bullets and numbering', () => {
    const list = detectNameList('1. John Smith\n2. Maria Lopez\n- David Chen\nput them in my contacts')!;
    expect(list.people.map((p) => p.name)).toEqual(['John Smith', 'Maria Lopez', 'David Chen']);
  });

  it('reads a comma list on one line, instruction after', () => {
    const list = detectNameList('John Smith, Maria Lopez and David Chen add these to my contacts')!;
    expect(list.people.map((p) => p.name)).toEqual(['John Smith', 'Maria Lopez', 'David Chen']);
    expect(list.wantsContacts).toBe(true);
  });

  it('reads a comma list on one line, instruction before a colon', () => {
    const list = detectNameList('Add these to my contacts: John Smith, Maria Lopez, David Chen')!;
    expect(list.people).toHaveLength(3);
  });

  it('reads the instruction wrapped around the names', () => {
    const list = detectNameList('add John Smith, Maria Lopez and David Chen to my contacts')!;
    expect(list.people.map((p) => p.name)).toEqual(['John Smith', 'Maria Lopez', 'David Chen']);
    expect(list.wantsContacts).toBe(true);
  });

  it('picks up a list the instruction named', () => {
    expect(detectNameList('John Smith\nMaria Lopez\nput them in my Miami realtors list')!.list).toBe('Miami realtors');
    expect(detectNameList(BLOCK)!.list).toBeUndefined();
  });

  it('does not decide what a list is for when the instruction is about something else', () => {
    const list = detectNameList('John Smith\nMaria Lopez\nremind me to call each of them tomorrow')!;
    expect(list.people).toHaveLength(2);
    expect(list.wantsContacts).toBe(false);
  });

  it.each([
    'buy milk and eggs',
    'remind me to call John tomorrow and also pay rent on the 15th',
    'Lunch, Dinner and Coffee',
    'met Sarah Chen at the mixer',
    'today i feel tired and grateful',
    'gym mon wed fri 6am',
    'I had a long talk with Maria.\nShe wants the proposal by Friday.\nNot sure about the price.',
  ])('leaves ordinary text alone: %s', (text) => {
    expect(detectNameList(text)).toBeNull();
  });
});

describe('the parser on a list of people', () => {
  it('answers with one contact per person, not one note', () => {
    const items = heuristicClassifyMulti(BLOCK);
    expect(items.map((i) => i.type)).toEqual(['contact', 'contact', 'contact']);
    expect(parserOutOfDepth(BLOCK, items)).toBe(false);
  });

  it('carries a named list onto every contact', () => {
    const items = heuristicClassifyMulti('John Smith\nMaria Lopez\nput them in my Miami realtors list');
    expect(items.every((i) => i.type === 'contact' && i.list === 'Miami realtors')).toBe(true);
  });

  it('says it is out of its depth when the instruction is not about contacts', () => {
    const text = 'John Smith\nMaria Lopez\nDavid Chen\nremind me to call each of them tomorrow';
    const items = heuristicClassifyMulti(text);
    // Whatever single blob it produced, one item for three people is wrong.
    expect(parserOutOfDepth(text, items)).toBe(true);
  });

  it('says so for a bare list too', () => {
    const text = 'John Smith\nMaria Lopez\nDavid Chen';
    expect(parserOutOfDepth(text, heuristicClassifyMulti(text))).toBe(true);
    expect(parserOutOfDepth(text)).toBe(true);
  });
});

describe('the cloud schema, version 2', () => {
  it('can say contact', () => {
    expect(SCHEMA_VERSION).toBe(2);
    expect(CAPTURE_JSON_SCHEMA.properties.items.items.properties.kind.enum).toContain('contact');
    const prompt = buildSystemPrompt(new Date('2026-10-06T10:00:00'), 'America/New_York');
    expect(prompt).toMatch(/ONE "contact" item PER\s+person/);
    expect(prompt).toMatch(/instruction at the start or the end/);
  });

  it('normalises contacts, with role as the job title', () => {
    const out = normalizeCloudItems([
      { kind: 'contact', title: 'Maria Lopez', company: 'Stripe', role: 'VP Sales', email: 'm@stripe.com', phone: '+13055550100', list: 'Miami' },
      { kind: 'contact', title: 'John Smith' },
    ]);
    expect(out).toEqual([
      { type: 'contact', name: 'Maria Lopez', company: 'Stripe', title: 'VP Sales', phone: '+13055550100', email: 'm@stripe.com', list: 'Miami' },
      { type: 'contact', name: 'John Smith' },
    ]);
  });

  it('drops a placeholder that never found its way home', () => {
    const out = normalizeCloudItems([{ kind: 'contact', title: 'John Smith', email: '[email3]', phone: '[phone]' }]);
    expect(out).toEqual([{ type: 'contact', name: 'John Smith' }]);
  });
});

describe('numbered placeholders', () => {
  it('keeps emails and numbers on the device and puts them back', () => {
    const { text, restore } = scrubForCloudIndexed('John Smith john@acme.com 305-555-0100\nMaria Lopez maria@stripe.com');
    expect(text).not.toMatch(/acme|stripe\.com|555/);
    expect(text).toContain('[email1]');
    expect(text).toContain('[email2]');
    expect(text).toContain('[phone1]');
    expect(restore('[email2]')).toBe('maria@stripe.com');
    expect(restore('[phone1]')).toBe('305-555-0100');
    expect(restore('[email9]')).toBe('[email9]');
  });

  it('gives a repeated value the same token', () => {
    const { text } = scrubForCloudIndexed('a@b.co and again a@b.co');
    expect(text).toBe('[email1] and again [email1]');
  });
});

describe('classifyViaCloud', () => {
  beforeEach(async () => {
    await AsyncStorage.setItem('skeypr_ai_consent', JSON.stringify({ skeyprCloud: true }));
  });

  const reply = (items: unknown[]) =>
    ({ ok: true, status: 200, json: async () => ({ text: JSON.stringify({ items }) }) }) as unknown as Response;

  it('sends placeholders, not details, and restores them on the contact', async () => {
    let sent = '';
    const fetchImpl = (async (_url: unknown, init: { body: string }) => {
      sent = init.body;
      return reply([{ kind: 'contact', title: 'John Smith', email: '[email1]', phone: '[phone1]' }]);
    }) as unknown as typeof fetch;
    const out = await classifyViaCloud('John Smith john@acme.com 305-555-0100\nMaria Lopez\nadd to contacts', 'tok', { fetchImpl, hard: true });
    expect(sent).not.toContain('john@acme.com');
    expect(sent).not.toContain('305-555-0100');
    expect(JSON.parse(sent).model).toBe(REASON_MODEL);
    expect(JSON.parse(sent).maxOutputTokens).toBe(2048);
    expect(out.items[0]).toMatchObject({ email: 'john@acme.com', phone: '305-555-0100' });
  });

  it('stays on the fast model for an ordinary phrase', async () => {
    let sent = '';
    const fetchImpl = (async (_url: unknown, init: { body: string }) => {
      sent = init.body;
      return reply([]);
    }) as unknown as typeof fetch;
    await classifyViaCloud('lunch with sam tomorrow at noon', 'tok', { fetchImpl });
    expect(JSON.parse(sent).model).toBe(CAPTURE_MODEL);
  });
});

describe('the gate', () => {
  const cloudContacts: Detected[] = [
    { type: 'contact', name: 'John Smith' },
    { type: 'contact', name: 'Maria Lopez' },
    { type: 'contact', name: 'David Chen' },
  ];
  const ctx = (items: unknown[], seen?: (o: unknown) => void) => ({
    token: 'tok',
    tier: 'free' as const,
    remaining: 3,
    consent: async () => true,
    classify: (async (_t: string, _tok: string, options: unknown) => {
      seen?.(options);
      return { items };
    }) as never,
  });

  it('asks the reasoning model about a bare list on Free, and keeps its contacts', async () => {
    let options: { hard?: boolean } = {};
    const text = 'John Smith\nMaria Lopez\nDavid Chen';
    const out = await classifyForAdd(text, ctx(cloudContacts.map((c) => ({ kind: 'contact', title: (c as { name: string }).name })), (o) => (options = o as { hard?: boolean })));
    expect(options.hard).toBe(true);
    expect(out.source).toBe('cloud');
    expect(out.items.map((i) => i.type)).toEqual(['contact', 'contact', 'contact']);
    expect(out.trace).toMatchObject({ asked: true, model: REASON_MODEL });
  });

  it('turns a list plus "remind me to call each" into one reminder per person', async () => {
    const text = 'John Smith\nMaria Lopez\nremind me to call each of them tomorrow';
    const out = await classifyForAdd(
      text,
      ctx([
        { kind: 'reminder', title: 'Call John Smith', date: '2026-10-07', time: '09:00' },
        { kind: 'reminder', title: 'Call Maria Lopez', date: '2026-10-07', time: '09:00' },
      ]),
    );
    expect(out.source).toBe('cloud');
    expect(out.items).toHaveLength(2);
  });

  it('does not let the cloud collapse a list the parser got right', async () => {
    const out = await classifyForAdd(BLOCK, { ...ctx([{ kind: 'task', title: 'Add John Smith, Maria Lopez, David Chen to contacts' }]), tier: 'plus' });
    expect(out.source).toBe('parser');
    expect(out.items.map((i) => i.type)).toEqual(['contact', 'contact', 'contact']);
    expect(out.trace?.why).toBe('lost-a-cue');
  });

  it('answers a contacts list on the phone when signed out', async () => {
    const out = await classifyForAdd(BLOCK, { token: null, tier: 'free', remaining: null });
    expect(out.source).toBe('parser');
    expect(out.items).toHaveLength(3);
    expect(out.trace).toMatchObject({ asked: false });
  });
});

describe('isHardCapture', () => {
  it('is true for lists, several lines and long text; false for a phrase', () => {
    expect(isHardCapture(BLOCK)).toBe(true);
    expect(isHardCapture('a\nb\nc')).toBe(true);
    expect(isHardCapture('x'.repeat(300))).toBe(true);
    expect(isHardCapture('lunch with sam tomorrow at noon')).toBe(false);
  });
});

describe('the capture trace', () => {
  beforeEach(() => AsyncStorage.clear());

  it('keeps what was typed and what became of it, newest last, capped', async () => {
    for (let i = 0; i < CAPTURE_TRACE_MAX + 5; i++) {
      await recordCapture({ path: 'typed', input: `entry ${i}`, parser: [], asked: false, source: 'parser' });
    }
    const trace = await readCaptureTrace();
    expect(trace).toHaveLength(CAPTURE_TRACE_MAX);
    expect(trace[trace.length - 1]!.input).toBe(`entry ${CAPTURE_TRACE_MAX + 4}`);
    expect(trace[0]!.input).toBe('entry 5');
    expect(typeof trace[0]!.at).toBe('string');
  });

  it('reads as empty when the key is unreadable', async () => {
    await AsyncStorage.setItem('skeypr_capture_trace', '{not json');
    expect(await readCaptureTrace()).toEqual([]);
  });
});
