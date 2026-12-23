import { useCallback, useEffect, useState } from 'react'
import { Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native'
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated'

import { useKit } from '../looks/kit'
import type { Theme } from '../ui/theme'
import { Glass } from '../ui/Glass'
import type { IconName } from '../looks/Icon'
import { GlyphIcon } from './GlyphIcon'
import { Toggle } from './Toggle'
import { Spring, Timing, useReducedMotion } from '../ui/motion'

/**
 * A small card of choices that drops from the control that opened it.
 *
 * The overflow-menu shape, as opposed to `ActionSheet`'s bottom sheet. Both
 * exist on purpose: a sheet is right when the list is long or the choice is the
 * task (switching file, switching group), and a popover is right when the list
 * is short and secondary — the three tools the reader's top bar used to spend
 * three buttons on.
 *
 * ## Why this is a `Modal`
 *
 * The same reason `SheetShell` is one, and it is worth restating because a
 * popover looks like something that could be rendered in-tree. It cannot:
 * `@gorhom/bottom-sheet` was evaluated and rejected here for having **no
 * back-button handling**, since an in-tree portal is not a native window and
 * Android's back gesture flows straight past it. `Modal` gets it right through
 * `onRequestClose`. An in-tree popover would reintroduce exactly that bug.
 *
 * ## The part that is easy to get wrong
 *
 * `Modal` only mounts its children while `visible` is true, so driving it from
 * the caller's prop directly would play the entrance and then vanish instantly
 * on close. The mount is decoupled: `mounted` stays true until the exit
 * animation reports completion, and `animationType="none"` keeps RN's own fade
 * from fighting the scale.
 */

export interface MenuItem {
  key: string
  /** A single glyph, aligned in its own column so the labels line up. */
  glyph: string
  /** The SVG icon drawn in its place once the icon set has loaded (`GlyphIcon`). */
  icon?: IconName
  label: string
  /** An on/off setting's current value, drawn as a switch at the end of the row. */
  toggle?: boolean
  onPress: () => void
}

interface Props {
  visible: boolean
  items: MenuItem[]
  theme: Theme
  /** Distance from the top of the window to the card's top edge. */
  top: number
  /** Distance from the right of the window, so the card lines up under its button. */
  right: number
  onClose: () => void
}

/** One row: icon, label, and the switch on the right, as in `ActionSheet` (AUDIT7 U2). */
function Item({ item, theme, first, onClose }: { item: MenuItem; theme: Theme; first: boolean; onClose: () => void }) {
  const { fonts, kit } = useKit()
  return (
    <Pressable
      onPress={() => {
        /*
         * Close first, act on the next frame.
         *
         * Every item here opens either a sheet or the search bar, and both are
         * `Modal`s. Dismissing one Android Modal and presenting another in the
         * same frame flickers, so this hands the close a frame to start on —
         * the same ordering `ActionSheet`'s rows use, for the same reason.
         */
        onClose()
        requestAnimationFrame(item.onPress)
      }}
      android_ripple={{ color: kit.press(theme) }}
      accessibilityRole={item.toggle === undefined ? 'menuitem' : 'switch'}
      accessibilityState={item.toggle === undefined ? undefined : { checked: item.toggle }}
      style={[styles.item, !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: kit.rule(theme) }]}
    >
      {item.icon ? (
        <GlyphIcon name={item.icon} glyph={item.glyph} color={theme.fg} size={20} glyphStyle={styles.glyphFallback} />
      ) : (
        <Text style={[styles.glyph, { color: theme.fg }]}>{item.glyph}</Text>
      )}
      <Text numberOfLines={2} style={[styles.label, { color: theme.fg }, fonts.body]}>
        {item.label}
      </Text>
      {item.toggle !== undefined ? <Toggle on={item.toggle} theme={theme} /> : null}
    </Pressable>
  )
}

export function PopoverMenu({ visible, items, theme, top, right, onClose }: Props) {
  const reduced = useReducedMotion()
  const { width, height } = useWindowDimensions()
  const { kit } = useKit()
  const surface = kit.menu(theme)
  const float = kit.float(theme)
  // A thin band separates the reading switches from the tools.
  const firstToggle = items.findIndex((i) => i.toggle !== undefined)

  /** Keeps the Modal mounted through the exit animation. */
  const [mounted, setMounted] = useState(visible)
  const t = useSharedValue(visible ? 1 : 0)

  const unmount = useCallback(() => setMounted(false), [])

  useEffect(() => {
    if (visible) {
      setMounted(true)
      t.value = withSpring(1, Spring.snappy)
      return
    }

    // Reduced motion: no exit to wait for, and an animation callback is not
    // guaranteed to arrive when the animation was skipped.
    if (reduced) {
      t.value = 0
      setMounted(false)
      return
    }

    // A timing, not a spring: the unmount has to happen at a knowable moment.
    // `finished` is false when a reopen interrupts, in which case the branch
    // above has already remounted and unmounting here would close it again.
    t.value = withTiming(0, Timing.exit, (finished) => {
      if (finished) runOnJS(unmount)()
    })
    // Deliberately not depending on `mounted`: it changes as a *result* of this
    // effect, and re-running on that would restart the exit on a closed menu.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, reduced, t, unmount])

  /*
   * Grows out of its own top-right corner, which is where the button is.
   *
   * `transformOrigin` is what makes this read as *dropping from* the control
   * rather than as a card inflating in place; without it a scale expands about
   * the centre and the connection to the button is lost. The small downward
   * travel on top of it is what sells the drop.
   */
  const card = useAnimatedStyle(() => ({
    opacity: t.value,
    transform: [{ scale: 0.92 + 0.08 * t.value }, { translateY: (1 - t.value) * -8 }],
  }))

  if (!mounted) return null

  return (
    <Modal
      visible={mounted}
      transparent
      // Must be "none": RN's own transition would run against the scale above.
      animationType="none"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      {/*
        No dim behind the card, deliberately. A popover is a lightweight,
        cancel-by-looking-away control, and darkening the document behind it
        would give it the weight of a sheet — which is the weight this exists to
        avoid. The backdrop is invisible and exists only to catch the tap.
      */}
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Dismiss" />

      <Animated.View
        accessibilityViewIsModal
        accessibilityRole="menu"
        style={[
          styles.card,
          float,
          { top, right, width: Math.min(WIDTH, width - 2 * right), maxHeight: height - top - EDGE, backgroundColor: surface.glass ? undefined : surface.fill },
          reduced ? undefined : card,
        ]}
      >
        {surface.glass ? (
          <Glass
            style={StyleSheet.absoluteFill}
            dark={theme.dark}
            tint={surface.glass}
            edge={{ borderRadius: float.borderRadius }}
            screenAt={{ top: -top, right: -right }}
          />
        ) : null}
        {/* Scrolls when it must: on its side, a phone is shorter than the menu. */}
        <ScrollView bounces={false} style={styles.list}>
        {items.map((item, i) => (
          <View key={item.key}>
            {i === firstToggle && i > 0 ? <View style={[styles.band, { backgroundColor: kit.press(theme) }]} /> : null}
            <Item item={item} theme={theme} first={i === 0 || i === firstToggle} onClose={onClose} />
          </View>
        ))}
        </ScrollView>
      </Animated.View>
    </Modal>
  )
}

/** Fits "Tap edges to turn pages" beside its switch; 280 cut it short. */
const WIDTH = 320
/** Kept clear below the menu. */
const EDGE = 24

const styles = StyleSheet.create({
  list: { flexGrow: 0 },
  card: {
    position: 'absolute',
    overflow: 'hidden',
    transformOrigin: 'top right',
  },
  item: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 48, paddingVertical: 4, paddingHorizontal: 16 },
  /* A fixed-width column so the labels align even though the glyphs do not
     share a width — "Aa" is far wider than the magnifier. */
  glyph: { width: 20, fontSize: 15, fontWeight: '600', textAlign: 'center' },
  // Inside GlyphIcon's 20 × 20 box, which already fixes the column width.
  glyphFallback: { fontSize: 15, fontWeight: '600' },
  label: { flex: 1, fontSize: 16 },
  band: { height: 8 },
})
