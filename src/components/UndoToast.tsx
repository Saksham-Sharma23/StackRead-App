import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Animated, { FadeInDown, FadeOutDown } from 'react-native-reanimated'

import { usePendingRemoval } from '../store/pendingRemoval'
import { useUndoNotice } from '../store/undoNotice'
import { titleOf } from '../looks/text'
import type { Theme } from '../ui/theme'
import { Duration, Ease, layoutTransition } from '../ui/motion'
import { useKit } from '../looks/kit'

/**
 * Undo for a removal inside its 5-second window, and for the other changes that
 * offer one (`store/undoNotice`).
 *
 * Several can be on offer at once, so these stack — each with its own timer,
 * exactly as on desktop.
 */

/** Gap between the lowest toast and whatever is below it. */
const TOAST_GAP = 18
const TOAST_H = 52
/** Row pitch: a toast and the gap above it. */
const TOAST_PITCH = TOAST_H + 10

function Toast({
  label,
  onUndo,
  theme,
  index,
  bottomInset,
}: {
  label: string
  onUndo: () => void
  theme: Theme
  index: number
  bottomInset: number
}) {
  const { fonts, kit } = useKit()

  return (
    <Animated.View
      entering={FadeInDown.duration(Duration.fast).easing(Ease.enter)}
      exiting={FadeOutDown.duration(Duration.fast).easing(Ease.exit)}
      // Toasts stack by index, so undoing the first one moves the rest. Without
      // this they would teleport into their new slots while the first fades.
      layout={layoutTransition()}
      accessibilityLiveRegion="polite"
      style={[
        // Floats like the look's other bars: its surface, its corners.
        kit.float(theme),
        styles.toast,
        {
          /*
           * The safe-area inset is not optional here.
           *
           * The app runs edge-to-edge with both system bars transparent, so the
           * parent `absoluteFill` spans the whole window — `bottom: 18` put the
           * toast *underneath* the 3-button navigation bar, with UNDO half
           * unreachable. Every other bottom-anchored surface in the app already
           * pads by this; this was the one that did not.
           *
           * It matters more here than anywhere else because the undo window is
           * five seconds: a target that has to be fought for is a target that
           * expires.
           */
          bottom: bottomInset + TOAST_GAP + index * TOAST_PITCH,
        },
      ]}
    >
      <Text numberOfLines={1} style={[styles.text, { color: theme.fg }, fonts.medium]}>
        {label}
      </Text>
      <Pressable onPress={onUndo} accessibilityRole="button" accessibilityLabel={`Undo: ${label}`} style={styles.undo}>
        <Text style={[styles.action, { color: theme.accent }, fonts.strong]}>Undo</Text>
      </Pressable>
    </Animated.View>
  )
}

export function UndoToasts({ theme }: { theme: Theme }) {
  const pending = usePendingRemoval((s) => s.pending)
  const undoRemoval = usePendingRemoval((s) => s.undo)
  const notices = useUndoNotice((s) => s.notices)
  const undoNotice = useUndoNotice((s) => s.undo)
  // Read once here rather than per toast: the whole stack shares one inset, and
  // a hook per row would recompute it for every pending removal.
  const insets = useSafeAreaInsets()
  if (!pending.length && !notices.length) return null

  /*
   * One toast per *action*, not per file.
   *
   * Deleting a group queues every file in it, and a stack of twelve toasts is
   * not an undo affordance. Batched removals carry a shared `batchId` and their
   * label on the first item; undoing any member restores the whole batch, so
   * rendering just that first item is enough to drive it.
   */
  const toasts = pending.filter(
    (p, i) => !p.batchId || pending.findIndex((q) => q.batchId === p.batchId) === i,
  )

  return (
    <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { left: insets.left, right: insets.right }]}>
      {toasts.map((p, i) => (
        <Toast
          key={p.batchId ?? p.entry.id}
          label={p.batchLabel ?? `Removed “${titleOf(p.entry)}”`}
          onUndo={() => undoRemoval(p.entry.id)}
          theme={theme}
          index={i}
          bottomInset={insets.bottom}
        />
      ))}
      {notices.map((n, i) => (
        <Toast
          key={n.id}
          label={n.label}
          onUndo={() => undoNotice(n.id)}
          theme={theme}
          index={toasts.length + i}
          bottomInset={insets.bottom}
        />
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  toast: {
    position: 'absolute',
    left: 12,
    right: 12,
    minHeight: TOAST_H,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 20,
    paddingRight: 6,
  },
  text: { flex: 1, fontSize: 14 },
  // The full height of the toast: a target that expires must be easy to hit.
  undo: { minHeight: 48, minWidth: 64, alignItems: 'center', justifyContent: 'center' },
  action: { fontSize: 15 },
})
