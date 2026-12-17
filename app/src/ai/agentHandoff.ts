import { AGENT_COMPOSER_MAX } from './agent';

/**
 * Words one of the app's own screens hands the Add sheet to send for the
 * person: the Goals screen's input line and its weekly check in. Held in
 * memory, never in a link: skeyprapp://add?text=… can be written by anyone
 * and only fills the composer (see useSharedText), while this can only be
 * set by code in the app, after the person typed or tapped.
 */
let queued: string | null = null;

export function queueAgentSend(text: string): void {
  const t = text.trim().slice(0, AGENT_COMPOSER_MAX);
  queued = t || null;
}

/** The queued words, once. The sheet takes them when it opens. */
export function takeQueuedSend(): string | null {
  const q = queued;
  queued = null;
  return q;
}
