import CoreHaptics
import ExpoModulesCore

/**
 * Continuous haptics — a real swelling vibration, not a fast row of taps.
 *
 * `expo-haptics` only exposes one-shot impacts (UIImpactFeedbackGenerator), so
 * the app has been approximating a crescendo by firing discrete impacts up to
 * ~55Hz. That works, but it is a texture made of hits: the intensity between
 * hits is always zero, and the ear-equivalent is a drum roll rather than a
 * held note.
 *
 * Core Haptics can play a single CONTINUOUS event whose intensity is driven by
 * a parameter curve, which is exactly a crescendo. This module exposes that,
 * and nothing else — the discrete path stays where it is and remains the
 * fallback for hardware that has no haptic engine.
 */
public class SkeyprHapticsModule: Module {
  private var engine: CHHapticEngine?
  private var player: CHHapticAdvancedPatternPlayer?

  public func definition() -> ModuleDefinition {
    Name("SkeyprHaptics")

    /// Whether this device can play continuous haptics at all. Simulators,
    /// iPads and older phones cannot; callers fall back to discrete impacts.
    Function("isSupported") { () -> Bool in
      CHHapticEngine.capabilitiesForHardware().supportsHaptics
    }

    /**
     * Play one continuous vibration whose strength follows `intensities` over
     * `duration` seconds.
     *
     * - times:       control point times, seconds from the start, ascending
     * - intensities: 0...1 at each of those times
     * - sharpness:   0...1, how crisp the vibration feels. Constant for the
     *                whole event: varying it as well muddies the crescendo,
     *                and intensity is the parameter that reads as "louder".
     *
     * Rejects rather than throwing on an unsupported device so JS can fall
     * back without a try/catch around every call.
     */
    AsyncFunction("playCurve") { (times: [Double], intensities: [Double], duration: Double, sharpness: Double) -> Bool in
      guard CHHapticEngine.capabilitiesForHardware().supportsHaptics else { return false }
      guard times.count == intensities.count, times.count >= 2, duration > 0 else { return false }

      do {
        try self.ensureEngine()
        guard let engine = self.engine else { return false }

        // One held event for the whole span. Its base intensity is 1 and the
        // curve scales it, so the curve alone decides the shape.
        let event = CHHapticEvent(
          eventType: .hapticContinuous,
          parameters: [
            CHHapticEventParameter(parameterID: .hapticIntensity, value: 1.0),
            CHHapticEventParameter(parameterID: .hapticSharpness, value: Float(clamp01(sharpness))),
          ],
          relativeTime: 0,
          duration: duration
        )

        let controlPoints = zip(times, intensities).map { t, i in
          CHHapticParameterCurve.ControlPoint(
            relativeTime: max(0, t),
            value: Float(clamp01(i))
          )
        }
        let curve = CHHapticParameterCurve(
          parameterID: .hapticIntensityControl,
          controlPoints: controlPoints,
          relativeTime: 0
        )

        let pattern = try CHHapticPattern(events: [event], parameterCurves: [curve])

        // Stop whatever was playing: a new gesture replaces the old one rather
        // than layering two vibrations on top of each other.
        try? self.player?.stop(atTime: CHHapticTimeImmediate)
        let player = try engine.makeAdvancedPlayer(with: pattern)
        self.player = player
        try player.start(atTime: CHHapticTimeImmediate)
        return true
      } catch {
        // A failed haptic must never break the interaction it decorates.
        return false
      }
    }

    /// Stop anything still playing. Safe when nothing is.
    AsyncFunction("stop") { () -> Void in
      try? self.player?.stop(atTime: CHHapticTimeImmediate)
      self.player = nil
    }

    /// Release the engine when the app backgrounds; it is recreated on demand.
    OnAppEntersBackground {
      try? self.player?.stop(atTime: CHHapticTimeImmediate)
      self.player = nil
      self.engine?.stop()
      self.engine = nil
    }
  }

  /**
   * Lazily start the engine.
   *
   * It is started on first use rather than at launch so a user who never
   * triggers a shaped haptic never pays for it, and it is rebuilt after a
   * reset — iOS stops the engine on its own for reasons outside our control
   * (a phone call, a media interruption), and a stopped engine silently plays
   * nothing until it is restarted.
   */
  private func ensureEngine() throws {
    if engine != nil { return }
    let engine = try CHHapticEngine()
    engine.isAutoShutdownEnabled = true
    engine.stoppedHandler = { [weak self] _ in
      self?.engine = nil
      self?.player = nil
    }
    engine.resetHandler = { [weak self] in
      // The engine reset under us; drop it so the next call rebuilds it.
      self?.engine = nil
      self?.player = nil
    }
    try engine.start()
    self.engine = engine
  }
}

private func clamp01(_ v: Double) -> Double {
  min(1, max(0, v))
}
