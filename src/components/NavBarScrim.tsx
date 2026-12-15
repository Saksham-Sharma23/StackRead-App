import { StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import type { Theme } from '../ui/theme'

/**
 * The frosted strip behind the Android navigation bar.
 *
 * The app runs edge-to-edge — `edgeToEdgeEnabled=true`, both system bars
 * transparent — so the board scrolls underneath the navigation bar. Left alone
 * that means file cards and text pass behind the bar's own glyphs and become
 * unreadable exactly where the eye expects a boundary.
 *
 * ## Why a stack of alphas rather than a real blur
 *
 * `expo-blur` is in the build now (Folio's glass, ui/Glass.tsx) and is still
 * not used here. This strip is on screen all the time, in every look, over a
 * scrolling list: a live blur would be a per-frame capture of the board for
 * the life of the session, and it would sit inside the very target it blurs.
 * Against a near-black board the visible difference is very small, and the
 * cost is not.
 *
 * A gradient would be the next answer, and `expo-linear-gradient` is also not a
 * dependency. Four absolutely-positioned bands of increasing alpha give the same
 * read at the size this is drawn — a strip roughly 48dp tall — for the price of
 * four views that never re-render.
 *
 * ## Why it is not in the reader
 *
 * The reader's own bottom bar already spans full width and pads by
 * `insets.bottom`, and in immersive mode the navigation bar is hidden outright.
 * A scrim there would contradict the one rule the reader has: tap, and the
 * document owns the screen.
 */
export function NavBarScrim({ theme, edge = 'bottom' }: { theme: Theme; edge?: 'top' | 'bottom' }) {
  const insets = useSafeAreaInsets()
  const inset = edge === 'top' ? insets.top : insets.bottom

  /*
   * Nothing to draw when the system reports no inset.
   *
   * Gesture navigation on some devices, and immersive mode everywhere, collapse
   * this to zero — and a zero-height strip is still a view the compositor walks.
   * Returning null keeps the hierarchy honest about whether the strip exists.
   */
  if (inset <= 0) return null

  /*
   * `edge="top"` is the same strip mirrored behind the status bar: the board
   * scrolls under it too, and without one the clock and icons sat on top of
   * card titles (seen on a device, 2026-12-15). Opaque at the screen edge,
   * clear toward the content, so the bands run in the other order.
   */
  const bands = edge === 'top' ? [...theme.navScrim].reverse() : theme.navScrim
  const line = <View style={[styles.edge, { backgroundColor: theme.navScrimEdge }]} />

  return (
    <View
      pointerEvents="none"
      style={[styles.root, edge === 'top' ? styles.top : styles.bottom, { height: inset }]}
      // Decorative: it must never be announced, and it must never take a touch.
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {edge === 'bottom' ? line : null}
      {bands.map((color, i) => (
        // Equal-height bands, keyed by position because the ramp is fixed at
        // four stops and never reorders.
        <View key={i} style={[styles.band, { backgroundColor: color }]} />
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  root: { position: 'absolute', left: 0, right: 0 },
  top: { top: 0 },
  bottom: { bottom: 0 },
  edge: { height: StyleSheet.hairlineWidth },
  /* `flex: 1` so the four bands divide whatever the inset turns out to be —
     it differs between 3-button and gesture navigation, and between
     orientations, so no band can carry a fixed height. */
  band: { flex: 1 },
})
