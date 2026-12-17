// Custom entry: boot expo-router, then (Android only) register the widget task handler.
import 'expo-router/entry';

import { Platform } from 'react-native';

if (Platform.OS === 'android') {
  // Required so the OS can render/refresh the home & lock-screen widgets.
  const { registerWidgetTaskHandler } = require('react-native-android-widget');
  const { widgetTaskHandler } = require('./src/widgets/widget-task-handler');
  registerWidgetTaskHandler(widgetTaskHandler);
}
