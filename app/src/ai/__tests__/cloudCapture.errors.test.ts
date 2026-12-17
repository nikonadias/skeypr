import AsyncStorage from '@react-native-async-storage/async-storage';

import { classifyViaCloud, CloudPausedError, CloudQuotaError, CloudUnavailableError } from '@/ai/cloudCapture';
import { setConsent } from '@/ai/privacy';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

/**
 * The relay's refusals, mapped to what the app should do about each: a spent
 * daily allowance is told to the user with the allowance attached, a global
 * pause carries when it lifts, and anything else is a quiet fallback.
 */
function replying(status: number, body: unknown): typeof fetch {
  return (async () =>
    ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    }) as unknown as Response) as unknown as typeof fetch;
}

beforeEach(async () => {
  await AsyncStorage.clear();
  await setConsent({ skeyprCloud: true });
});

describe('classifyViaCloud error mapping', () => {
  it('429 daily_cap → CloudQuotaError with the allowance and whether Plus lifts it', async () => {
    const fetchImpl = replying(429, {
      error: 'daily_cap',
      upgradeable: true,
      allowance: { tier: 'free', used: 3, limit: 3, remaining: 0, resetsAt: 123 },
    });
    await expect(classifyViaCloud('x', 'tok', { fetchImpl })).rejects.toMatchObject({
      constructor: CloudQuotaError,
      upgradeable: true,
      allowance: { tier: 'free', used: 3, limit: 3, remaining: 0, resetsAt: 123 },
    });
  });

  it('429 rate_limited → a quiet fallback', async () => {
    await expect(classifyViaCloud('x', 'tok', { fetchImpl: replying(429, { error: 'rate_limited' }) })).rejects.toBeInstanceOf(
      CloudUnavailableError,
    );
  });

  it('503 ai_paused → CloudPausedError with resetsAt', async () => {
    await expect(classifyViaCloud('x', 'tok', { fetchImpl: replying(503, { error: 'ai_paused', resetsAt: 77 }) })).rejects.toMatchObject({
      constructor: CloudPausedError,
      resetsAt: 77,
    });
  });

  it('a 200 carries the allowance back', async () => {
    const fetchImpl = replying(200, {
      text: JSON.stringify({ items: [{ kind: 'task', title: 'milk' }] }),
      servedBy: 'skeypr-capture',
      allowance: { tier: 'plus', used: 12, limit: 300, remaining: 288, resetsAt: 5 },
    });
    const reply = await classifyViaCloud('milk', 'tok', { fetchImpl });
    expect(reply.items).toEqual([{ kind: 'task', title: 'milk' }]);
    expect(reply.allowance).toEqual({ tier: 'plus', used: 12, limit: 300, remaining: 288, resetsAt: 5 });
  });
});
