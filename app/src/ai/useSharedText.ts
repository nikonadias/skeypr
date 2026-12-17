import { useEffect, useRef } from 'react';

import { AGENT_COMPOSER_MAX } from './agent';

/**
 * Text handed to the Add sheet from outside (skeyprapp://add?text=…). It can
 * come from any link anyone wrote, so all it may do is fill the composer. To
 * the model, text sent from here would read exactly like the person typing,
 * and it would run behind the app lock too. The person reads it and taps send.
 */
export function useSharedText(text: unknown, fill: (text: string) => void, clearParam: () => void): void {
  const handled = useRef<string | null>(null);
  useEffect(() => {
    const shared = typeof text === 'string' ? text : undefined;
    if (!shared || !shared.trim() || handled.current === shared) return;
    handled.current = shared;
    fill(shared.slice(0, AGENT_COMPOSER_MAX));
    // Clear the param so navigating back here later doesn't re-import it.
    clearParam();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);
}
