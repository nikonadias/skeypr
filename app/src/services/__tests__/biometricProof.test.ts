/**
 * requireBiometric: the only maker of a BiometricProof. Cancel is a decision,
 * no passcode at all is 'unavailable', and a native failure never throws.
 */
const mockLa: { level: number; success: boolean; throwOn: boolean; lastPrompt?: string } = {
  level: 2,
  success: true,
  throwOn: false,
};
jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
  AuthenticationType: { FINGERPRINT: 1, FACIAL_RECOGNITION: 2, IRIS: 3 },
  getEnrolledLevelAsync: jest.fn(async () => {
    if (mockLa.throwOn) throw new Error('native');
    return mockLa.level;
  }),
  authenticateAsync: jest.fn(async (opts: { promptMessage: string }) => {
    mockLa.lastPrompt = opts.promptMessage;
    return { success: mockLa.success };
  }),
  hasHardwareAsync: jest.fn(async () => true),
  isEnrolledAsync: jest.fn(async () => true),
  supportedAuthenticationTypesAsync: jest.fn(async () => [2]),
}));

import { checkDeviceOwner, requireBiometric } from '../biometric';

describe('requireBiometric', () => {
  it('hands back a proof naming the action after a successful prompt', async () => {
    const proof = await requireBiometric('Approve connecting Claude to your calendar');
    expect(proof).toMatchObject({ reason: 'Approve connecting Claude to your calendar' });
    expect((mockLa as { lastPrompt?: string }).lastPrompt).toBe('Approve connecting Claude to your calendar');
  });
  it('cancel is cancelled, not an error', async () => {
    mockLa.success = false;
    expect(await requireBiometric('x')).toBe('cancelled');
    mockLa.success = true;
  });
  it('no passcode at all is unavailable; a passcode-only phone still asks', async () => {
    mockLa.level = 0;
    expect(await requireBiometric('x')).toBe('unavailable');
    mockLa.level = 1;
    expect(await requireBiometric('x')).toMatchObject({ reason: 'x' });
    mockLa.level = 2;
  });
  it('a native failure is unavailable, never a throw', async () => {
    mockLa.throwOn = true;
    expect(await requireBiometric('x')).toBe('unavailable');
    mockLa.throwOn = false;
  });
});

describe('checkDeviceOwner', () => {
  afterEach(() => {
    mockLa.level = 2;
    mockLa.success = true;
    mockLa.throwOn = false;
  });
  it('a phone with only a passcode still asks, it does not open', async () => {
    mockLa.level = 1;
    mockLa.success = false;
    expect(await checkDeviceOwner('Unlock Skeypr')).toBe('refused');
    mockLa.success = true;
    expect(await checkDeviceOwner('Unlock Skeypr')).toBe('passed');
  });
  it('no passcode at all is the one answer that means nothing can be asked', async () => {
    mockLa.level = 0;
    expect(await checkDeviceOwner('Unlock Skeypr')).toBe('no-passcode');
  });
  it('a native failure is a refusal, so an error never opens the lock', async () => {
    mockLa.throwOn = true;
    expect(await checkDeviceOwner('Unlock Skeypr')).toBe('refused');
  });
});
