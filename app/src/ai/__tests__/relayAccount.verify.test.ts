import { RelayAccountError, verifyPurchase } from '@/ai/relayAccount';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

const reply = (status: number, body: unknown) =>
  (async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;

describe('verifyPurchase', () => {
  it('posts the transaction with the account token and reads a yes', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ tier: 'plus', until: 123, productId: 'com.skeypr.app.plus.monthly', environment: 'Sandbox' }), {
        status: 200,
      });
    }) as unknown as typeof fetch;
    const v = await verifyPurchase('tok', '2000000000000001', fetchImpl);
    expect(v).toEqual({ ok: true, tier: 'plus', until: 123, productId: 'com.skeypr.app.plus.monthly', environment: 'Sandbox' });
    expect(calls[0].url).toMatch(/\/billing\/verify$/);
    expect(calls[0].init?.method).toBe('POST');
    expect((calls[0].init?.headers as Record<string, string>).authorization).toBe('Bearer tok');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ transactionId: '2000000000000001' });
  });

  it('a 402 is an answer with a reason, not an error', async () => {
    const v = await verifyPurchase('tok', 't', reply(402, { error: 'not_entitled', reason: 'wrong_account', tier: 'free', until: null }));
    expect(v).toEqual({ ok: false, reason: 'wrong_account', tier: 'free', until: null });
  });

  it('anything else throws, so the caller keeps the transaction open', async () => {
    await expect(verifyPurchase('tok', 't', reply(502, { error: 'apple_unavailable' }))).rejects.toBeInstanceOf(RelayAccountError);
    await expect(verifyPurchase('tok', 't', reply(503, { error: 'billing_disabled' }))).rejects.toThrow(/503/);
  });
});
