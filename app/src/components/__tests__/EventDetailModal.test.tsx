import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { Linking, Text } from 'react-native';

import EventDetailModal from '@/components/EventDetailModal';
import type { CalendarEvent } from '@/lib/types';
import type { TransKey } from '@/lib/translations';

/**
 * The detail sheet for a pasted invite: the address and link as rows to tap,
 * the agenda times, and the whole invite folded under "Full details".
 */
const mockUpdateEvent = jest.fn();

jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('@/state/CalendarContext', () => ({
  useCalendar: () => ({ deleteEvent: jest.fn(), updateEvent: mockUpdateEvent }),
}));
// Signed out: the sheet must work on the rules read alone, with no network.
jest.mock('@/state/AuthContext', () => ({ useAuth: () => ({ getIdToken: async () => null }) }));
jest.mock('@/state/LanguageContext', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
  const { translate } = require('@/lib/translations') as typeof import('@/lib/translations');
  return { useLanguage: () => ({ t: (k: TransKey) => translate('en', k) }) };
});
jest.mock('@/state/UserTextContext', () => ({ UserString: ({ text }: { text: string }) => text }));

const INVITE = `Builder Miami: AI Night
https://lu.ma/builder-miami

Location
The LAB Miami
400 NW 26th St
Miami, FL 33127

Join founders and builders for an evening of demos, conversation and community. Builder Miami brings together the people shipping the next wave of AI products in South Florida.

Agenda
6:00 PM Doors open and networking
7:00 PM Lightning demos

Hosted by
Ana Rivera, Founder at Builder Miami`;

const event = (description: string): CalendarEvent => ({
  id: 'e1',
  title: 'Builder Miami',
  description,
  date: '2026-12-18',
  startTime: 18,
  duration: 3,
  color: '#6FB7FF',
  source: 'import',
});

const texts = (tree: ReactTestRenderer) =>
  tree.root.findAllByType(Text).map((n) => [n.props.children].flat().join(''));

async function render(e: CalendarEvent) {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(<EventDetailModal event={e} visible onClose={jest.fn()} />);
  });
  return tree;
}

beforeEach(() => mockUpdateEvent.mockClear());

it('shows the address, link and agenda, with the invite folded away', async () => {
  const tree = await render(event(INVITE));
  const shown = texts(tree);
  expect(shown).toEqual(expect.arrayContaining(['Address', '400 NW 26th St, Miami, FL 33127', 'Link', 'lu.ma/builder-miami', '6:00 PM', 'Lightning demos', 'Full details']));
  // Collapsed: neither the blurb nor the hosts are on the sheet.
  expect(shown.join('\n')).not.toMatch(/evening of demos|Ana Rivera/);
  // The read was saved on the event, so the next open does not parse again.
  expect(mockUpdateEvent).toHaveBeenCalledWith('e1', { actionable: expect.objectContaining({ address: '400 NW 26th St, Miami, FL 33127' }) });
});

it('opens the address in Apple Maps and the link in the browser', async () => {
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  const tree = await render(event(INVITE));
  const tap = (hint: string) => {
    tree.root.findAll((n) => typeof n.props.onPress === 'function' && String(n.props.accessibilityLabel).startsWith(hint))[0].props.onPress();
  };
  act(() => tap('Open in Maps'));
  act(() => tap('Open link'));
  expect(open).toHaveBeenCalledWith('https://maps.apple.com/?q=400%20NW%2026th%20St%2C%20Miami%2C%20FL%2033127');
  expect(open).toHaveBeenCalledWith('https://lu.ma/builder-miami');
});

it('expands Full details to the original text, unchanged', async () => {
  const tree = await render(event(INVITE));
  const toggle = tree.root.findAll((n) => n.props.accessibilityState?.expanded === false && typeof n.props.onPress === 'function')[0];
  act(() => {
    toggle.props.onPress();
  });
  expect(texts(tree)).toContain(INVITE);
});

it('shows a short plain note as it always has', async () => {
  const tree = await render(event('Bring the charger'));
  const shown = texts(tree);
  expect(shown).toContain('Bring the charger');
  expect(shown).not.toContain('Full details');
  expect(mockUpdateEvent).not.toHaveBeenCalled();
});
