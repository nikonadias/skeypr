import { Platform } from 'react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import { AuthenticationType } from 'expo-local-authentication';

/**
 * Biometric authentication wrapper around expo-local-authentication.
 *
 * Every call is defensively wrapped so a native failure (unsupported
 * simulator, permission denied, hardware error) can NEVER crash the app —
 * it degrades to a safe `false` / empty result. Mirrors the defensive
 * pattern in services/notifications.ts.
 *
 * Reference: skeypr-main/src/services/biometric.ts (Capacitor BiometricAuth)
 * ported to the Expo LocalAuthentication API for SDK 56.
 */

export type BiometryLabel =
  | 'Face ID'
  | 'Touch ID'
  | 'Face Recognition'
  | 'Fingerprint'
  | 'Iris'
  | 'Biometrics';

/**
 * True only when the device has biometric hardware AND the user has enrolled
 * at least one biometric (matches skeypr-main's `isAvailable` semantics:
 * hasHardwareAsync && isEnrolledAsync).
 */
export async function isAvailable(): Promise<boolean> {
  try {
    const [hasHardware, isEnrolled] = await Promise.all([
      LocalAuthentication.hasHardwareAsync(),
      LocalAuthentication.isEnrolledAsync(),
    ]);
    return !!hasHardware && !!isEnrolled;
  } catch {
    return false;
  }
}

/**
 * Prompt the user for biometric (Face ID / Touch ID / Fingerprint) auth.
 * Falls back to the device passcode when biometrics fail. Returns whether
 * authentication succeeded. Never throws.
 */
export async function authenticate(reason = 'Unlock Skeypr'): Promise<boolean> {
  try {
    // Guard: if there is no hardware / enrollment we cannot prompt.
    if (!(await isAvailable())) return false;

    const result = await LocalAuthentication.authenticateAsync({
      promptMessage: reason,
      cancelLabel: 'Cancel',
      fallbackLabel: 'Use Passcode',
      // Allow the device passcode as a fallback so the user is never locked out.
      disableDeviceFallback: false,
    });
    return result.success === true;
  } catch {
    return false;
  }
}

/**
 * The set of biometric authenticator types the device supports.
 * Empty array on any failure.
 */
async function getSupportedTypes(): Promise<AuthenticationType[]> {
  try {
    return await LocalAuthentication.supportedAuthenticationTypesAsync();
  } catch {
    return [];
  }
}

/**
 * A human-friendly label for the primary biometric type, used for UI copy
 * such as the "Unlock (Face ID)" button on the lock gate.
 */
export async function getBiometryLabel(): Promise<BiometryLabel> {
  try {
    const types = await getSupportedTypes();
    if (types.includes(AuthenticationType.FACIAL_RECOGNITION)) {
      return Platform.OS === 'ios' ? 'Face ID' : 'Face Recognition';
    }
    if (types.includes(AuthenticationType.FINGERPRINT)) {
      return Platform.OS === 'ios' ? 'Touch ID' : 'Fingerprint';
    }
    if (types.includes(AuthenticationType.IRIS)) {
      return 'Iris';
    }
    return 'Biometrics';
  } catch {
    return 'Biometrics';
  }
}

/** What the app lock learns from asking: passed, said no, or nothing to ask with. */
export type DeviceCheck = 'passed' | 'refused' | 'no-passcode';

/**
 * Face ID or Touch ID with the passcode behind it, for the app lock.
 * Deliberately not authenticate(): its isAvailable guard turns a person who
 * denied Face ID or never enrolled it into "cannot ask", and the passcode
 * still works for them. 'no-passcode' is the only answer that may open the
 * lock unasked, and a native failure is 'refused', so an error never opens it.
 */
export async function checkDeviceOwner(reason: string): Promise<DeviceCheck> {
  try {
    const level = await LocalAuthentication.getEnrolledLevelAsync();
    if (level === LocalAuthentication.SecurityLevel.NONE) return 'no-passcode';
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage: reason,
      cancelLabel: 'Cancel',
      fallbackLabel: 'Use Passcode',
      disableDeviceFallback: false,
    });
    return result.success === true ? 'passed' : 'refused';
  } catch {
    return 'refused';
  }
}

/**
 * Proof that the person just passed Face ID / Touch ID (or the passcode) for
 * a named action. It can only be made here, and `signApproval` in
 * ai/ownerIdentity.ts refuses to sign without one — so "approve without
 * asking" is not something the code can express.
 */
declare const proofBrand: unique symbol;
export type BiometricProof = { readonly [proofBrand]: true; readonly reason: string; readonly at: number };

/**
 * Ask the person, naming the action, and hand back a proof — or say why not.
 * 'cancelled' is a decision, not an error: nothing happens. 'unavailable'
 * means the phone has no passcode at all, so there is nothing to ask.
 */
export async function requireBiometric(reason: string): Promise<BiometricProof | 'cancelled' | 'unavailable'> {
  try {
    const level = await LocalAuthentication.getEnrolledLevelAsync();
    if (level === LocalAuthentication.SecurityLevel.NONE) return 'unavailable';
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage: reason,
      cancelLabel: 'Cancel',
      fallbackLabel: 'Use Passcode',
      disableDeviceFallback: false,
    });
    if (result.success !== true) return 'cancelled';
    return { reason, at: Date.now() } as unknown as BiometricProof;
  } catch {
    return 'unavailable';
  }
}
