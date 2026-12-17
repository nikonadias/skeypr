import AsyncStorage from '@react-native-async-storage/async-storage';
import type { WidgetTaskHandlerProps } from 'react-native-android-widget';

import type { CalendarEvent } from '@/lib/types';
import { SkeyprWidget } from './SkeyprWidget';

function fmtHour(h: number): string {
  const hh = Math.floor(h);
  const mm = Math.round((h - hh) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/** Read saved events and produce a one-line "next event" glance. */
async function nextEventLine(): Promise<string | null> {
  try {
    const raw = await AsyncStorage.getItem('skeypr_events');
    if (!raw) return null;
    const events: CalendarEvent[] = JSON.parse(raw);
    const now = new Date();
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const upcoming = events
      .filter((e) => new Date(e.date) >= start)
      .sort((a, b) => {
        const d = new Date(a.date).getTime() - new Date(b.date).getTime();
        return d !== 0 ? d : a.startTime - b.startTime;
      });
    const next = upcoming[0];
    if (!next) return null;
    const isToday = new Date(next.date).toDateString() === now.toDateString();
    return `${isToday ? 'Today' : new Date(next.date).toLocaleDateString()} ${fmtHour(next.startTime)} · ${next.title}`;
  } catch {
    return null;
  }
}

export async function widgetTaskHandler(props: WidgetTaskHandlerProps): Promise<void> {
  const { widgetAction, renderWidget } = props;
  // The mic button uses OPEN_URI (handled natively), so we just (re)render on lifecycle events.
  if (
    widgetAction === 'WIDGET_ADDED' ||
    widgetAction === 'WIDGET_UPDATE' ||
    widgetAction === 'WIDGET_RESIZED' ||
    widgetAction === 'WIDGET_CLICK'
  ) {
    const nextEvent = await nextEventLine();
    renderWidget(<SkeyprWidget nextEvent={nextEvent} />);
  }
}
