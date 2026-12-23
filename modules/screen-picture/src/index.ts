import { requireOptionalNativeModule, type NativeModule } from 'expo'

/**
 * A small picture of what the app's own window is showing, for the glass over
 * a document (src/ui/Glass.tsx). Kept in memory, never written to storage.
 *
 * `requireOptionalNativeModule`, like the other local modules: a build made
 * before this existed must still start, and only loses the glass.
 */

export interface ScreenPicture {
  /** A `data:` address. */
  uri: string
  width: number
  height: number
}

declare class ScreenPictureNative extends NativeModule {
  take(width: number): Promise<ScreenPicture>
}

const native = requireOptionalNativeModule<ScreenPictureNative>('ScreenPicture')

/** The window as it is now, `width` pixels across; null when it cannot be had. */
export async function takeScreenPicture(width: number): Promise<ScreenPicture | null> {
  try {
    return native ? await native.take(width) : null
  } catch {
    return null
  }
}
