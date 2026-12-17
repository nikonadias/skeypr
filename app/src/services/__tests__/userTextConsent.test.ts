import AsyncStorage from '@react-native-async-storage/async-storage';

import { ConsentRequiredError, setConsent } from '@/ai/privacy';
import { needsTranslation, parseTranslations, translateTexts } from '@/services/userText';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

function relay(text: string) {
  const bodies: { messages: { content: string }[] }[] = [];
  const fetchImpl = jest.fn(async (_url: unknown, init?: { body?: string }) => {
    bodies.push(JSON.parse(init?.body ?? '{}'));
    return new Response(JSON.stringify({ content: [{ type: 'text', text }], stopReason: 'end_turn' }), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, bodies };
}

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe('translation and consent', () => {
  it('AI off means nothing is sent', async () => {
    const { fetchImpl } = relay('["x"]');
    await expect(translateTexts(['Dentist'], 'es', 'tok', fetchImpl)).rejects.toBeInstanceOf(ConsentRequiredError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('a label with a number or an address never goes out', async () => {
    await setConsent({ skeyprCloud: true, thirdPartyModels: true });
    const { fetchImpl, bodies } = relay('["Dentista"]');
    const got = await translateTexts(['Dentist', 'Call Dr Lee 305 555 1111', 'ana@x.com lunch'], 'es', 'tok', fetchImpl);
    expect(got).toEqual({ Dentist: 'Dentista' });
    expect(bodies[0]!.messages[0]!.content).toBe('["Dentist"]');
  });

  it('nothing sendable means no call at all', async () => {
    await setConsent({ skeyprCloud: true, thirdPartyModels: true });
    const { fetchImpl } = relay('[]');
    expect(await translateTexts(['Call 305 555 1111'], 'es', 'tok', fetchImpl)).toEqual({});
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('English is not translated into English', () => {
    expect(needsTranslation('en')).toBe(false);
    expect(needsTranslation('es')).toBe(true);
  });

  it('a __proto__ title is a plain key', () => {
    const got = parseTranslations('["hola"]', ['__proto__']);
    expect(Object.keys(got)).toEqual(['__proto__']);
    expect(typeof got.toString).toBe('undefined');
  });
});
