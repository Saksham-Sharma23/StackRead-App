import { useCallback, type ComponentType } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import type Reanimated from 'react-native-reanimated'
import Animated, {
  FadeInDown,
  FadeOutDown,
  measure,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  type AnimatedRef,
  type SharedValue,
} from 'react-native-reanimated'
import * as Haptics from 'expo-haptics'

import type { FileEntry } from '../types'
import type { OpenRect } from '../ui/openTransition'
import { CARD, type Theme } from '../ui/theme'
import { Duration, Ease, Scale, Spring, layoutTransition, useReducedMotion } from '../ui/motion'
import { edgePull, landingSlot } from '../ui/dragEdge'
import { FileCard } from './FileCard'
import type { LookCardProps } from '../looks/skin'
import { useSelection } from '../store/selection'
import { useKit } from '../looks/kit'

/**
 * A card that can be long-pressed and dragged to reorder — **within its own row
 * only**.
 *
 * Group isolation is enforced geometrically here: the drag translates on X and
 * the landing slot is clamped to `[0, count-1]` of this group. Vertical finger
 * movement is simply ignored, so a card can never be dragged into another row
 * even if the finger leaves it. Cross-group moves exist solely behind the card's
 * 3-dot menu, which makes them always deliberate.
 */

const SLOT = CARD.width + CARD.gap

/**
 * How far a lifted card's finger may wander and still count as holding still.
 *
 * Press-and-hold, then release, shows the card's preview; press-and-hold, then
 * move, drags it. A finger is never perfectly still, so the drag only starts
 * past this — about the touch slop Android itself uses for a scroll.
 */
const HOLD_SLOP = 8

/** The row a card is dragged in, as the card sees it (GroupRow owns it). */
export interface DragStrip {
  ref: AnimatedRef<Reanimated.ScrollView>
  /** Where the row is scrolled to. */
  offset: SharedValue<number>
  /** Where it was when the card was picked up. */
  start: SharedValue<number>
  /** How hard a card at the edge is pulling: -1 to 1, 0 when none is. */
  pull: SharedValue<number>
  /** How far the row has scrolled under the card since it was picked up. */
  scrolled: SharedValue<number>
}

interface Props {
  /** The card's file, by id — the entry is subscribed by `FileCard` itself. */
  fileId: string
  index: number
  count: number
  theme: Theme
  onOpen: (file: FileEntry, rect?: OpenRect) => void
  onMenu: (file: FileEntry) => void
  onReorder: (from: number, to: number) => void
  /** Lets the row disable its own scrolling while a drag is in flight. */
  onDragStateChange: (dragging: boolean) => void
  /** The row, so a card held at its edge can scroll it. */
  strip: DragStrip
  /** False in long rows, where per-card layout bookkeeping costs more than it shows. */
  animateLayout?: boolean
  /**
   * The look's card; FileCard when it has none. A look's card keeps FileCard's
   * slot width, which `SLOT` above depends on.
   */
  Card?: ComponentType<LookCardProps>
  /** A long press released without dragging: show this file's preview. */
  onPreview?: (fileId: string) => void
}

export function DraggableCard({
  fileId,
  index,
  count,
  theme,
  onOpen,
  onMenu,
  onReorder,
  onDragStateChange,
  strip,
  animateLayout = true,
  Card,
  onPreview,
}: Props) {
  /*
   * Selection mode (AUDIT5 D1). Booleans, so each card re-renders only when
   * the mode flips or its own membership does (CLAUDE.md §5.1). While
   * selecting, a long press neither lifts nor previews: taps are the whole
   * interaction, and a drag mid-selection would reorder by accident.
   */
  const selecting = useSelection((s) => s.active)
  const { fonts, kit } = useKit()
  const selected = useSelection((s) => s.ids.has(fileId))

  const offsetX = useSharedValue(0)
  const lifted = useSharedValue(0)
  /** 1 once the lifted card has actually started to move — a drag, not a hold. */
  const moved = useSharedValue(0)
  /**
   * 1 while a finger is dragging this card, so only this card follows the row's
   * scroll. Not `moved`, which outlives the drag for `longPress` to read.
   */
  const riding = useSharedValue(0)
  const stripLeft = useSharedValue(0)
  const stripWidth = useSharedValue(0)
  /** Where the finger went down, so the drag can wait out `HOLD_SLOP`. */
  const downX = useSharedValue(0)

  const begin = useCallback(() => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
    onDragStateChange(true)
  }, [onDragStateChange])

  const finish = useCallback(
    (from: number, to: number) => {
      onDragStateChange(false)
      if (from !== to) {
        void Haptics.selectionAsync()
        onReorder(from, to)
      }
    },
    [onDragStateChange, onReorder],
  )

  /*
   * A hold that ended without a drag. The row may scroll again, and — if the
   * finger was lifted rather than the touch cancelled — the preview opens.
   */
  const endHold = useCallback(
    (released: boolean) => {
      onDragStateChange(false)
      if (released) onPreview?.(fileId)
    },
    [fileId, onDragStateChange, onPreview],
  )

  const longPress = Gesture.LongPress()
    .enabled(!selecting)
    .minDuration(220)
    // The default 10pt tolerance stays: wider, and a slow scroll of the row
    // would lift a card part-way through it. It already exceeds HOLD_SLOP.
    .onStart(() => {
      moved.value = 0
      // The one place a visible overshoot is wanted: the small bounce is what
      // communicates "picked up".
      lifted.value = withSpring(1, Spring.playful)
      runOnJS(begin)()
    })
    .onFinalize((_e, success) => {
      /*
       * Lifted, and never dragged: a press-and-hold. The card goes back down
       * and the preview opens.
       *
       * Before this, nothing ended a hold that never moved — the card stayed
       * lifted and its row stayed unscrollable until it was touched again.
       */
      if (lifted.value > 0 && moved.value === 0) {
        lifted.value = withSpring(0, Spring.snappy)
        runOnJS(endHold)(success)
      }
    })

  const pan = Gesture.Pan()
    .enabled(!selecting)
    // Only meaningful once the long-press has lifted the card.
    .manualActivation(true)
    .onTouchesDown((e) => {
      downX.value = e.allTouches[0]?.absoluteX ?? 0
    })
    .onTouchesMove((e, state) => {
      // Moving before the lift is a scroll of the row, never a drag.
      if (lifted.value === 0) {
        state.fail()
        return
      }
      // Lifted: a drag only once the finger has really moved.
      const x = e.allTouches[0]?.absoluteX ?? downX.value
      if (Math.abs(x - downX.value) > HOLD_SLOP) state.activate()
    })
    .onStart(() => {
      moved.value = 1
      strip.start.value = strip.offset.value
      strip.scrolled.value = 0
      riding.value = 1
      const box = measure(strip.ref)
      stripLeft.value = box?.pageX ?? 0
      stripWidth.value = box?.width ?? 0
    })
    .onUpdate((e) => {
      // X only. Vertical movement is deliberately ignored so the drag cannot
      // wander toward another group.
      offsetX.value = e.translationX
      strip.pull.value = stripWidth.value > 0 ? edgePull(e.absoluteX, stripLeft.value, stripWidth.value) : 0
    })
    .onEnd(() => {
      // The row's own scrolling moved the card too.
      const travelled = offsetX.value + strip.scrolled.value
      const target = landingSlot(index, travelled, SLOT, count)
      riding.value = 0
      offsetX.value = travelled

      lifted.value = withSpring(0, Spring.snappy)

      if (target === index) {
        // Nothing moves in the list, so this card has to travel back itself.
        offsetX.value = withSpring(0, Spring.snappy)
      } else {
        // The reorder is about to change this card's slot, and `layout` below
        // will animate that move. Springing the offset back at the same time
        // would mean two systems animating one card's position — the result is
        // a double-animated wobble. Drop the offset instantly and let the
        // layout transition own the whole movement instead.
        offsetX.value = 0
      }

      runOnJS(finish)(index, target)
    })
    // However it ended, a cancelled touch included, the row stops.
    .onFinalize(() => {
      strip.pull.value = 0
    })

  const gesture = Gesture.Simultaneous(longPress, pan)

  const style = useAnimatedStyle(() => ({
    transform: [
      { translateX: offsetX.value + (riding.value ? strip.scrolled.value : 0) },
      { scale: 1 + lifted.value * (Scale.lift - 1) },
    ],
    zIndex: lifted.value > 0 ? 10 : 0,
    elevation: lifted.value > 0 ? 8 : 0,
    shadowOpacity: lifted.value * 0.3,
  }))

  /*
   * A delay is not an animation, so `ReducedMotionConfig` does not remove it.
   * Left alone, "Remove animations" would turn the stagger into dead time
   * before each card simply appeared — strictly worse than no stagger.
   */
  const reduced = useReducedMotion()

  return (
    <GestureDetector gesture={gesture}>
      {/*
        Two views, deliberately.

        A layout animation drives the view's `transform` itself, so putting the
        drag offset on the same view lets the two fight — Reanimated warns that
        the property "may be overwritten by a layout animation", and in practice
        a reorder would cancel the drag mid-flight. The outer view owns entering,
        exiting and layout; the inner one owns the gesture's transform.
      */}
      <Animated.View
        /*
         * Staggered by position, so importing five files reads as five files
         * arriving rather than one block appearing.
         *
         * Capped at six cards' worth: past that the tail of a long row would
         * still be animating in after the user has started scrolling, which
         * turns a flourish into a wait. Cards beyond the cap share the last
         * delay and arrive together, which is invisible — they are offscreen.
         *
         * `LayoutAnimationConfig skipEntering` in LibraryScreen suppresses all
         * of this on first render, so a cold start with a full library does not
         * replay the whole board.
         */
        entering={FadeInDown.duration(Duration.medium)
          .easing(Ease.enter)
          .delay(reduced ? 0 : Math.min(index, 6) * 40)}
        exiting={FadeOutDown.duration(Duration.fast).easing(Ease.exit)}
        // Closes the gap when a neighbour leaves, and carries this card to its
        // new slot after a reorder (see `onEnd` above).
        layout={animateLayout ? layoutTransition() : undefined}
      >
        <Animated.View style={[styles.wrap, style]}>
          {Card ? (
            <Card fileId={fileId} index={index} theme={theme} onOpen={onOpen} onMenu={onMenu} />
          ) : (
            <FileCard
              fileId={fileId}
              theme={theme}
              onOpen={onOpen}
              onMenu={onMenu}
            />
          )}
          {selecting && (
            // Drawn over whichever card the look supplies, so selection looks
            // the same in every look. Never takes the touch: the card's own
            // press is what toggles it.
            <View
              pointerEvents="none"
              style={[
                styles.selectFrame,
                { borderColor: selected ? theme.accent : 'transparent' },
                kit.selectFrame,
              ]}
            >
              <View
                style={[
                  styles.selectDot,
                  selected
                    ? { backgroundColor: theme.accent, borderColor: theme.accent }
                    : { backgroundColor: theme.overlay, borderColor: '#fff' },
                ]}
              >
                {selected && <Text style={[styles.selectCheck, { color: theme.onAccent }, fonts.strong]}>✓</Text>}
              </View>
            </View>
          )}
        </Animated.View>
      </Animated.View>
    </GestureDetector>
  )
}

const styles = StyleSheet.create({
  wrap: { shadowColor: '#000', shadowRadius: 10, shadowOffset: { width: 0, height: 4 } },
  selectFrame: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, borderWidth: 3, borderRadius: 12 },
  selectDot: {
    position: 'absolute',
    top: 6,
    left: 6,
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selectCheck: { fontSize: 14 },
})
