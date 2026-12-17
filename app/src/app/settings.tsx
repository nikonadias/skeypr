import { useLocalSearchParams } from 'expo-router';

import { SettingsView, isSettingsSection } from '@/screens/SettingsView';

/**
 * Utilities, and every level under it. One route, pushed again for each level
 * with `?section=`, so each one arrives as a sheet on top of the last
 * (Eli, 2026-11-18: 'it should feel like im stacking papers on top of each other the deeper i get into the app').
 */
export default function SettingsRoute() {
  const { section } = useLocalSearchParams<{ section?: string }>();
  return <SettingsView section={isSettingsSection(section) ? section : 'main'} />;
}
