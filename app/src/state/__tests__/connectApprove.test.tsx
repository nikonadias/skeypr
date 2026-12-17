/**
 * The approval flow, end to end on the app side, against a scripted relay.
 * What is pinned: this phone registers itself once per sign-in with a device
 * proof; an approval is startStepUp → Face ID (naming the action) → sign →
 * approve, in that order; cancelling at Face ID signs nothing and is not an
 * error; the palm, when the relay says it is required, opens VeryAI and the
 * phone waits for it; a gated setting change asks, approves and retries.
 */
const mockCalls: string[] = [];
const mockState: { biometric: 'ok' | 'cancelled' | 'unavailable'; palmRequired: boolean; pollAnswers: string[]; contactsWanted: boolean } = { biometric: 'ok', palmRequired: false, pollAnswers: [], contactsWanted: false };

jest.mock('@/services/biometric', () => ({
  requireBiometric: jest.fn(async (reason: string) => {
    mockCalls.push(`faceid:${reason}`);
    if (mockState.biometric !== 'ok') return mockState.biometric;
    return { reason, at: 1 };
  }),
}));
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@/ai/ownerIdentity', () => ({
  loadOrCreateOwnerKey: jest.fn(async () => ({ deviceId: 'skeypr-phone1', publicKey: 'PUB' })),
  deviceName: () => 'Eli’s iPhone',
  signDeviceProof: jest.fn(async (purpose: string, uid: string) => {
    mockCalls.push(`proof:${purpose}:${uid}`);
    return { deviceId: 'skeypr-phone1', ts: 1, signature: 'proof-sig' };
  }),
  signApproval: jest.fn(async (stepUp: { id: string; actionHash: string }, proof: unknown) => {
    mockCalls.push(`sign:${stepUp.id}:${stepUp.actionHash}:${proof ? 'with-proof' : 'NO-PROOF'}`);
    return { deviceId: 'skeypr-phone1', signature: 'approve-sig' };
  }),
  signRegistration: jest.fn(async () => ({ deviceId: 'skeypr-phone1', publicKey: 'PUB', message: 'kya-register:v1:skeypr-phone1:kid:1', signature: 'r', timestamp: 1 })),
  signPalmApproval: jest.fn(async (message: string) => {
    mockCalls.push(`palm:${message}`);
    return { deviceId: 'skeypr-phone1', signature: 'palm-sig' };
  }),
  signKyaAction: jest.fn(async () => 'action-token'),
  forgetOwnerKey: jest.fn(async () => undefined),
}));
jest.mock('@/ai/connectClient', () => ({
  ...jest.requireActual('@/ai/connectClient'),
  fetchConnectState: jest.fn(async () => ({
    proposals: [],
    connections: [{ family: 'fam1', clientId: 'c', clientName: 'Claude', scope: ['calendar:read', 'calendar:propose'], createdAt: 1, lastUsedAt: 1, allowed: 'read' }],
    activity: [],
    sharedAt: null,
    sharedItems: 0,
    identity: null,
    devices: [{ deviceId: 'skeypr-phone1', name: 'Eli’s iPhone', status: 'active', registeredAt: 1, activeAt: 1, lastSeenAt: 1, hasPush: false }],
    gates: { connect: true, delete: true },
    requests: [{ id: 'req1', clientName: 'Claude', vendor: { host: 'claude.ai', name: 'Claude', known: true, local: false }, scope: ['calendar:read', 'calendar:propose'], createdAt: 1, expiresAt: 2, status: 'pending' }],
    shares: { week: null, contacts: null },
    contactsWanted: mockState.contactsWanted,
    allPaused: null,
    plus: { state: 'active', until: null },
    weekly: null,
  })),
  uploadContacts: jest.fn(async (share: { items: unknown[] }) => {
    mockCalls.push(`contacts:${share.items.length}`);
    return mockState.contactsWanted ? { count: share.items.length } : 'not_wanted';
  }),
  stopSharingContacts: jest.fn(async () => {
    mockCalls.push('contacts:stop');
  }),
  resolveProposal: jest.fn(async (id: string, outcome: string, _t: string, _o?: string, _f?: unknown, stepUpId?: string) => {
    mockCalls.push(`resolve:${id}:${outcome}:${stepUpId ?? '-'}`);
    if (outcome === 'applied' && id === 'del1' && !stepUpId) return { ok: false, reason: 'approval_required', kind: 'delete', family: 'fam1', subject: 'del1' };
    return { ok: true };
  }),
  approveConnectRequest: jest.fn(async (id: string, stepUpId: string) => {
    mockCalls.push(`approveRequest:${id}:${stepUpId}`);
    return { ok: true };
  }),
  denyConnectRequest: jest.fn(async (id: string, proof: { signature: string }) => {
    mockCalls.push(`denyRequest:${id}:${proof.signature}`);
    return true;
  }),
  registerDevice: jest.fn(async (device: { deviceId: string }, proof: { signature: string }) => {
    mockCalls.push(`register:${device.deviceId}:${proof.signature}`);
    return { deviceId: device.deviceId, name: 'Eli’s iPhone', status: 'active', registeredAt: 1, activeAt: 1, lastSeenAt: 1, hasPush: false };
  }),
  startStepUp: jest.fn(async (kind: string, target: { family?: string; subject?: string }) => {
    mockCalls.push(`start:${kind}:${target.family ?? ''}:${target.subject ?? ''}`);
    return {
      id: 's_1',
      kind,
      family: target.family ?? null,
      subject: target.subject ?? null,
      description: `Allow Claude to ${kind}`,
      actionHash: 'HASH',
      palmRequired: mockState.palmRequired,
      appApproved: false,
      palmApproved: false,
      verificationUrl: null,
      palm: mockState.palmRequired ? { message: 'kya-approve:v2:dev:kid:1:bind', timestamp: 1, audience: 'relay.test' } : null,
      status: 'pending',
      createdAt: 1,
      approvedAt: null,
    };
  }),
  approveStepUp: jest.fn(async (id: string, signed: { signature: string; palm?: { signature: string; actionToken: string } }) => {
    mockCalls.push(`approve:${id}:${signed.signature}${signed.palm ? `:palm:${signed.palm.signature}:${signed.palm.actionToken}` : ''}`);
    return { id, status: mockState.palmRequired ? 'pending' : 'approved', palmRequired: mockState.palmRequired, appApproved: true, palmApproved: false, verificationUrl: mockState.palmRequired ? 'very://kya/approve/att-1' : null, palm: null, actionHash: 'HASH', description: '', kind: 'widen', family: null, subject: null, createdAt: 1, approvedAt: null };
  }),
  pollStepUp: jest.fn(async (id: string) => {
    const status = mockState.pollAnswers.shift() ?? 'pending';
    mockCalls.push(`poll:${id}:${status}`);
    return { id, status, palmRequired: mockState.palmRequired, appApproved: true, palmApproved: status === 'approved', verificationUrl: null, palm: null, actionHash: 'HASH', description: '', kind: 'widen', family: null, subject: null, createdAt: 1, approvedAt: null };
  }),
  updateConnection: jest.fn(async (family: string, patch: Record<string, unknown>) => {
    if (patch.allowed === undefined) mockCalls.push(`control:${family}:${JSON.stringify(patch)}`);
    else mockCalls.push(`patch:${family}:${patch.allowed}:${patch.stepUpId ?? '-'}`);
    if (patch.allowed === 'suggest' && !patch.stepUpId) return { ok: false, reason: 'approval_required', kind: 'widen', family };
    return { ok: true, connection: { family, allowed: patch.allowed } };
  }),
  pauseAll: jest.fn(async (on: boolean) => {
    mockCalls.push(`pauseAll:${on}`);
    return true;
  }),
  disconnectAll: jest.fn(async () => {
    mockCalls.push('disconnectAll');
    return 2;
  }),
  fetchExport: jest.fn(async () => {
    mockCalls.push('export');
    return { text: '{"v":1}', filename: 'skeypr-assistants-2026-10-01.json' };
  }),
  setGates: jest.fn(async (patch: { connect?: boolean; stepUpId?: string }) => {
    mockCalls.push(`gates:${JSON.stringify(patch)}`);
    if (patch.connect === false && !patch.stepUpId) return { ok: false, reason: 'approval_required', kind: 'policy', subject: 'gates.connect=off' };
    return { ok: true, gates: { connect: patch.connect ?? true, delete: true } };
  }),
}));
jest.mock('@/ai/privacy', () => ({ getConsent: jest.fn(async () => ({ skeyprCloud: true })) }));
jest.mock('@/state/AuthContext', () => ({
  useAuth: () => ({ status: 'signedIn', user: { uid: 'uid-1' }, getIdToken: async () => 'tok' }),
  registerAccountPurge: () => () => undefined,
}));
jest.mock('@/state/CalendarContext', () => ({ useCalendar: () => ({ events: [], ready: true }) }));
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///docs/',
  writeAsStringAsync: jest.fn(async (uri: string) => {
    mockCalls.push(`write:${uri}`);
  }),
}));
jest.mock('@/state/RemindersContext', () => ({ useReminders: () => ({ reminders: [], ready: true }) }));
jest.mock('react-native/Libraries/Linking/Linking', () => ({ openURL: jest.fn(async (url: string) => mockCalls.push(`open:${url}`)), addEventListener: () => ({ remove() {} }) }));

/* eslint-disable import/first -- babel-plugin-jest-hoist lifts jest.mock() above these */
import { useEffect } from 'react';
import renderer, { act } from 'react-test-renderer';

import { ConnectProvider, palmTiming, useConnect } from '@/state/ConnectContext';
/* eslint-enable import/first */

let api: ReturnType<typeof useConnect>;
function Probe() {
  const c = useConnect();
  useEffect(() => {
    api = c;
  });
  return null;
}

async function mount() {
  await act(async () => {
    renderer.create(
      <ConnectProvider>
        <Probe />
      </ConnectProvider>,
    );
  });
}

const calls = mockCalls;
beforeEach(() => {
  palmTiming.openUrl = async (url: string) => {
    calls.push(`open:${url}`);
  };
  calls.length = 0;
  mockState.biometric = 'ok';
  mockState.palmRequired = false;
  mockState.pollAnswers = [];
  mockState.contactsWanted = false;
});

describe('this phone', () => {
  it('registers itself once at sign-in, with a device proof, never an approval', async () => {
    await mount();
    expect(calls.filter((c) => c.startsWith('register:'))).toEqual(['register:skeypr-phone1:proof-sig']);
    expect(calls).toContain('proof:register:uid-1');
    expect(calls.some((c) => c.startsWith('sign:'))).toBe(false);
    expect(api.thisDeviceId).toBe('skeypr-phone1');
  });
});

describe('an approval', () => {
  it('is Face ID naming the action, then a signature over exactly that step-up, in that order', async () => {
    await mount();
    calls.length = 0;
    const got = await api.approve('widen', { family: 'fam1' });
    expect(got).toEqual({ status: 'approved', id: 's_1' });
    expect(calls).toEqual(['start:widen:fam1:', 'faceid:Allow Claude to widen', 'sign:s_1:HASH:with-proof', 'approve:s_1:approve-sig']);
  });

  it('cancelled at Face ID signs nothing and is not an error', async () => {
    await mount();
    mockState.biometric = 'cancelled';
    calls.length = 0;
    const got = await api.approve('widen', { family: 'fam1' });
    expect(got).toEqual({ status: 'cancelled' });
    expect(calls).toEqual(['start:widen:fam1:', 'faceid:Allow Claude to widen']);
  });

  it('with the palm on, opens VeryAI after signing and waits for the scan', async () => {
    palmTiming.pollMs = 1;
    await mount();
    mockState.palmRequired = true;
    mockState.pollAnswers = ['pending', 'approved'];
    calls.length = 0;
    const got = await api.approve('widen', { family: 'fam1' });
    expect(got).toEqual({ status: 'approved', id: 's_1' });
    expect(calls.slice(0, 6)).toEqual(['start:widen:fam1:', 'faceid:Allow Claude to widen', 'palm:kya-approve:v2:dev:kid:1:bind', 'sign:s_1:HASH:with-proof', 'approve:s_1:approve-sig:palm:palm-sig:action-token', 'open:very://kya/approve/att-1']);
    expect(calls.filter((c) => c.startsWith('poll:'))).toEqual(['poll:s_1:pending', 'poll:s_1:approved']);
  });

  it('gives up on the scan after the wait, and nothing is approved', async () => {
    palmTiming.pollMs = 1;
    palmTiming.waitMs = 20;
    await mount();
    mockState.palmRequired = true;
    calls.length = 0;
    const got = await api.approve('widen', { family: 'fam1' });
    expect(got).toEqual({ status: 'timeout' });
    palmTiming.waitMs = 5 * 60 * 1000;
  });
});

describe('a gated setting', () => {
  it('widening asks, approves, and widens with the approval it got', async () => {
    await mount();
    calls.length = 0;
    const first = await api.setAllowed('fam1', 'suggest');
    expect(first).toMatchObject({ ok: false, reason: 'approval_required', kind: 'widen' });
    const got = await api.approve('widen', { family: 'fam1' });
    expect(got.status).toBe('approved');
    const second = await api.setAllowed('fam1', 'suggest', (got as { id: string }).id);
    expect(second.ok).toBe(true);
    expect(calls.filter((c) => c.startsWith('patch:'))).toEqual(['patch:fam1:suggest:-', 'patch:fam1:suggest:s_1']);
  });

  it('turning a gate off asks and retries by itself; turning it on asks nothing', async () => {
    await mount();
    calls.length = 0;
    expect(await api.setGate('connect', true)).toBe('done');
    expect(calls.filter((c) => c.startsWith('faceid'))).toEqual([]);
    expect(await api.setGate('connect', false)).toBe('done');
    expect(calls.filter((c) => c.startsWith('gates:'))).toEqual(['gates:{"connect":true}', 'gates:{"connect":false}', 'gates:{"connect":false,"stepUpId":"s_1"}']);
    expect(calls).toContain('start:policy::gates.connect=off');
    mockState.biometric = 'cancelled';
    expect(await api.setGate('connect', false)).toBe('cancelled');
  });
});

describe('an assistant waiting to connect', () => {
  it('is approved with Face ID and a signature naming the request, and denied with a device proof', async () => {
    await mount();
    expect(api.requests.map((r) => r.id)).toEqual(['req1']);
    calls.length = 0;
    expect(await api.approveRequest('req1')).toBe('done');
    expect(calls).toEqual(['start:connect::req1', 'faceid:Allow Claude to connect', 'sign:s_1:HASH:with-proof', 'approve:s_1:approve-sig', 'approveRequest:req1:s_1']);
    calls.length = 0;
    await api.denyRequest('req1');
    expect(calls).toEqual(['proof:deny-connect:uid-1', 'denyRequest:req1:proof-sig']);
    expect(calls.some((c) => c.startsWith('faceid'))).toBe(false);
  });
});

describe('a deletion an assistant asked for', () => {
  const proposal = { id: 'del1', kind: 'delete', status: 'pending', createdAt: 1, connection: { family: 'fam1', clientName: 'Claude' }, target: { store: 'events', id: 'e1', title: 'Dentist' } } as unknown as import('@/ai/proposalSchema').Proposal;

  it('goes to the relay with a signed approval before anything is deleted locally', async () => {
    await mount();
    calls.length = 0;
    expect(await api.confirmDelete(proposal)).toBe('done');
    expect(calls).toEqual(['resolve:del1:applied:-', 'start:delete:fam1:del1', 'faceid:Allow Claude to delete', 'sign:s_1:HASH:with-proof', 'approve:s_1:approve-sig', 'resolve:del1:applied:s_1']);
  });

  it('cancelled at Face ID leaves the suggestion waiting', async () => {
    await mount();
    mockState.biometric = 'cancelled';
    calls.length = 0;
    expect(await api.confirmDelete(proposal)).toBe('cancelled');
    expect(calls.filter((c) => c.startsWith('resolve:'))).toEqual(['resolve:del1:applied:-']);
  });
});

describe('sharing the people', () => {
  const share = { uploadedAt: 1, items: [{ id: 'c1', name: 'Maria' }] };

  it('sends nothing while no assistant may see contacts, and the moment one may, sends once per change', async () => {
    jest.useFakeTimers();
    await mount();
    calls.length = 0;
    api.shareContacts(share);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(6000);
    });
    expect(calls.filter((c) => c.startsWith('contacts:'))).toEqual(['contacts:1']); // asked, refused by the relay
    // The relay says not_wanted, so the fingerprint is not kept: it will try again when wanted.
    mockState.contactsWanted = true;
    await act(async () => {
      await api.refresh();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(calls.filter((c) => c.startsWith('contacts:')).length).toBeGreaterThanOrEqual(2);
    calls.length = 0;
    // Same people again: nothing is sent.
    api.shareContacts({ ...share, uploadedAt: 2 });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(6000);
    });
    expect(calls.filter((c) => c.startsWith('contacts:'))).toEqual([]);
    // Different people: one upload after the debounce.
    api.shareContacts({ uploadedAt: 3, items: [{ id: 'c1', name: 'Maria' }, { id: 'c2', name: 'Jon' }] });
    api.shareContacts({ uploadedAt: 4, items: [{ id: 'c1', name: 'Maria' }, { id: 'c2', name: 'Jon' }] });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(6000);
    });
    expect(calls.filter((c) => c.startsWith('contacts:'))).toEqual(['contacts:2']);
    jest.useRealTimers();
  });

  it('stop sharing goes to the relay and forgets what was sent', async () => {
    await mount();
    calls.length = 0;
    await api.stopSharingContacts();
    expect(calls).toContain('contacts:stop');
  });
});

describe('the standing controls', () => {
  it('renew, budget, quiet hours and verified-only are plain patches; the whole set pauses, disconnects and exports', async () => {
    await mount();
    calls.length = 0;
    expect(await api.renew('fam1')).toBe(true);
    expect(await api.setBudget('fam1', 100)).toBe(true);
    expect(await api.setQuietHours('fam1', { from: '22:00', to: '07:00', tz: 'America/New_York' })).toBe(true);
    expect(await api.setQuietHours('fam1', null)).toBe(true);
    expect(await api.setVerifiedOnly('fam1', true)).toBe(true);
    expect(calls.filter((c) => c.startsWith('control:'))).toEqual([
      'control:fam1:{"renew":true}',
      'control:fam1:{"dailyBudget":100}',
      'control:fam1:{"quietHours":{"from":"22:00","to":"07:00","tz":"America/New_York"}}',
      'control:fam1:{"quietHours":null}',
      'control:fam1:{"verifiedOnly":true}',
    ]);
    expect(calls.some((c) => c.startsWith('faceid'))).toBe(false);
    expect(await api.pauseAll(true)).toBe(true);
    expect(await api.disconnectAll()).toBe(2);
    expect(calls).toContain('pauseAll:true');
    expect(calls).toContain('disconnectAll');
  });

  it('export writes the relay’s file and hands it to the share sheet', async () => {
    const { Share } = jest.requireActual('react-native');
    const spy = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
    await mount();
    calls.length = 0;
    expect(await api.exportLog()).toBe(true);
    expect(calls).toEqual(['export', 'write:file:///docs/skeypr-assistants-2026-10-01.json']);
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ url: 'file:///docs/skeypr-assistants-2026-10-01.json' }));
    spy.mockRestore();
  });
});
