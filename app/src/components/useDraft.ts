import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

/**
 * A text field that types into local state and commits to a store after a pause.
 *
 * Every store in this app rewrites its whole array on each change, and the sync
 * engine pushes half a second after that. Fine for a title edited once; wrong
 * for a note typed for the length of a sales call. So the field owns a draft,
 * and the store hears about it:
 *
 *   - `delayMs` after the last keystroke,
 *   - when the field loses focus (call `flush` from onBlur),
 *   - when the app leaves the foreground — a call note must survive the phone
 *     ringing, the app being swiped away, or the iPad being locked,
 *   - when the editor unmounts or moves to another record.
 *
 * One hook instance edits ONE record. To move to another record, remount the
 * editor (give it `key={recordId}`): the unmount commits whatever was pending
 * through the old record's commit, and the new instance starts from the new
 * text. While mounted, `source` changing underneath (an inbound sync from
 * another device) is taken only if nothing is uncommitted — typing wins.
 */
export const DRAFT_DELAY_MS = 800;

export function useDraft(
  source: string,
  commit: (value: string) => void,
  delayMs: number = DRAFT_DELAY_MS,
): { value: string; setValue: (next: string) => void; flush: () => void; dirty: boolean } {
  const [value, setDraft] = useState(source);
  const [dirty, setDirty] = useState(false);

  const valueRef = useRef(source);
  const dirtyRef = useRef(false);
  const commitRef = useRef(commit);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (!dirtyRef.current) return;
    dirtyRef.current = false;
    setDirty(false);
    commitRef.current(valueRef.current);
  }, []);

  useEffect(() => {
    commitRef.current = commit;
  });

  // The store changed underneath (another device). Take it unless mid-typing.
  useEffect(() => {
    if (dirtyRef.current || valueRef.current === source) return;
    valueRef.current = source;
    setDraft(source);
  }, [source]);

  const setValue = useCallback(
    (next: string) => {
      valueRef.current = next;
      dirtyRef.current = true;
      setDraft(next);
      setDirty(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(flush, delayMs);
    },
    [delayMs, flush],
  );

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') flush();
    });
    return () => {
      // Optional: some hosts (jest's React Native preset) hand back no subscription.
      sub?.remove?.();
      flush();
    };
  }, [flush]);

  return { value, setValue, flush, dirty };
}
