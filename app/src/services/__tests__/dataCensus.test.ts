import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  appStorageKeys,
  censusPasses,
  diffCensus,
  dumpAllStores,
  takeCensus,
} from '@/services/dataCensus';
import { __resetPersistentStore } from '@/services/persistentStore';

jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { version: '1.0.0' } } }));

const LISTS = [{ id: 'l1', name: 'Leads', createdAt: '2026-01-01T00:00:00.000Z' }];
const CONTACTS = [
  {
    id: 'c1',
    listId: 'l1',
    name: 'Ada',
    phones: ['555'],
    emails: [],
    tags: [],
    custom: { Source: 'csv' },
    touches: [{ id: 't1', kind: 'call', outcome: 'reached', at: '2026-01-02T00:00:00.000Z' }],
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'c2',
    listId: 'l1',
    name: 'Grace',
    phones: [],
    emails: ['g@x.com'],
    tags: [],
    custom: {},
    touches: [],
    nextFollowUpAt: '2026-02-01T00:00:00.000Z',
    followUpReminderId: 'r1',
    createdAt: '2026-01-01T00:00:00.000Z',
  },
];

async function seed(contacts: unknown = CONTACTS, reminders: unknown = [{ id: 'r1' }]) {
  await AsyncStorage.setItem('skeypr_outreach_lists', JSON.stringify(LISTS));
  await AsyncStorage.setItem('skeypr_outreach_contacts', JSON.stringify(contacts));
  await AsyncStorage.setItem('skeypr_reminders', JSON.stringify(reminders));
}

beforeEach(async () => {
  await AsyncStorage.clear();
  __resetPersistentStore();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('takeCensus', () => {
  it('counts the CRM', async () => {
    await seed();
    const c = await takeCensus();
    expect(c.counts['outreach.lists']).toBe(1);
    expect(c.counts['outreach.contacts']).toBe(2);
    expect(c.counts['outreach.touches']).toBe(1);
    expect(c.counts['outreach.followUps']).toBe(1);
    expect(c.counts['outreach.touch.reached']).toBe(1);
    expect(c.counts['outreach.list.l1']).toBe(2);
  });

  it('passes integrity on healthy data', async () => {
    await seed();
    const c = await takeCensus();
    expect(c.integrity.every((i) => i.ok)).toBe(true);
  });

  it('flags a contact orphaned from its list', async () => {
    await seed([{ ...CONTACTS[0], listId: 'gone' }]);
    const c = await takeCensus();
    expect(c.integrity.find((i) => i.label.includes('real list'))?.ok).toBe(false);
  });

  it('flags a follow-up whose reminder no longer exists', async () => {
    await seed(CONTACTS, []);
    const c = await takeCensus();
    expect(c.integrity.find((i) => i.label.includes('followUpReminderId'))?.ok).toBe(false);
  });

  it('flags dropped custom CSV columns even though the contact count is unchanged', async () => {
    const stripped = CONTACTS.map(({ custom, ...rest }) => rest);
    await seed(stripped);
    const c = await takeCensus();
    expect(c.counts['outreach.contacts']).toBe(2);
    expect(c.integrity.find((i) => i.label.includes('custom CSV'))?.ok).toBe(false);
  });

  it('survives a corrupt blob instead of throwing', async () => {
    await AsyncStorage.setItem('skeypr_outreach_contacts', 'not json');
    const c = await takeCensus();
    expect(c.counts['outreach.contacts']).toBe(0);
  });

  it('never includes Vault keys', async () => {
    await AsyncStorage.setItem('skeypr_vault_secret', 'nope');
    await expect(appStorageKeys()).resolves.not.toContain('skeypr_vault_secret');
    expect(Object.keys(await dumpAllStores())).not.toContain('skeypr_vault_secret');
  });

  it('dumps raw bytes for restore', async () => {
    await seed();
    const dump = await dumpAllStores();
    expect(JSON.parse(dump.skeypr_outreach_contacts as string)).toHaveLength(2);
  });
});

describe('diffCensus / censusPasses', () => {
  it('blocks the ship when contacts are lost', async () => {
    await seed();
    const before = await takeCensus();
    await seed([CONTACTS[0]]);
    const after = await takeCensus();

    const loss = diffCensus(before, after).find((d) => d.label === 'outreach.contacts');
    expect(loss).toMatchObject({ before: 2, after: 1, delta: -1 });
    expect(censusPasses(before, after)).toBe(false);
  });

  it('passes when data only grows', async () => {
    await seed([CONTACTS[0]]);
    const before = await takeCensus();
    await seed();
    const after = await takeCensus();
    expect(censusPasses(before, after)).toBe(true);
  });

  it('blocks the ship on an integrity failure even with no count change', async () => {
    await seed();
    const before = await takeCensus();
    await seed(CONTACTS.map(({ custom, ...rest }) => rest));
    const after = await takeCensus();
    expect(diffCensus(before, after).some((d) => d.label === 'outreach.contacts')).toBe(false);
    expect(censusPasses(before, after)).toBe(false);
  });
});
