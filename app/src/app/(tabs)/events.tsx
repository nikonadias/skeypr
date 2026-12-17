import { Redirect } from 'expo-router';

/**
 * The dedicated "Upcoming" tab was folded into the Calendar's List (L) mode
 * (3-tab layout: Calendar / Add / Settings). Kept as a redirect so any saved
 * navigation state or deep link to /events resolves to the calendar.
 */
export default function EventsRoute() {
  return <Redirect href="/calendar" />;
}
