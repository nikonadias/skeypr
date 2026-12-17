import { useLocalSearchParams } from 'expo-router';

import { featureOn } from '@/lib/releaseChannel';
import { ConnectHub } from '@/screens/ConnectHub';

/** Connect: Assistants and Calendars in one place. `?tab=calendars` opens the feeds. */
export default function ConnectRoute() {
  const params = useLocalSearchParams<{ tab?: string }>();
  return <ConnectHub initial={params.tab === 'calendars' ? 'calendars' : params.tab === 'messages' && featureOn('messages') ? 'messages' : 'assistants'} />;
}
