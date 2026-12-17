import { requireNativeModule } from 'expo';

declare class SkeyprHapticsModule {
  /** False on a simulator, an iPad, or any device with no haptic engine. */
  isSupported(): boolean;
  /**
   * Play one continuous vibration whose intensity follows the control points.
   * Resolves false when the device cannot, so callers can fall back rather
   * than catch.
   */
  playCurve(
    times: number[],
    intensities: number[],
    duration: number,
    sharpness: number,
  ): Promise<boolean>;
  /** Stop anything still playing. Safe when nothing is. */
  stop(): Promise<void>;
}

export default requireNativeModule<SkeyprHapticsModule>('SkeyprHaptics');
