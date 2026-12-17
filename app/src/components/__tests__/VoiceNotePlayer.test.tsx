/**
 * The player that "I can't even listen to it" was missing.
 *
 * What these pin, beyond "it renders": a memo whose file is gone says so rather
 * than offering a button that does nothing, the native player is not allocated
 * until the first press (a journal is a long list), and every press puts the
 * audio session back into playback — recording leaves it in play-and-record,
 * where iOS plays quietly and off the speaker.
 */
const mockPlay = jest.fn();
const mockPause = jest.fn();
const mockSeekTo = jest.fn(async () => undefined);
const mockSetAudioMode = jest.fn(async () => undefined);
const mockExists = jest.fn(async () => true);
let mockStatus = { isLoaded: false, playing: false, currentTime: 0, duration: 0 };
let mockLastSource: unknown = 'never called';
/** Ordered log of play/pause per source, so the one-at-a-time handoff is checkable. */
const mockCalls: string[] = [];

jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('expo-audio', () => ({
  setAudioModeAsync: (...a: unknown[]) => mockSetAudioMode(...(a as [])),
  useAudioPlayer: (source: unknown) => {
    mockLastSource = source;
    const tag = String(source).split('/').pop();
    return {
      play: () => {
        mockCalls.push(`play:${tag}`);
        mockPlay();
      },
      pause: () => {
        mockCalls.push(`pause:${tag}`);
        mockPause();
      },
      seekTo: mockSeekTo,
    };
  },
  useAudioPlayerStatus: () => mockStatus,
}));
jest.mock('@/services/voiceMemos', () => ({
  ...jest.requireActual('@/services/voiceMemos'),
  voiceMemoExists: (...a: unknown[]) => mockExists(...(a as [])),
}));
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///doc/',
  cacheDirectory: 'file:///cache/',
  getInfoAsync: jest.fn(async () => ({ exists: true, size: 1024 })),
  makeDirectoryAsync: jest.fn(async () => undefined),
  copyAsync: jest.fn(async () => undefined),
  deleteAsync: jest.fn(async () => undefined),
  readDirectoryAsync: jest.fn(async () => []),
}));

/* eslint-disable import/first -- babel-plugin-jest-hoist lifts jest.mock() above these */
import { Text } from 'react-native';
import renderer, { act } from 'react-test-renderer';

import { LanguageProvider } from '@/state/LanguageContext';
import { VoiceNotePlayer } from '../VoiceNotePlayer';
import type { VoiceMemo } from '@/services/voiceMemos';

const MEMO: VoiceMemo = { file: 'a.wav', ms: 7_000, bytes: 224_044 };

/**
 * Trees are unmounted between cases. "Which memo is playing" is module state by
 * design — one at a time across the whole app — so a tree left mounted would
 * carry its claim into the next case.
 */
const mounted: renderer.ReactTestRenderer[] = [];

async function mount(memo: VoiceMemo = MEMO) {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(
      <LanguageProvider>
        <VoiceNotePlayer memo={memo} />
      </LanguageProvider>,
    );
  });
  mounted.push(tree);
  return tree;
}

const textOf = (tree: renderer.ReactTestRenderer) =>
  tree.root.findAllByType(Text).map((n) => n.props.children).join(' | ');

/** Every touchable in the tree, found by role rather than by component identity. */
const touchables = (tree: renderer.ReactTestRenderer) =>
  tree.root.findAll(
    (n) =>
      typeof n.props?.onPress === 'function' &&
      !!n.props?.accessibilityRole &&
      // One per control: the app's Pressable (components/ui/Press) wraps React
      // Native's, so the same props sit on each layer. Keep the outermost.
      !(typeof n.parent?.props?.onPress === 'function' && n.parent.props.accessibilityRole === n.props.accessibilityRole),
  );

/** The play/pause control: the touchable with a button role. */
const playButton = (tree: renderer.ReactTestRenderer) =>
  touchables(tree).find((n) => n.props.accessibilityRole === 'button')!;

beforeEach(() => {
  jest.clearAllMocks();
  mockStatus = { isLoaded: false, playing: false, currentTime: 0, duration: 0 };
  mockLastSource = 'never called';
  mockCalls.length = 0;
  mockExists.mockImplementation(async () => true);
});

afterEach(async () => {
  await act(async () => {
    for (const tree of mounted.splice(0)) tree.unmount();
  });
});

describe('a memo whose file is gone', () => {
  it('says so instead of offering a dead play button', async () => {
    mockExists.mockImplementation(async () => false);
    const tree = await mount();

    expect(textOf(tree)).toContain('no longer on this device');
    expect(touchables(tree)).toHaveLength(0);
  });
});

describe('a memo that is still here', () => {
  it('shows its stored length before the file has loaded', async () => {
    const tree = await mount();
    expect(textOf(tree)).toContain('0:07');
  });

  it('does not allocate a player until the first press', async () => {
    await mount();
    expect(mockLastSource).toBeNull();
  });

  it('arms the player and puts the session back in playback on press', async () => {
    const tree = await mount();

    await act(async () => {
      playButton(tree).props.onPress();
    });

    expect(mockSetAudioMode).toHaveBeenCalledWith({ allowsRecording: false, playsInSilentMode: true });
    expect(mockLastSource).toBe('file:///doc/voice-memos/a.wav');
  });

  it('starts playing once the file reports loaded', async () => {
    const tree = await mount();
    await act(async () => {
      playButton(tree).props.onPress();
    });
    expect(mockPlay).not.toHaveBeenCalled(); // still loading

    mockStatus = { isLoaded: true, playing: false, currentTime: 0, duration: 7 };
    await act(async () => {
      tree.update(
        <LanguageProvider>
          <VoiceNotePlayer memo={MEMO} />
        </LanguageProvider>,
      );
    });

    expect(mockPlay).toHaveBeenCalledTimes(1);
  });

  it('pauses when pressed while playing', async () => {
    mockStatus = { isLoaded: true, playing: false, currentTime: 0, duration: 7 };
    const tree = await mount();
    await act(async () => {
      playButton(tree).props.onPress();
    });

    mockStatus = { isLoaded: true, playing: true, currentTime: 2, duration: 7 };
    await act(async () => {
      tree.update(
        <LanguageProvider>
          <VoiceNotePlayer memo={MEMO} />
        </LanguageProvider>,
      );
    });
    await act(async () => {
      playButton(tree).props.onPress();
    });

    expect(mockPause).toHaveBeenCalled();
  });

  it('replays from the start rather than doing nothing at the end', async () => {
    const tree = await mount();
    await act(async () => {
      playButton(tree).props.onPress();
    });

    mockStatus = { isLoaded: true, playing: false, currentTime: 7, duration: 7 };
    await act(async () => {
      tree.update(
        <LanguageProvider>
          <VoiceNotePlayer memo={MEMO} />
        </LanguageProvider>,
      );
    });
    mockPlay.mockClear();
    await act(async () => {
      playButton(tree).props.onPress();
    });

    expect(mockSeekTo).toHaveBeenCalledWith(0);
    expect(mockPlay).toHaveBeenCalled();
  });
});

describe('only one memo plays at a time', () => {
  const A: VoiceMemo = { file: 'a.wav', ms: 5_000 };
  const B: VoiceMemo = { file: 'b.wav', ms: 5_000 };

  async function mountPair() {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(
        <LanguageProvider>
          <VoiceNotePlayer memo={A} />
          <VoiceNotePlayer memo={B} />
        </LanguageProvider>,
      );
    });
    mounted.push(tree);
    return tree;
  }

  it('pauses the running memo before starting another', async () => {
    mockStatus = { isLoaded: true, playing: false, currentTime: 0, duration: 5 };
    const tree = await mountPair();
    const [first, second] = touchables(tree).filter((n) => n.props.accessibilityRole === 'button');

    await act(async () => {
      first.props.onPress();
    });
    await act(async () => {
      second.props.onPress();
    });

    expect(mockCalls).toEqual(['play:a.wav', 'pause:a.wav', 'play:b.wav']);
  });
});

describe('the scrub bar is operable without sight', () => {
  it('seeks forward and back on VoiceOver increment/decrement', async () => {
    mockStatus = { isLoaded: true, playing: false, currentTime: 3, duration: 10 };
    const tree = await mount();
    await act(async () => {
      playButton(tree).props.onPress();
    });

    const bar = touchables(tree).find((n) => n.props.accessibilityRole === 'adjustable')!;
    // A role that announces itself as adjustable and then does nothing is the
    // same dead end as a play button with no audio behind it.
    expect(bar.props.accessibilityActions).toEqual([{ name: 'increment' }, { name: 'decrement' }]);

    await act(async () => {
      bar.props.onAccessibilityAction({ nativeEvent: { actionName: 'increment' } });
    });
    expect(mockSeekTo).toHaveBeenLastCalledWith(8);

    await act(async () => {
      bar.props.onAccessibilityAction({ nativeEvent: { actionName: 'decrement' } });
    });
    expect(mockSeekTo).toHaveBeenLastCalledWith(0);
  });
});
