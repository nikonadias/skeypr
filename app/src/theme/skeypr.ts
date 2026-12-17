/**
 * Skeypr "Time Matrix" design system.
 * Tokens extracted from the Figma file "Time-matrix" (fileKey attxjVRrrVmWsFnQkXRDag).
 * Pure-black canvas, serif headers (KoPub Batang -> Nanum Myeongjo stand-in),
 * Lexend Zetta wordmark, heptagon/pyramid geometry, neon-green + cyan accents.
 */

import { DynamicColorIOS, Platform } from 'react-native';

/**
 * Light mode (Eli, 2026-11-04). Every surface and ink token has a dark face
 * and a light face; on iOS they are DynamicColorIOS values, which React
 * Native, react-native-svg 15 and the style sheets resolve live when the
 * interface style changes (Appearance.setColorScheme, src/lib/appearance.ts).
 * Accents (greens, element and signal colours) are the same in both.
 * The light canvas (Eli, 2026-11-04, "bright colors but not just plain
 * white"): racing light blue with navy ink, white wheel faces and funnel,
 * navy grooves and hour lines. Tried white, cream, sand, mint and two blues
 * on the simulator; this one keeps the green accent and every event colour
 * legible. Tune the light faces here, nowhere else.
 * `faces` keeps the raw strings for code that must do arithmetic on a colour
 * (contrast checks, the pyramid).
 */
type Face = { dark: string; light: string };
function dyn(dark: string, light: string): string {
  // Typed as string for the style sheets; at runtime on iOS it is the dynamic object.
  return (Platform.OS === 'ios' ? DynamicColorIOS({ dark, light }) : dark) as unknown as string;
}
export const faces = {
  bg: { dark: '#000000', light: '#D2D2D2' },
  card: { dark: '#5C5A5A', light: '#FFFFFF' },
  cardButton: { dark: '#676464', light: '#C4C4C4' },
  hairline: { dark: 'rgba(255,255,255,0.35)', light: 'rgba(0,0,0,0.5)' },
  text: { dark: '#FFFFFF', light: '#000000' },
  textDim: { dark: 'rgba(255,255,255,0.85)', light: 'rgba(0,0,0,0.95)' },
  textMuted: { dark: 'rgba(255,255,255,0.62)', light: 'rgba(0,0,0,0.82)' },
  black: { dark: '#010101', light: '#CCCCCC' },
  ring: { dark: '#8C8C8C', light: '#3A3A3A' },
  ringDim: { dark: '#5A5A5A', light: '#ABABAB' },
  ringBright: { dark: '#C8C8C8', light: '#000000' },
  // Raised surfaces that used to be literals (#1a1a1a, #1c1c1c, #262626, #2a2a2a, #3a3a3a).
  surface00: { dark: '#0a0a0a', light: '#D9D9D9' },
  surface01: { dark: '#121212', light: '#DDDDDD' },
  surface02: { dark: '#161616', light: '#E2E2E2' },
  surface0: { dark: '#1a1a1a', light: '#E7E7E7' },
  surface1: { dark: '#1c1c1c', light: '#ECECEC' },
  surface2: { dark: '#262626', light: '#F1F1F1' },
  surface3: { dark: '#2a2a2a', light: '#F7F7F7' },
  surface4: { dark: '#3a3a3a', light: '#FFFFFF' },
  // Ink at an alpha: white on dark, black on light. The number is the alpha.
  ink05: { dark: 'rgba(255,255,255,0.05)', light: 'rgba(0,0,0,0.05)' },
  ink08: { dark: 'rgba(255,255,255,0.08)', light: 'rgba(0,0,0,0.08)' },
  ink10: { dark: 'rgba(255,255,255,0.1)', light: 'rgba(0,0,0,0.1)' },
  ink15: { dark: 'rgba(255,255,255,0.15)', light: 'rgba(0,0,0,0.15)' },
  ink25: { dark: 'rgba(255,255,255,0.25)', light: 'rgba(0,0,0,0.45)' },
  ink30: { dark: 'rgba(255,255,255,0.3)', light: 'rgba(0,0,0,0.5)' },
  ink35: { dark: 'rgba(255,255,255,0.35)', light: 'rgba(0,0,0,0.55)' },
  ink40: { dark: 'rgba(255,255,255,0.4)', light: 'rgba(0,0,0,0.64)' },
  ink50: { dark: 'rgba(255,255,255,0.5)', light: 'rgba(0,0,0,0.74)' },
  ink60: { dark: 'rgba(255,255,255,0.6)', light: 'rgba(0,0,0,0.84)' },
  ink80: { dark: 'rgba(255,255,255,0.8)', light: 'rgba(0,0,0,0.94)' },
  // The calendar geometry (the week wheel, the day pyramid), so the light
  // scheme is tuned in one place.
  wheelFaceFrom: { dark: '#6E6E6E', light: '#F7F5EE' },
  wheelFaceTo: { dark: '#9C9C9C', light: '#FBFAF5' },
  wheelGroove: { dark: 'rgba(0,0,0,0.55)', light: 'rgba(0,0,0,0.95)' },
  wheelSpoke: { dark: 'rgba(255,255,255,0.8)', light: 'rgba(0,0,0,0.9)' },
  funnel: { dark: '#3A3A3A', light: '#F9F8F2' },
  hourLine: { dark: 'rgba(255,255,255,0.65)', light: 'rgba(0,0,0,0.95)' },
  spine: { dark: 'rgba(255,255,255,0.8)', light: 'rgba(0,0,0,1)' },
  // Eli, 2026-11-22: "the quarter hour marks need to also be white", as the hour lines are in dark.
  quarterLine: { dark: 'rgba(255,255,255,0.4)', light: 'rgba(0,0,0,0.65)' },
  labelCard: { dark: '#141414', light: '#FFFFFF' },
  danger: { dark: '#FF6B6B', light: '#B3261E' },
} as const satisfies Record<string, Face>;

export const Palette = {
  // Core surface
  // Contrast pass (WCAG AA, see src/lib/contrast.ts + src/lib/__tests__/contrastTokens.test.ts):
  // the original Figma tile grey (#787676) only reaches 4.5:1 with pure white, so every
  // secondary label on a card failed AA. Darkened to keep the grey-tile look while giving
  // textDim/white real headroom (white 6.9:1, textDim 5.5:1 on card).
  bg: dyn(faces.bg.dark, faces.bg.light),
  card: dyn(faces.card.dark, faces.card.light), // translucent grey card (Settings tiles, Upcoming cards)
  cardButton: dyn(faces.cardButton.dark, faces.cardButton.light), // signup "choose your username" button
  hairline: dyn(faces.hairline.dark, faces.hairline.light), // left-rule divider on cards

  // Text — alphas bumped for AA on dark surfaces (0.7→0.85, 0.45→0.62); hierarchy kept,
  // deliberately not pure white.
  text: dyn(faces.text.dark, faces.text.light),
  textDim: dyn(faces.textDim.dark, faces.textDim.light),
  textMuted: dyn(faces.textMuted.dark, faces.textMuted.light),
  black: dyn(faces.black.dark, faces.black.light),

  // Accents — TestFlight parity: in-app accent is #008000 (the app icon keeps its brighter neon glow).
  green: '#008000', // today / active heptagon ring / highlights / current-time line
  greenDeep: '#004000', // gradient deep stop
  greenGlow: 'rgba(0,128,0,0.8)', // current-time line box-shadow
  cyan: '#24D6D6', // legacy event token — events now render in their own signal/element color

  // Geometry (greyscale rings / pyramid strokes on black)
  ring: dyn(faces.ring.dark, faces.ring.light),
  ringDim: dyn(faces.ringDim.dark, faces.ringDim.light),
  ringBright: dyn(faces.ringBright.dark, faces.ringBright.light),
  surface00: dyn(faces.surface00.dark, faces.surface00.light),
  surface01: dyn(faces.surface01.dark, faces.surface01.light),
  surface02: dyn(faces.surface02.dark, faces.surface02.light),
  surface0: dyn(faces.surface0.dark, faces.surface0.light),
  surface1: dyn(faces.surface1.dark, faces.surface1.light),
  surface2: dyn(faces.surface2.dark, faces.surface2.light),
  surface3: dyn(faces.surface3.dark, faces.surface3.light),
  surface4: dyn(faces.surface4.dark, faces.surface4.light),
  ink05: dyn(faces.ink05.dark, faces.ink05.light),
  ink08: dyn(faces.ink08.dark, faces.ink08.light),
  ink10: dyn(faces.ink10.dark, faces.ink10.light),
  ink15: dyn(faces.ink15.dark, faces.ink15.light),
  ink25: dyn(faces.ink25.dark, faces.ink25.light),
  ink30: dyn(faces.ink30.dark, faces.ink30.light),
  ink35: dyn(faces.ink35.dark, faces.ink35.light),
  ink40: dyn(faces.ink40.dark, faces.ink40.light),
  ink50: dyn(faces.ink50.dark, faces.ink50.light),
  ink60: dyn(faces.ink60.dark, faces.ink60.light),
  ink80: dyn(faces.ink80.dark, faces.ink80.light),
  wheelSpoke: dyn(faces.wheelSpoke.dark, faces.wheelSpoke.light),
  wheelGroove: dyn(faces.wheelGroove.dark, faces.wheelGroove.light),
  hourLine: dyn(faces.hourLine.dark, faces.hourLine.light),
  spine: dyn(faces.spine.dark, faces.spine.light),
  labelCard: dyn(faces.labelCard.dark, faces.labelCard.light),
  danger: dyn(faces.danger.dark, faces.danger.light),
  quarterLine: dyn(faces.quarterLine.dark, faces.quarterLine.light),
  /** Text and glyphs on a green surface: white in both appearances. */
  onAccent: '#FFFFFF',
} as const;

/** Elements — "Constants throughout your week" (Racing Colors). */
const Elements = {
  navy: '#191970',
  lightBlue: '#A2CFFE',
  gold: '#FCD12A',
  grey: '#505050',
  orange: '#FF8700',
  racingGreen: '#004225',
  red: '#CC0000',
} as const;

/** Signals — "One time events" (event categories). */
export const Signals = {
  white: '#FFFFFF',
  green: '#00FF00',
  cyan: '#00FFFF',
  magenta: '#FF007F',
  orangeRed: '#FF4500',
  purple: '#8F00FF',
  gold: '#D4AF37',
} as const;

export const ElementSwatches = [
  Elements.navy,
  Elements.lightBlue,
  Elements.gold,
  Elements.grey,
  Elements.orange,
  Elements.racingGreen,
  Elements.red,
];

/**
 * The house set (Eli, 2026-11-04): "limit the colors to a couple of
 * predefined colors that we can guarantee look good, stick with the racing
 * theme since it's about pace and tempo." Every colour picker in the app
 * offers exactly these seven. Colours already saved on an event, element or
 * signal are kept as they are (nothing a user chose is rewritten).
 */
export const Racing = Elements;
export const RacingSwatches: readonly string[] = ElementSwatches;

/**
 * Stroke widths for the calendar geometry per appearance (Eli, 2026-11-04,
 * "we need more lines and contrast": the light scheme draws heavier).
 */
export const Lines = {
  groove: { dark: 1.5, light: 2.25 },
  spoke: { dark: 1, light: 1.5 },
  hour: { dark: 0.75, light: 1.25 },
  quarter: { dark: 0.5, light: 0.9 },
  spine: { dark: 1, light: 1.5 },
} as const;

/**
 * Geometry label type per appearance (Eli, 2026-11-04, "the letters need more
 * contrast"): the light scheme sets the wheel days and the hour axis in the
 * bold cut one size up, at full ink.
 */
export const LabelType = {
  dayFont: { dark: 'NanumMyeongjo_400Regular', light: 'NanumMyeongjo_700Bold' },
  daySize: { dark: 13, light: 14 },
  hourFont: { dark: 'NanumMyeongjo_400Regular', light: 'NanumMyeongjo_700Bold' },
  hourSize: { dark: 9, light: 10 },
} as const;

/** The ink that reads on a racing colour: white on the deep ones, near black on gold and light blue. */
export function inkOn(hex: string): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex);
  if (!m) return '#FFFFFF';
  const lin = (c: string) => {
    const v = parseInt(c, 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const L = 0.2126 * lin(m[1]) + 0.7152 * lin(m[2]) + 0.0722 * lin(m[3]);
  return L > 0.35 ? '#111111' : '#FFFFFF';
}

/**
 * Font families. Loaded via @expo-google-fonts/* in the root layout.
 *  - display  = Lexend Zetta (the spaced "SKEYPR" wordmark, palette title)
 *  - serif    = Nanum Myeongjo (stand-in for KoPub Batang; swap the TTF later for exact fidelity)
 */
export const Fonts = {
  display: 'LexendZetta_400Regular',
  serif: 'NanumMyeongjo_400Regular',
  serifBold: 'NanumMyeongjo_700Bold',
} as const;

/** Type scale (px) pulled from the Figma frames, scaled up for legibility. */
export const Type = {
  wordmark: 40,
  screenTitle: 26,
  cardTitle: 19,
  cardTitleSm: 17,
  body: 15,
  caption: 12,
} as const;

export const Spacing = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 32,
} as const;

export const Radius = {
  card: 8,
  pill: 14,
} as const;
