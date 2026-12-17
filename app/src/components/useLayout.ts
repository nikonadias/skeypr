import { useWindowDimensions } from 'react-native';

/**
 * The one place the app asks how much room it has.
 *
 * Skeypr was drawn for a phone held upright, and until 1.3 every screen simply
 * assumed that. On an iPad the window is whatever the person made it: full
 * screen either way up, half of a Split View, a Slide Over strip the width of
 * a phone. So this reads the WINDOW (never the device, never once at module
 * load) and re-renders on rotation and on every multitasking resize.
 *
 *   compact  — a phone, or an iPad window narrowed to phone width: the phone layout.
 *   regular  — room for two panes: a list beside its detail.
 */
export const REGULAR_MIN_WIDTH = 700;
/** Phone-shaped screens are centred at this width on a wide window instead of stretching. */
export const READABLE_WIDTH = 640;
/** The list pane of a two-pane screen. */
export const SIDEBAR_WIDTH = 340;

export interface Layout {
  width: number;
  height: number;
  regular: boolean;
  compact: boolean;
  landscape: boolean;
}

export function layoutFor(width: number, height: number): Layout {
  const regular = width >= REGULAR_MIN_WIDTH;
  return { width, height, regular, compact: !regular, landscape: width > height };
}

export function useLayout(): Layout {
  const { width, height } = useWindowDimensions();
  return layoutFor(width, height);
}
