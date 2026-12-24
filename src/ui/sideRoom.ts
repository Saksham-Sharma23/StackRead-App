import { useSafeAreaInsets } from 'react-native-safe-area-context'

/**
 * Side padding that keeps controls clear of the phone's own buttons.
 *
 * Turned sideways, a phone with navigation buttons moves them to a side of the
 * screen, over whatever the app draws there, and takes every touch on them: the
 * reader's ⋯ button was under them (AUDIT7 P20). Upright both sides are 0, so
 * this is only the padding the bar had.
 *
 * For what has to be seen or touched. A bar's own background still runs to the
 * edge, which is why this is padding and not a margin.
 */
export function useSideRoom(base: number): { paddingLeft: number; paddingRight: number } {
  const { left, right } = useSafeAreaInsets()
  return { paddingLeft: base + left, paddingRight: base + right }
}
