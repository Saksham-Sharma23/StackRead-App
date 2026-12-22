import { requireOptionalNativeModule } from 'expo'

/**
 * Asks for the phone's own unlock: fingerprint, face, or the PIN, pattern or
 * password behind them (AUDIT7 S3).
 *
 * The PIN is always accepted, so a wet finger or a removed fingerprint never
 * shuts anyone out of their library.
 *
 * Loaded on use, and only where the build has it: importing
 * `expo-local-authentication` on a build made before it was added throws.
 */

const AVAILABLE = requireOptionalNativeModule('ExpoLocalAuthentication') !== null

export type AuthResult =
  | 'ok'
  /** Cancelled, or not recognised. */
  | 'refused'
  /** The phone has no screen lock to ask for, or this build cannot ask. */
  | 'impossible'

/** Whether this build can ask at all. */
export const canAuthenticate = AVAILABLE

export async function authenticate(message: string): Promise<AuthResult> {
  if (!AVAILABLE) return 'impossible'
  try {
    const auth = await import('expo-local-authentication')
    if ((await auth.getEnrolledLevelAsync()) === auth.SecurityLevel.NONE) return 'impossible'
    const result = await auth.authenticateAsync({
      promptMessage: message,
      // Without this a recognised face still needs a tap on "Confirm".
      requireConfirmation: false,
    })
    if (result.success) return 'ok'
    return result.error === 'not_enrolled' ? 'impossible' : 'refused'
  } catch {
    // Asked at a moment Android will not allow. There is a button to try again.
    return 'refused'
  }
}
