import { useEffect, useMemo } from 'react';

import type { CalendarEvent, EventActionable } from '@/lib/types';
import { useAuth } from '@/state/AuthContext';
import { useCalendar } from '@/state/CalendarContext';

import { aiToken } from './byoKey';
import { summarizeEventNotes } from './eventNotes';
import { notesKey, rulesActionable, wantsAi } from './eventNotesRules';

/** One relay call per event at a time, however often the sheet is opened. */
const inFlight = new Set<string>();

/**
 * The actionable part of an event's notes for the detail sheet. Shows the
 * stored read when it matches the notes, the rules read otherwise, and asks
 * the AI once for a long note that has not had an answer, saving the result
 * on the event so the next open costs nothing.
 */
export function useEventActionable(event: CalendarEvent | null): EventActionable | null {
  const { updateEvent } = useCalendar();
  const { getIdToken } = useAuth();
  const text = event?.description ?? '';
  const stored = event?.actionable && event.actionable.textKey === notesKey(text) ? event.actionable : null;

  const shown = useMemo(() => stored ?? (text ? rulesActionable(text) : null), [stored, text]);

  const id = event?.id;
  const ask = !!id && wantsAi(text, stored);
  useEffect(() => {
    if (!ask || !id || inFlight.has(id)) return;
    inFlight.add(id);
    void (async () => {
      try {
        const token = await aiToken(getIdToken);
        // Saved even if the sheet closed meanwhile: the answer is the event's, not the sheet's.
        updateEvent(id, { actionable: await summarizeEventNotes(text, { token }) });
      } finally {
        inFlight.delete(id);
      }
    })();
  }, [ask, id, text, getIdToken, updateEvent]);

  return shown;
}
