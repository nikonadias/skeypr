/**
 * Consent for third party AI (App Store 5.1.2(i)). Signing in writes nothing;
 * a person who has not said yes gets one question naming Anthropic and Google,
 * and only that answer writes.
 */
import { Text, TextInput } from 'react-native';

const mockBack = jest.fn();
const mockConsent = { skeyprCloud: false, thirdPartyModels: false };
const mockSetConsent = jest.fn(async () => undefined);
const mockAuthApi = {
  status: 'signedOut',
  signInWithApple: jest.fn(),
  signInWithGoogle: jest.fn(),
  signInWithEmail: jest.fn(async () => undefined),
  createAccount: jest.fn(),
  resetPassword: jest.fn(),
};

jest.mock('expo-router', () => ({ useRouter: () => ({ back: mockBack }), Stack: { Screen: () => null } }));
jest.mock('expo-apple-authentication', () => ({ isAvailableAsync: async () => false }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: { children: unknown }) => children }));
jest.mock('@/services/googleSignIn', () => ({ googleAvailable: false }));
jest.mock('@/lib/authErrors', () => ({ authErrorKey: () => 'x' }));
jest.mock('@/ai/privacy', () => ({
  getConsent: async () => mockConsent,
  setConsent: (...a: unknown[]) => (mockSetConsent as (...x: unknown[]) => Promise<void>)(...a),
}));
jest.mock('@/state/AuthContext', () => ({ AuthError: class extends Error {}, useAuth: () => mockAuthApi }));
jest.mock('@/state/LanguageContext', () => ({ useLanguage: () => ({ t: (k: string) => k }) }));
jest.mock('@/components/ui/SheetHeader', () => ({ SheetHeader: () => null }));
jest.mock('@/components/ui/Buttons', () => {
  const { Pressable: P, Text: T } = jest.requireActual('react-native');
  const { createElement } = jest.requireActual('react');
  return {
    PrimaryButton: ({ label, onPress }: { label: string; onPress: () => void }) =>
      createElement(P, { onPress, testID: label }, createElement(T, null, label)),
  };
});

/* eslint-disable import/first */
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';

import SignInScreen from '@/app/sign-in';
import { translate } from '@/lib/translations';
/* eslint-enable import/first */

async function signedIn() {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(<SignInScreen />);
  });
  const inputs = tree.root.findAllByType(TextInput);
  await act(async () => {
    inputs[0]!.props.onChangeText('ana@example.com');
    inputs[1]!.props.onChangeText('password1');
  });
  const submit = tree.root.findAll((n) => n.props.testID === 'account.signIn')[0]!;
  await act(async () => {
    await submit.props.onPress();
  });
  return tree;
}

const texts = (tree: ReactTestRenderer) => tree.root.findAllByType(Text).map((n) => n.props.children);

beforeEach(() => {
  mockBack.mockClear();
  mockSetConsent.mockClear();
  mockConsent.skeyprCloud = false;
  mockConsent.thirdPartyModels = false;
});

describe('sign in and consent', () => {
  it('signing in writes no consent and asks the question', async () => {
    const tree = await signedIn();
    expect(mockSetConsent).not.toHaveBeenCalled();
    expect(mockBack).not.toHaveBeenCalled();
    expect(texts(tree)).toEqual(expect.arrayContaining(['consent.title', 'consent.body']));
  });

  it('yes turns both on, and only then', async () => {
    const tree = await signedIn();
    await act(async () => {
      await tree.root.findAll((n) => n.props.testID === 'consent.yes')[0]!.props.onPress();
    });
    expect(mockSetConsent).toHaveBeenCalledWith({ skeyprCloud: true, thirdPartyModels: true });
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('no keeps both off', async () => {
    const tree = await signedIn();
    const no = tree.root.findAll((n) => n.props.testID === 'consent-no').find((n) => typeof n.props.onPress === 'function')!;
    await act(async () => {
      await no.props.onPress();
    });
    expect(mockSetConsent).toHaveBeenCalledWith({ skeyprCloud: false, thirdPartyModels: false });
  });

  it('an earlier yes is kept and not asked again', async () => {
    mockConsent.skeyprCloud = true;
    mockConsent.thirdPartyModels = true;
    await signedIn();
    expect(mockSetConsent).not.toHaveBeenCalled();
    expect(mockBack).toHaveBeenCalledTimes(1);
  });
});

describe('the words', () => {
  it('name both providers in both built in languages', () => {
    for (const lang of ['en', 'es'] as const) {
      expect(translate(lang, 'consent.body')).toContain('Anthropic');
      expect(translate(lang, 'consent.body')).toContain('Google');
    }
  });
});
