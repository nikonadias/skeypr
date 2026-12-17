/**
 * The client that turns picked files into contacts to confirm. What matters:
 * a real name is required, multiple phones/emails survive, consent is enforced
 * at the wire, and the relay's quota/consent errors become typed ones the UI
 * can speak. Nothing here saves a contact — that is the confirm step's job.
 */
jest.mock('expo-file-system/legacy', () => ({
  readAsStringAsync: jest.fn(async () => 'QkFTRTY0'), // "BASE64"
}));

const consent = { skeyprCloud: true };
jest.mock('@/ai/privacy', () => ({
  requireConsent: jest.fn(async () => {
    if (!consent.skeyprCloud) throw new Error('consent');
  }),
}));

import {
  extractContacts,
  ExtractConsentError,
  ExtractQuotaError,
  normalizeExtracted,
  toParsedContact,
  type PickedFile,
} from '../extractContacts';

const file: PickedFile = { uri: 'file:///card.png', mimeType: 'image/png', name: 'card.png' };

const ok = (text: string): typeof fetch =>
  (async () => new Response(JSON.stringify({ text, servedBy: 'skeypr-reason' }), { status: 200 })) as unknown as typeof fetch;

beforeEach(() => {
  consent.skeyprCloud = true;
});

describe('normalizeExtracted', () => {
  it('keeps people with a name and drops the nameless', () => {
    const out = normalizeExtracted({
      contacts: [
        { name: 'Tanya Whitfield', company: 'NovaLoop', title: 'Founder', phones: ['+1 786 555 3312'], emails: ['tanya@novaloop.io'] },
        { company: 'Ghost Inc', emails: ['nobody@x.com'] }, // no name → dropped
      ],
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual({
      name: 'Tanya Whitfield',
      company: 'NovaLoop',
      title: 'Founder',
      phones: ['+1 786 555 3312'],
      emails: ['tanya@novaloop.io'],
    });
  });

  it('parses a JSON string and tolerates junk', () => {
    expect(normalizeExtracted('{"contacts":[{"name":"A","phones":["1","",2]}]}')[0]).toEqual({ name: 'A', phones: ['1'], emails: [] });
    expect(normalizeExtracted('not json')).toEqual([]);
    expect(normalizeExtracted({ nope: 1 })).toEqual([]);
  });

  it('maps a title into custom so no field is lost', () => {
    expect(toParsedContact({ name: 'A', title: 'CEO', phones: [], emails: [] }).custom).toEqual({ title: 'CEO' });
    expect(toParsedContact({ name: 'A', phones: [], emails: [] }).tags).toEqual(['scanned']);
  });
});

describe('extractContacts', () => {
  it('sends the file as an attachment and returns contacts to confirm', async () => {
    const spy = jest.fn(ok('{"contacts":[{"name":"Tanya Whitfield","emails":["tanya@novaloop.io"]}]}'));
    const res = await extractContacts([file], 'add this person', 'token-123', { fetchImpl: spy as unknown as typeof fetch });
    expect(res.contacts).toHaveLength(1);
    const body = JSON.parse((spy.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.messages[0].attachments[0]).toEqual({ mimeType: 'image/png', data: 'QkFTRTY0' });
    expect(body.messages[0].content).toBe('add this person');
    expect((spy.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ authorization: 'Bearer token-123' });
  });

  it('refuses when Skeypr AI is off, before any network call', async () => {
    consent.skeyprCloud = false;
    const spy = jest.fn(ok('{"contacts":[]}'));
    await expect(extractContacts([file], '', 't', { fetchImpl: spy as unknown as typeof fetch })).rejects.toBeInstanceOf(ExtractConsentError);
    expect(spy).not.toHaveBeenCalled();
  });

  it('turns a daily-cap 429 into a typed quota error', async () => {
    const capped = (async () => new Response(JSON.stringify({ error: 'daily_cap', upgradeable: true }), { status: 429 })) as unknown as typeof fetch;
    await expect(extractContacts([file], '', 't', { fetchImpl: capped })).rejects.toBeInstanceOf(ExtractQuotaError);
  });

  it('rejects more than five files without reading them', async () => {
    const many = Array.from({ length: 6 }, () => file);
    const spy = jest.fn(ok('{"contacts":[]}'));
    await expect(extractContacts(many, '', 't', { fetchImpl: spy as unknown as typeof fetch })).rejects.toThrow(/up to 5/);
    expect(spy).not.toHaveBeenCalled();
  });
});
