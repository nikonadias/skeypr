import AsyncStorage from '@react-native-async-storage/async-storage';

import { classifyViaCloud } from '@/ai/cloudCapture';
import { ConsentRequiredError, setConsent, setRedactionNames } from '@/ai/privacy';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

/**
 * The two guards that stand between a typed phrase and the relay. `privacy.ts`
 * always said every cloud path had to call them; the only cloud path called
 * neither, so consent defaulted to false and was never read, and the raw
 * phrase went out unscrubbed.
 */

/** A fetch that records what it was asked to send, and answers with no items. */
function spyFetch() {
  const sent: string[] = [];
  const fn = (async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as { messages: { content: string }[] };
    sent.push(body.messages[0].content);
    return {
      ok: true,
      status: 200,
      json: async () => ({ text: JSON.stringify({ items: [] }), servedBy: 'test' }),
    };
  }) as unknown as typeof fetch;
  return { fn, sent };
}

beforeEach(async () => {
  await AsyncStorage.clear();
  setRedactionNames([]);
});

describe('consent', () => {
  it('refuses to send anything when the user has not opted in', async () => {
    const { fn, sent } = spyFetch();

    await expect(
      classifyViaCloud('dinner with Ana at 7', 'token', { fetchImpl: fn }),
    ).rejects.toBeInstanceOf(ConsentRequiredError);

    // The point of the gate: nothing left the device.
    expect(sent).toEqual([]);
  });

  it('sends once the user has opted in', async () => {
    await setConsent({ skeyprCloud: true });
    const { fn, sent } = spyFetch();

    await classifyViaCloud('dinner at 7', 'token', { fetchImpl: fn });

    expect(sent).toHaveLength(1);
  });

  it('fails closed — a consent read that blows up is treated as "no"', async () => {
    jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('storage gone'));
    const { fn, sent } = spyFetch();

    await expect(classifyViaCloud('dinner at 7', 'token', { fetchImpl: fn })).rejects.toBeInstanceOf(
      ConsentRequiredError,
    );
    expect(sent).toEqual([]);
  });
});

describe('the outbound scrub', () => {
  it('strips a registered name before the phrase leaves the device', async () => {
    await setConsent({ skeyprCloud: true });
    setRedactionNames(['Ana']);
    const { fn, sent } = spyFetch();

    await classifyViaCloud('coffee with Ana at 7', 'token', { fetchImpl: fn });

    expect(sent[0]).not.toContain('Ana');
    // The rest of the phrase has to survive, or the classifier loses the intent.
    expect(sent[0]).toContain('coffee');
    expect(sent[0]).toContain('7');
  });
});
