import { FlexWidget, TextWidget } from 'react-native-android-widget';

/**
 * Home / lock-screen widget UI (Android, via react-native-android-widget).
 * Glance line + a mic button that deep-links into the in-app quick-record flow.
 * Rendered by the headless widget task handler; cannot use the app's React context.
 */
export function SkeyprWidget({ nextEvent }: { nextEvent: string | null }) {
  return (
    <FlexWidget
      style={{
        height: 'match_parent',
        width: 'match_parent',
        flexDirection: 'column',
        justifyContent: 'space-between',
        backgroundColor: '#000000',
        borderRadius: 16,
        padding: 12,
      }}>
      <TextWidget
        text="SKEYPR"
        style={{ fontSize: 12, color: '#FFFFFF', letterSpacing: 2 }}
      />
      <TextWidget
        text={nextEvent ?? 'No upcoming events'}
        style={{ fontSize: 13, color: '#B0B0B0' }}
      />
      <FlexWidget
        clickAction="OPEN_URI"
        clickActionData={{ uri: 'skeyprapp://quick-record' }}
        style={{
          height: 40,
          width: 'match_parent',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: '#08A451',
          borderRadius: 12,
        }}>
        <TextWidget text="Quick voice note" style={{ fontSize: 14, color: '#FFFFFF' }} />
      </FlexWidget>
    </FlexWidget>
  );
}
