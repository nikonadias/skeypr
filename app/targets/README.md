# iOS widget (WidgetKit) — staged, NOT yet wired into the build

`targets/widget/` is a complete iOS home + lock-screen widget written in Swift
(WidgetKit), built with [`@bacons/apple-targets`]. It deep-links to
`skeyprapp://quick-record` (the in-app quick voice-note flow).

It is **deliberately not enabled** in `app.json`, because unverified Swift would
**block the entire iOS build** — and we don't want to couple "can we ship the app"
to "does this Swift compile" until it's been validated on a Mac/device.

## To enable (when doing a widget-focused iOS build on a Mac)

1. Add the plugin to `app.json` → `expo.plugins`:
   ```json
   "@bacons/apple-targets"
   ```
2. (Optional) set an Apple Team ID via env for signing the extension:
   `APPLE_TEAM_ID=XXXXXXXXXX`
3. Build. **Do not run `expo prebuild` in this repo** — `ios/` is tracked
   source with working signing state, and a clean prebuild would replace it.
   The line below is what the plugin's own instructions say and is kept only
   as a record of what NOT to run here; add the target to the Xcode project
   by hand instead:
   ```
   # npx expo prebuild -p ios --clean   (never in this repo)
   # open ios/*.xcworkspace in Xcode to verify the widget target compiles,
   # or run the EAS build
   ```
4. The widget appears in the iOS widget gallery (home + lock screen). Tapping it
   opens the app to `quick-record`.

## Notes
- Lock-screen accessory families (`accessoryRectangular/Inline/Circular`) are
  included; they open the app on tap (iOS widgets can't record audio themselves).
- Android's equivalent is already wired (`react-native-android-widget`, see
  `src/widgets/`), since its widget UI is JS and safe to ship.

[`@bacons/apple-targets`]: https://github.com/EvanBacon/expo-apple-targets
