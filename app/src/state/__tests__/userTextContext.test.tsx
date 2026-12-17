import AsyncStorage from '@react-native-async-storage/async-storage';
import { Text } from 'react-native';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';

import { translateTexts } from '@/services/userText';

import { UserString, UserTextProvider, useUserText } from '../UserTextContext';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('@/services/userText', () => ({
  ...jest.requireActual('@/services/userText'),
  translateTexts: jest.fn(),
}));

const mockLang = { locale: 'pt', picked: true };
jest.mock('@/state/LanguageContext', () => ({ useLanguage: () => mockLang }));
const mockAuth = { status: 'signedIn', user: { uid: 'u' }, getIdToken: async () => 'tok' };
jest.mock('@/state/AuthContext', () => ({ useAuth: () => ({ ...mockAuth }) }));

const translate = translateTexts as jest.Mock;

function Label({ text }: { text: string }) {
  const { tx } = useUserText();
  return <Text testID={`l-${text}`}>{tx(text)}</Text>;
}

const tree = (labels: string[]) => (
  <UserTextProvider>
    {labels.map((l) => (
      <Label key={l} text={l} />
    ))}
  </UserTextProvider>
);

function render(ui: React.ReactElement) {
  let view!: ReactTestRenderer;
  act(() => {
    view = renderer.create(ui);
  });
  return {
    rerender: (next: React.ReactElement) => act(() => view.update(next)),
    label: (text: string) => view.root.findAll((n) => n.props.testID === `l-${text}`)[0]!.props.children as string,
    json: () => JSON.stringify(view.toJSON()),
  };
}

/** Run the load, the queue delay and whatever follows. */
async function settle(ms = 500) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(async () => {
  jest.useFakeTimers();
  translate.mockReset();
  translate.mockImplementation(async (texts: string[], locale: string) => Object.fromEntries(texts.map((t) => [t, `${t} (${locale})`])));
  await AsyncStorage.clear();
  mockLang.locale = 'pt';
  mockLang.picked = true;
});
afterEach(() => {
  jest.useRealTimers();
});

describe('UserTextProvider', () => {
  it('a title of __proto__ renders as typed instead of crashing', async () => {
    translate.mockImplementation(async () => ({}));
    const view = render(
      <UserTextProvider>
        <Text testID="a">
          <UserString text="__proto__" />
        </Text>
        <Label text="constructor" />
        <Label text="toString" />
      </UserTextProvider>,
    );
    await settle();
    expect(view.json()).toContain('__proto__');
    expect(view.label('constructor')).toBe('constructor');
    expect(view.label('toString')).toBe('toString');
  });

  it('what is already cached is not sent again', async () => {
    await AsyncStorage.setItem('skeypr_usertext_pt', JSON.stringify({ Gym: 'Academia' }));
    const view = render(tree(['Gym']));
    await settle();
    expect(translate).not.toHaveBeenCalled();
    expect(view.label('Gym')).toBe('Academia');
  });

  it('only what is missing goes out', async () => {
    await AsyncStorage.setItem('skeypr_usertext_pt', JSON.stringify({ Gym: 'Academia' }));
    render(tree(['Gym', 'Dentist']));
    await settle();
    expect(translate).toHaveBeenCalledTimes(1);
    expect(translate.mock.calls[0]![0]).toEqual(['Dentist']);
  });

  it('picking English sends nothing', async () => {
    mockLang.locale = 'en';
    const view = render(tree(['Gym']));
    await settle();
    expect(translate).not.toHaveBeenCalled();
    expect(view.label('Gym')).toBe('Gym');
  });

  it('auth settling does not wipe and resend', async () => {
    const view = render(tree(['Gym']));
    await settle();
    expect(translate).toHaveBeenCalledTimes(1);
    mockAuth.user = { uid: 'u2' };
    view.rerender(tree(['Gym']));
    await settle();
    expect(translate).toHaveBeenCalledTimes(1);
    expect(view.label('Gym')).toBe('Gym (pt)');
  });

  it('switching language mid flush keeps each language in its own cache', async () => {
    await AsyncStorage.setItem('skeypr_usertext_es', JSON.stringify({ Gym: 'Gimnasio' }));
    let release: (v: Record<string, string>) => void = () => {};
    translate.mockImplementationOnce(() => new Promise((r) => (release = r)));
    const view = render(tree(['Gym', 'Dentist visit']));
    await settle();
    expect(translate.mock.calls[0]![1]).toBe('pt');

    mockLang.locale = 'es';
    view.rerender(tree(['Gym', 'Dentist visit']));
    await settle();
    await act(async () => {
      release({ Gym: 'Academia', 'Dentist visit': 'Consulta (pt)' });
    });
    await settle();

    expect(JSON.parse((await AsyncStorage.getItem('skeypr_usertext_pt')) ?? 'null')).toBeNull();
    expect(view.label('Gym')).toBe('Gimnasio');
    expect(view.label('Dentist visit')).toBe('Dentist visit (es)');
    const es = JSON.parse((await AsyncStorage.getItem('skeypr_usertext_es')) ?? '{}');
    expect(es).toEqual({ Gym: 'Gimnasio', 'Dentist visit': 'Dentist visit (es)' });
    expect(translate.mock.calls.at(-1)![1]).toBe('es');
  });

  it('paces batches: one now, the next after the gap', async () => {
    const labels = Array.from({ length: 90 }, (_, i) => `Label ${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}`);
    render(tree(labels));
    await settle();
    expect(translate).toHaveBeenCalledTimes(1);
    await settle(15_000);
    expect(translate).toHaveBeenCalledTimes(2);
    await settle(15_000);
    expect(translate).toHaveBeenCalledTimes(3);
  });

  it('a refused flush stops and stays as typed', async () => {
    translate.mockRejectedValue(new Error('no consent'));
    const view = render(tree(['Gym']));
    await settle();
    await settle(30_000);
    expect(translate).toHaveBeenCalledTimes(1);
    expect(view.label('Gym')).toBe('Gym');
  });
});
