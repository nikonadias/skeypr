/**
 * Remote push, app side. Pinned: no token on a simulator, without permission,
 * or without an EAS project id — and never a throw; a tap on a push is read
 * for its kind and ids only.
 */
const mockEnv = { isDevice: true, granted: true, projectId: 'proj-1' as string | undefined, token: 'ExponentPushToken[abcdefghijklmnop]' };
jest.mock('expo-device', () => ({ get isDevice() { return mockEnv.isDevice; } }));
jest.mock('expo-constants', () => ({ __esModule: true, default: { get expoConfig() { return { extra: { eas: { projectId: mockEnv.projectId } } }; } } }));
jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  getPermissionsAsync: jest.fn(async () => ({ granted: mockEnv.granted, canAskAgain: true })),
  requestPermissionsAsync: jest.fn(async () => ({ granted: mockEnv.granted })),
  getExpoPushTokenAsync: jest.fn(async () => ({ data: mockEnv.token })),
}));

import { expoPushToken, pushKindOf } from '../notifications';

describe('expoPushToken', () => {
  it('is the token on a real phone with permission and a project id', async () => {
    expect(await expoPushToken()).toBe('ExponentPushToken[abcdefghijklmnop]');
  });
  it('is null on a simulator, without permission, or without a project id — never a throw', async () => {
    mockEnv.isDevice = false;
    expect(await expoPushToken()).toBeNull();
    mockEnv.isDevice = true;
    mockEnv.granted = false;
    expect(await expoPushToken()).toBeNull();
    mockEnv.granted = true;
    mockEnv.projectId = undefined;
    expect(await expoPushToken()).toBeNull();
    mockEnv.projectId = 'proj-1';
  });
});

describe('pushKindOf', () => {
  const response = (data: unknown) => ({ notification: { request: { content: { data } } } }) as never;
  it('reads the kind and the ids, and nothing else', () => {
    expect(pushKindOf(response({ type: 'connect_request', id: 'r1' }))).toEqual({ kind: 'connect_request', id: 'r1' });
    expect(pushKindOf(response({ type: 'proposals', family: 'f1', title: 'ignored' }))).toEqual({ kind: 'proposals', family: 'f1' });
    expect(pushKindOf(response({ type: 'something_else' }))).toBeNull();
    expect(pushKindOf(null)).toBeNull();
  });
});
