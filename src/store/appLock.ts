import { create } from 'zustand'

import { storage } from '../storage/mmkv'

/**
 * The app lock (AUDIT7 S3): StackRead asks for the phone's fingerprint, face or
 * PIN before it shows anything. Off unless the user turns it on.
 *
 * It keeps out someone holding the unlocked phone. It does not encrypt the
 * library; Android already keeps other apps out of it, and encrypts the phone.
 *
 * Asked at every start, and on coming back after `AWAY_MS`. Not on every return:
 * choosing a file and sharing one both leave the app for a moment, and asking
 * each time would make the lock something to turn off.
 */

/** How long the app can be away before it asks again. */
export const AWAY_MS = 60_000

const KEY = 'appLock'

function load(): boolean {
  try {
    return storage.getBoolean(KEY) === true
  } catch {
    return false
  }
}

interface AppLockState {
  enabled: boolean
  /** Nothing of the library may be shown or opened. */
  locked: boolean
  /** Turns the lock on or off. The caller has asked for the fingerprint first. */
  setEnabled: (enabled: boolean) => void
  unlock: () => void
  /** The app has left the screen. */
  left: () => void
  /** The app is back, or something is about to act as if it were. Returns `locked`. */
  returned: () => boolean
}

/** When the app left the screen, or null while it is on it. */
let leftAt: number | null = null

const enabledAtStart = load()

export const useAppLock = create<AppLockState>((set, get) => ({
  enabled: enabledAtStart,
  locked: enabledAtStart,

  setEnabled: (enabled) => {
    storage.set(KEY, enabled)
    set(enabled ? { enabled } : { enabled, locked: false })
  },

  unlock: () => {
    // The PIN screen is another app's, so asking for it counted as leaving.
    leftAt = null
    set({ locked: false })
  },

  left: () => {
    leftAt = Date.now()
  },

  returned: () => {
    if (leftAt !== null) {
      const away = Date.now() - leftAt
      leftAt = null
      // Less than nothing: the clock was set back, so there is no telling.
      if (get().enabled && !get().locked && (away >= AWAY_MS || away < 0)) set({ locked: true })
    }
    return get().locked
  },
}))
