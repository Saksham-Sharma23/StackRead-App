import { requireOptionalNativeModule, type NativeModule } from 'expo'

/**
 * Keeps the app's screen out of the recent-apps list (AUDIT7 S3).
 *
 * `requireOptionalNativeModule`, like the other local modules: a build made
 * before this existed must still start. It loses only this.
 */

declare class AppPrivacyNative extends NativeModule {
  setHiddenFromRecents(hidden: boolean): void
}

const native = requireOptionalNativeModule<AppPrivacyNative>('AppPrivacy')

export function setHiddenFromRecents(hidden: boolean): void {
  try {
    native?.setHiddenFromRecents(hidden)
  } catch {
    // The lock itself does not depend on it.
  }
}
