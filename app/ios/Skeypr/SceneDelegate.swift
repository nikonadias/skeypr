internal import Expo

// SDK 58 / iOS 27: the scene-based life cycle. ExpoAppSceneDelegate creates the
// window from the connecting UIWindowScene, starts React Native into it with the
// factory AppDelegate built, and forwards URL, universal-link, life-cycle and
// quick-action events back to ExpoAppDelegate (and its subscribers).
@objc(SceneDelegate)
class SceneDelegate: ExpoAppSceneDelegate {
  // Extension point for config plugins.
}
