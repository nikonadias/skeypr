/**
 * The purchase pipeline's one law — verify with the relay, THEN finish with
 * StoreKit — and the small decisions around it: which purchase counts, what
 * a trial line says, and that a cancel is not an error.
 */
import type { Purchase } from 'expo-iap';

import type { PurchaseVerification } from '@/ai/relayAccount';
import {
  buyPlus,
  newestPlusPurchase,
  PLUS_SKUS,
  syncPurchases,
  toPlusProduct,
  verifyThenFinish,
  type VerifyDeps,
} from '@/services/purchases';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('expo-iap', () => ({
  initConnection: jest.fn(async () => true),
  endConnection: jest.fn(async () => true),
  fetchProducts: jest.fn(async () => []),
  getAvailablePurchases: jest.fn(async () => []),
  requestPurchase: jest.fn(async () => null),
  finishTransaction: jest.fn(async () => undefined),
  restorePurchases: jest.fn(async () => undefined),
  purchaseUpdatedListener: jest.fn(() => ({ remove: jest.fn() })),
  purchaseErrorListener: jest.fn(() => ({ remove: jest.fn() })),
  isUserCancelledError: (e: unknown) => (e as { code?: string })?.code === 'user-cancelled',
}));

function purchase(over: Partial<Purchase> = {}): Purchase {
  return {
    id: 't-1',
    transactionId: 't-1',
    productId: PLUS_SKUS.monthly,
    purchaseState: 'purchased',
    transactionDate: 1_000,
    isAutoRenewing: true,
    quantity: 1,
    store: 'apple',
    platform: 'ios',
    ...over,
  } as unknown as Purchase;
}

function deps(verdict: PurchaseVerification | Error) {
  const calls: string[] = [];
  const d: VerifyDeps = {
    verify: async () => {
      calls.push('verify');
      if (verdict instanceof Error) throw verdict;
      return verdict;
    },
    finish: async () => {
      calls.push('finish');
    },
  };
  return { d, calls };
}

const PLUS_OK: PurchaseVerification = { ok: true, tier: 'plus', until: 9_999, productId: PLUS_SKUS.monthly, environment: 'Sandbox' };

describe('verifyThenFinish', () => {
  it('asks the relay first and finishes only after a yes', async () => {
    const { d, calls } = deps(PLUS_OK);
    const outcome = await verifyThenFinish(purchase(), 'tok', d);
    expect(calls).toEqual(['verify', 'finish']);
    expect(outcome).toEqual({ kind: 'plus', until: 9_999, productId: PLUS_SKUS.monthly });
  });

  it('leaves the transaction open when the relay cannot be reached', async () => {
    const { d, calls } = deps(new Error('network'));
    const outcome = await verifyThenFinish(purchase(), 'tok', d);
    expect(calls).toEqual(['verify']);
    expect(outcome).toEqual({ kind: 'unverified' });
  });

  it('finishes a final refusal (another account) but not a not_found, which Apple may still answer', async () => {
    const wrong = deps({ ok: false, reason: 'wrong_account', tier: 'free', until: null });
    expect(await verifyThenFinish(purchase(), 'tok', wrong.d)).toEqual({ kind: 'not_entitled', reason: 'wrong_account' });
    expect(wrong.calls).toEqual(['verify', 'finish']);

    const missing = deps({ ok: false, reason: 'not_found', tier: 'free', until: null });
    expect(await verifyThenFinish(purchase(), 'tok', missing.d)).toEqual({ kind: 'not_entitled', reason: 'not_found' });
    expect(missing.calls).toEqual(['verify']);
  });

  it('a finish that throws does not undo a yes', async () => {
    const d: VerifyDeps = {
      verify: async () => PLUS_OK,
      finish: async () => {
        throw new Error('already finished');
      },
    };
    expect(await verifyThenFinish(purchase(), 'tok', d)).toMatchObject({ kind: 'plus' });
  });
});

describe('newestPlusPurchase / syncPurchases', () => {
  it('picks the newest purchased Plus transaction and ignores the rest', () => {
    const list = [
      purchase({ transactionId: 'old', transactionDate: 1 }),
      purchase({ transactionId: 'tip', productId: 'com.skeypr.app.tipjar', transactionDate: 50 }),
      purchase({ transactionId: 'pending', purchaseState: 'pending', transactionDate: 60 }),
      purchase({ transactionId: 'new', productId: PLUS_SKUS.yearly, transactionDate: 40 }),
    ];
    expect(newestPlusPurchase(list)?.transactionId).toBe('new');
    expect(newestPlusPurchase([])).toBeNull();
  });

  it('syncPurchases verifies the newest, or does nothing when the store holds none', async () => {
    const { d, calls } = deps(PLUS_OK);
    expect(await syncPurchases('tok', d, async () => [])).toBeNull();
    expect(calls).toEqual([]);
    expect(await syncPurchases('tok', d, async () => [purchase()])).toMatchObject({ kind: 'plus' });
    expect(calls).toEqual(['verify', 'finish']);
  });
});

describe('buyPlus', () => {
  it('sends the sku and the account token as a subscription request', async () => {
    const request = jest.fn(async () => purchase());
    const result = await buyPlus(PLUS_SKUS.yearly, 'uuid-token', request as never);
    expect(request).toHaveBeenCalledWith({
      request: { apple: { sku: PLUS_SKUS.yearly, appAccountToken: 'uuid-token' } },
      type: 'subs',
    });
    expect(result).toMatchObject({ status: 'requested', purchase: { transactionId: 't-1' } });
  });

  it('a cancel is a quiet outcome; anything else is an error', async () => {
    const cancel = jest.fn(async () => {
      throw Object.assign(new Error('cancelled'), { code: 'user-cancelled' });
    });
    expect(await buyPlus(PLUS_SKUS.monthly, 'x', cancel as never)).toEqual({ status: 'cancelled' });
    const boom = jest.fn(async () => {
      throw new Error('store down');
    });
    await expect(buyPlus(PLUS_SKUS.monthly, 'x', boom as never)).rejects.toThrow('store down');
  });
});

describe('toPlusProduct', () => {
  const base = {
    id: PLUS_SKUS.monthly,
    displayPrice: '$4.99',
    price: 4.99,
    currency: 'USD',
    title: 'Skeypr Plus',
    description: '',
    platform: 'ios',
    type: 'subs',
  };

  it('reads the store price and the introductory free trial', () => {
    const p = toPlusProduct({
      ...base,
      introductoryPricePaymentModeIOS: 'free-trial',
      introductoryPriceNumberOfPeriodsIOS: '1',
      introductoryPriceSubscriptionPeriodIOS: 'week',
    } as never);
    expect(p).toEqual({ sku: PLUS_SKUS.monthly, period: 'month', displayPrice: '$4.99', price: 4.99, currency: 'USD', trialDays: 7 });
  });

  it('has no trial line when the offer is not a free trial, and ignores foreign skus', () => {
    expect(toPlusProduct({ ...base, id: PLUS_SKUS.yearly, introductoryPricePaymentModeIOS: 'pay-up-front' } as never)).toMatchObject({
      period: 'year',
      trialDays: null,
    });
    expect(toPlusProduct({ ...base, id: 'com.other' } as never)).toBeNull();
  });
});
