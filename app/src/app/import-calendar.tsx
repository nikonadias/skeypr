import { Stack, useRouter } from 'expo-router';

import { CalendarFeedsPanel } from '@/screens/CalendarFeedsPanel';

/**
 * Connected calendars as a modal. The panel itself also lives inside the
 * Connect hub's Calendars segment; this route stays so every older link
 * (the tour, the week view's empty state) keeps resolving.
 */
export default function ImportCalendar() {
  const router = useRouter();
  return (
    <>
      <Stack.Screen options={{ headerShown: false, presentation: 'modal' }} />
      <CalendarFeedsPanel onDone={() => router.back()} />
    </>
  );
}
