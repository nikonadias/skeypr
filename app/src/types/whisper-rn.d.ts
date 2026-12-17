/**
 * whisper.rn's package.json `exports` map omits a root "." entry, so TypeScript's
 * bundler module resolution can't locate its bundled types for the bare `whisper.rn`
 * import. Declare the slice of the API we use. (Runtime resolution is unaffected.)
 */
declare module 'whisper.rn' {
  export interface WhisperTranscribeResult {
    result: string;
    segments?: { text: string; t0: number; t1: number }[];
  }
  export interface WhisperContext {
    transcribe(
      filePathOrBase64: string | number,
      options?: { language?: string; [key: string]: unknown },
    ): { stop: () => Promise<void>; promise: Promise<WhisperTranscribeResult> };
    release(): Promise<void>;
  }
  export function initWhisper(options: {
    filePath: string | number;
    isBundleAsset?: boolean;
    useGpu?: boolean;
    useCoreMLIos?: boolean;
  }): Promise<WhisperContext>;
}
