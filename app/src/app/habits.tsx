import { Redirect } from 'expo-router';

/**
 * Habits merged into the combined Your-data screen as its middle segment.
 * The route stays so existing links and deep links keep resolving.
 */
export default function HabitsRoute() {
  // Habits was removed on 2026-10-31; the old deep link lands on Your Data.
  return <Redirect href="/you" />;
}
