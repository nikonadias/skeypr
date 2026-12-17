/**
 * RED TEAM: model I/O + gates.
 * Targets: src/ai/llm.ts normalizeForGemma, src/ai/cloud.ts pure parts,
 * src/ai/privacy.ts redaction, src/ai/modelManager.ts logic paths.
 *
 * FAILING tests in this file are the point — each documents a real defect.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  base64Bytes,
  cloudChat,
  type CloudConfig,
} from '../ai/cloud';
import { normalizeForGemma, type ChatMessage } from '../ai/llm';
import { scrubForCloud, setRedactionNames, setConsent } from '../ai/privacy';

jest.mock('@react-native-async-storage/async-storage', () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    __store: store,
    getItemAsync: jest.fn(async (k: string) => store.get(k) ?? null),
    setItemAsync: jest.fn(async (k: string, v: string) => {
      store.set(k, v);
    }),
    deleteItemAsync: jest.fn(async (k: string) => {
      store.delete(k);
    }),
  };
});

// In-memory expo-file-system/legacy mock with knobs for hostile behavior.
type FileInfo = { exists: boolean; size?: number };
const mockFs = {
  files: new Map<string, FileInfo>(),
  markerWriteThrows: false,
  getInfoThrowsFor: null as string | null,
  deleteLog: [] as string[],
  eventLog: [] as string[],
  // controls for the pending download
  pendingResolvers: [] as ((v: { uri: string } | null) => void)[],
  downloadResultSize: 0,
  reset() {
    this.files.clear();
    this.markerWriteThrows = false;
    this.getInfoThrowsFor = null;
    this.deleteLog = [];
    this.eventLog = [];
    this.pendingResolvers = [];
    this.downloadResultSize = 0;
  },
};

jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///docs/',
  cacheDirectory: 'file:///cache/',
  getInfoAsync: jest.fn(async (path: string) => {
    if (mockFs.getInfoThrowsFor && path.includes(mockFs.getInfoThrowsFor)) throw new Error('EIO getInfo');
    return mockFs.files.get(path) ?? { exists: false };
  }),
  makeDirectoryAsync: jest.fn(async (path: string) => {
    mockFs.files.set(path, { exists: true });
  }),
  deleteAsync: jest.fn(async (path: string) => {
    mockFs.deleteLog.push(path);
    mockFs.eventLog.push(`delete:${path}`);
    mockFs.files.delete(path);
  }),
  writeAsStringAsync: jest.fn(async (path: string) => {
    if (mockFs.markerWriteThrows) throw new Error('ENOSPC marker write failed');
    mockFs.files.set(path, { exists: true, size: 1 });
  }),
  createDownloadResumable: jest.fn((_url: string, dest: string) => ({
    downloadAsync: jest.fn(
      () =>
        new Promise<{ uri: string } | null>((resolve) => {
          mockFs.eventLog.push(`downloadStart:${dest}`);
          mockFs.pendingResolvers.push((v) => {
            if (v) mockFs.files.set(dest, { exists: true, size: mockFs.downloadResultSize });
            mockFs.eventLog.push(`downloadEnd:${dest}`);
            resolve(v);
          });
        }),
    ),
    pauseAsync: jest.fn(async () => undefined),
  })),
}));

// keep llama.rn native module out of the test env for privacy.ts's chat import
jest.mock('llama.rn', () => ({ initLlama: jest.fn() }), { virtual: true });

// modelManager is imported AFTER the fs mock is registered
// eslint-disable-next-line @typescript-eslint/no-require-imports
const modelManager = require('../ai/modelManager') as typeof import('../ai/modelManager');

const secureStore = jest.requireMock('expo-secure-store') as { __store: Map<string, string> };
const fetchMock = jest.fn();

beforeEach(async () => {
  await AsyncStorage.clear();
  secureStore.__store.clear();
  mockFs.reset();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({
    ok: true,
    json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }),
  });
  (globalThis as { fetch: unknown }).fetch = fetchMock;
  setRedactionNames([]);
});

// ── normalizeForGemma ────────────────────────────────────────────────────────

describe('normalizeForGemma under hostile role sequences', () => {
  const roles = (out: ChatMessage[]) => out.map((m) => m.role);

  it('empty array yields a single non-empty user turn', () => {
    const out = normalizeForGemma([]);
    expect(roles(out)).toEqual(['user']);
    expect(out[0].content.length).toBeGreaterThan(0);
  });

  it('all-system (including whitespace-only) collapses into one user turn', () => {
    const out = normalizeForGemma([
      { role: 'system', content: '  ' },
      { role: 'system', content: 'A' },
      { role: 'system', content: '' },
      { role: 'system', content: 'B' },
    ]);
    expect(roles(out)).toEqual(['user']);
    expect(out[0].content).toBe('A\n\nB');
  });

  it('assistant-only history gets a synthetic leading user turn', () => {
    const out = normalizeForGemma([
      { role: 'assistant', content: 'a1' },
      { role: 'assistant', content: 'a2' },
    ]);
    expect(roles(out)).toEqual(['user', 'assistant']);
    expect(out[1].content).toBe('a1\n\na2');
  });

  it('alternation invariant holds for a hostile 12-turn sequence with empty contents', () => {
    const msgs: ChatMessage[] = [
      { role: 'assistant', content: '' },
      { role: 'user', content: '' },
      { role: 'user', content: 'x' },
      { role: 'system', content: 'late system' },
      { role: 'assistant', content: '' },
      { role: 'assistant', content: '' },
      { role: 'user', content: '‮evil‬' },
      { role: 'system', content: '' },
      { role: 'assistant', content: 'a' },
      { role: 'user', content: 'z'.repeat(100_000) },
      { role: 'user', content: '' },
      { role: 'assistant', content: 'end' },
    ];
    const out = normalizeForGemma(msgs);
    expect(out[0].role).toBe('user');
    for (let i = 1; i < out.length; i++) expect(out[i].role).not.toBe(out[i - 1].role);
  });

  it('does not mutate the caller-owned message objects', () => {
    const first = { role: 'user' as const, content: 'a' };
    const second = { role: 'user' as const, content: 'b' };
    normalizeForGemma([first, second]);
    expect(first.content).toBe('a');
    expect(second.content).toBe('b');
  });

  // FINDING: persisted chat histories can contain null/undefined content (schema
  // drift, interrupted writes). normalizeForGemma crashes on m.content.trim().
  it('survives persisted-data shape: system message with undefined content', () => {
    const hostile = [
      { role: 'system', content: undefined },
      { role: 'user', content: 'hi' },
    ] as unknown as ChatMessage[];
    expect(() => normalizeForGemma(hostile)).not.toThrow();
  });
});

// ── privacy.ts redaction ─────────────────────────────────────────────────────

describe('redaction (scrubForCloud) against hostile names', () => {
  it('control: an ordinary ASCII name is redacted', () => {
    setRedactionNames(['Marisol']);
    expect(scrubForCloud('call Marisol today')).toBe('call [name] today');
  });

  it('regex-metachar name fully inside word boundaries is redacted (escapeRe works)', () => {
    setRedactionNames(['Ann-Marie']);
    expect(scrubForCloud('met Ann-Marie at 3')).toContain('[name]');
  });

  it('empty and whitespace-only names neither crash nor redact everything', () => {
    setRedactionNames(['', '   ', 'a']);
    expect(scrubForCloud('hello world')).toBe('hello world');
  });

  // FINDING: \b fails when the name starts/ends with a non-word char, so the
  // name sails through the "hard backstop" unredacted.
  it('name starting with a non-word char ("$am") is redacted', () => {
    setRedactionNames(['$am']);
    expect(scrubForCloud('paid $am back')).not.toContain('$am');
  });

  // FINDING: CJK (and any non-ASCII-word-char) names are never redacted because
  // \b never matches between two non-word chars.
  it('CJK name is redacted', () => {
    setRedactionNames(['李明']);
    expect(scrubForCloud('晚饭和李明一起')).not.toContain('李明');
  });

  // FINDING: same \b failure for names with trailing punctuation.
  it('name ending in a period ("J.R.") is redacted', () => {
    setRedactionNames(['J.R.']);
    expect(scrubForCloud('ask J.R. about the deal')).not.toContain('J.R.');
  });

  it('structured PII patterns survive 100k-char hostile padding', () => {
    const pad = '​'.repeat(1000) + 'x'.repeat(100_000);
    const out = scrubForCloud(`${pad} mail me at a@b.co ${pad}`);
    expect(out).not.toContain('a@b.co');
    expect(out).toContain('[email]');
  });
});

// ── cloud.ts pure parts ──────────────────────────────────────────────────────

describe('cloud.ts pure helpers', () => {
  it('base64Bytes never returns a negative size (malformed base64: "==", "=")', () => {
    expect(base64Bytes('')).toBe(0);
    expect(base64Bytes('==')).toBeGreaterThanOrEqual(0); // FINDING: returns -1
    expect(base64Bytes('=')).toBeGreaterThanOrEqual(0);
  });

  it('base64Bytes is right for normal padded input', () => {
    expect(base64Bytes(Buffer.from('hi').toString('base64'))).toBe(2);
    expect(base64Bytes(Buffer.from('hey').toString('base64'))).toBe(3);
  });

  it('scrubSecret-equivalent path: regex-special API key never leaks through a network error', async () => {
    await setConsent({ thirdPartyModels: true });
    const evilKey = 'sk-.*+?^${}()|[]\\weird';
    fetchMock.mockRejectedValue(new Error(`ECONNRESET while sending ${evilKey} to host`));
    const cfg: CloudConfig = { provider: 'gemini', model: 'gemini-2.5-flash', apiKey: evilKey };
    const err = await cloudChat([{ role: 'user', content: 'x' }], cfg).catch((e) => e);
    expect(String(err.message)).not.toContain(evilKey);
    expect(String(err.message)).toContain('[redacted]');
  });

  it('classifyHttpError path: 400 mentioning the api key maps to CloudAuthError without the key', async () => {
    await setConsent({ thirdPartyModels: true });
    const key = 'AIzaSyHOSTILE([{';
    fetchMock.mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => `API key not valid: ${key}. Please pass a valid API key.`,
      json: async () => ({}),
    });
    const cfg: CloudConfig = { provider: 'gemini', model: 'gemini-2.5-pro', apiKey: key };
    const err = await cloudChat([{ role: 'user', content: 'x' }], cfg).catch((e) => e);
    expect(err.name).toBe('CloudAuthError');
    expect(String(err.message)).not.toContain(key);
  });

  // FINDING: toGeminiContents keeps only the FIRST system message; any further
  // system message is silently dropped from the outbound request.
  it('a second system message is not silently dropped from the Gemini request', async () => {
    await setConsent({ thirdPartyModels: true });
    const cfg: CloudConfig = { provider: 'gemini', model: 'gemini-2.5-pro', apiKey: 'k123' };
    await cloudChat(
      [
        { role: 'system', content: 'FIRST_SYS_RULES' },
        { role: 'system', content: 'SECOND_SYS_RULES' },
        { role: 'user', content: 'hello' },
      ],
      cfg,
    );
    const body = String(fetchMock.mock.calls[0][1].body);
    expect(body).toContain('FIRST_SYS_RULES');
    expect(body).toContain('SECOND_SYS_RULES');
  });
});

// ── modelManager.ts ──────────────────────────────────────────────────────────

const MODEL_PATH = 'file:///docs/models/gemma-3-1b-it-q4.gguf';

describe('modelManager hostile filesystem', () => {
  it('getInfoAsync throwing reads as not-downloaded (fail closed), no throw', async () => {
    mockFs.getInfoThrowsFor = 'gemma';
    await expect(modelManager.isModelDownloaded()).resolves.toBe(false);
  });

  it('pre-marker model with size undefined reads as not-downloaded (conservative)', async () => {
    mockFs.files.set(MODEL_PATH, { exists: true, size: undefined });
    await expect(modelManager.isModelDownloaded()).resolves.toBe(false);
  });

  it('pre-marker model over the size floor is grandfathered even if the marker write fails', async () => {
    mockFs.files.set(MODEL_PATH, { exists: true, size: 700_000_000 });
    mockFs.markerWriteThrows = true;
    await expect(modelManager.isModelDownloaded()).resolves.toBe(true);
    // and again — still true, still no crash
    await expect(modelManager.isModelDownloaded()).resolves.toBe(true);
  });

  // FINDING: downloadModel() resolves "success" while isModelDownloaded() stays
  // false forever when the marker write fails and the file is under the 600MB
  // grandfather floor (custom smaller model URL / no content-length). loadModel()
  // then throws "Model not downloaded" right after a successful download.
  it('a resolved downloadModel implies isModelDownloaded, even when the marker write fails', async () => {
    mockFs.markerWriteThrows = true;
    mockFs.downloadResultSize = 500_000_000; // a real, complete (custom) model under the floor
    const p = modelManager.downloadModel();
    // let the resumable start, then complete the transfer (server sent no length)
    await new Promise((r) => setTimeout(r, 0));
    mockFs.pendingResolvers.shift()?.({ uri: MODEL_PATH });
    await expect(p).resolves.toBe(MODEL_PATH);
    await expect(modelManager.isModelDownloaded()).resolves.toBe(true);
  });

  // FINDING: no in-flight guard — a second concurrent downloadModel() deletes the
  // file the first download is actively writing, and both resumables then write
  // to the same path. Whichever finishes blesses the marker over a file the other
  // writer may still be corrupting. llama.rn hard-crashes natively on a corrupt
  // model per modelManager's own comment.
  it('a concurrent second downloadModel does not delete the in-flight file of the first', async () => {
    mockFs.downloadResultSize = 800_000_000;
    const first = modelManager.downloadModel();
    await new Promise((r) => setTimeout(r, 0)); // first download now in flight
    expect(mockFs.eventLog.some((e) => e.startsWith('downloadStart'))).toBe(true);

    const second = modelManager.downloadModel();
    await new Promise((r) => setTimeout(r, 0));

    // The defect: while download #1 is mid-flight, call #2 deletes its target file
    // and starts a second parallel download to the same path.
    const deletesWhileInFlight = mockFs.eventLog.filter(
      (e, i) => e === `delete:${MODEL_PATH}` && i > mockFs.eventLog.indexOf(`downloadStart:${MODEL_PATH}`),
    ).length;
    expect(deletesWhileInFlight).toBe(0);
    expect(mockFs.eventLog.filter((e) => e.startsWith('downloadStart')).length).toBe(1);

    // drain so jest exits cleanly
    mockFs.pendingResolvers.forEach((r) => r({ uri: MODEL_PATH }));
    await Promise.allSettled([first, second]);
  });
});
