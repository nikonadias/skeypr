import { useCallback, useRef, useState } from 'react';

import { downloadWhisperModel, isWhisperDownloaded } from './whisper';

/**
 * The 190 MB Whisper download, with something on screen while it happens.
 *
 * WHY THIS EXISTS — the bug it removes:
 * all three recording surfaces called `downloadWhisperModel()` bare, with no
 * progress handler. The first recording on a fresh install therefore sat on a
 * spinner labelled "Transcribing…" for as long as the model took to arrive,
 * with no indication that anything was downloading, how big it was, or how far
 * along it had got. `downloadWhisperModel` has always accepted an onProgress
 * callback; nobody passed one.
 *
 * Progress fires per chunk, so state is only pushed when the whole percent
 * changes — a re-render per chunk would jank the waveform it renders beside.
 */
export function useWhisperModel() {
  const [percent, setPercent] = useState<number | null>(null);
  const [totalBytes, setTotalBytes] = useState(0);
  const lastPercent = useRef(-1);

  /** Download the model if it isn't here yet. Throws only if the download does. */
  const ensureModel = useCallback(async () => {
    if (await isWhisperDownloaded()) return;
    lastPercent.current = 0;
    setPercent(0);
    try {
      await downloadWhisperModel((p) => {
        if (p.totalBytes > 0) setTotalBytes(p.totalBytes);
        const next = Math.min(100, Math.round(p.fraction * 100));
        if (next !== lastPercent.current) {
          lastPercent.current = next;
          setPercent(next);
        }
      });
    } finally {
      lastPercent.current = -1;
      setPercent(null);
    }
  }, []);

  return {
    ensureModel,
    /** 0–100 while downloading, null otherwise. */
    percent,
    downloading: percent !== null,
    /** Total size once the server has reported it, for a "of 190 MB" label. */
    totalBytes,
  };
}

/** "Downloading speech model… 42%" — one line, no layout of its own. */
export function whisperProgressLabel(template: string, percent: number | null): string {
  return template.replace('{pct}', String(percent ?? 0));
}
