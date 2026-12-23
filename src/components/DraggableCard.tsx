import { useCallback, type ComponentType } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import type Reanimated from 'react-native-reanimated'
import Animated, {
  FadeInDown,
  FadeOutDown,
  measure,
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  type AnimatedRef,
  type SharedValue,
} from 'react-native-reanimated'
import * as Haptics from 'expo-haptics'

import type { FileEntry } from '../types'
import type { OpenRect } from '../ui/openTransition'
import { CARD, type Theme } from '../ui/theme'
import { Duration, Ease, Scale, Spring, useReducedMotion } from '../ui/motion'
import { edgePull, heldX, moveSlot, slotUnder, type Slots } from '../ui/dragEdge'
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
 *
 * ## Where a card stands
 *
 * Every card in a row is laid out at the same place, the row's start, and moved
 * to its slot by a transform. `strip.slots` says which slot each is in, on the
 * UI thread, and it is the only thing that does.
 *
 * It used to be the layout's job, with the drag as an offset on top. Letting go
 * then took two steps, dropping the offset and waiting for React to lay the row
 * out in its new order, and between them the card was seen to jump back to
 * where it came from before sliding to where it was put. Now letting go is one
 * spring from under the finger to the slot. The store is told afterwards, and
 * when its new order comes back every card is already standing in it.
 */

export const SLOT = CARD.width + CARD.gap

/** How long a card is held before it lifts. */
const HOLD_MS = 220
/** The most speed a card keeps when let go, in dp a second. */
const MAX_THROW = SLOT * 6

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
  /** The slot each card stands in: the group's order, and ahead of it while one is dragged. */
  slots: SharedValue<Slots>
  /** How wide the row's window is. */
  width: SharedValue<number>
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
  onReorder: (fileId: string, to: number) => void
  /** Lets the row disable its own scrolling while a drag is in flight. */
  onDragStateChange: (dragging: boolean) => void
  /** The row, so a card held at its edge can scroll it. */
  strip: DragStrip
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

  /** Where the card is drawn, from the start of the row. */
  const x = useSharedValue(index * SLOT)
  const lifted = useSharedValue(0)
  /** 1 once the lifted card has actually started to move — a drag, not a hold. */
  const moved = useSharedValue(0)
  /** 1 while a finger is dragging this card, which is then where the finger is and not at its slot. */
  const riding = useSharedValue(0)
  /** Where the card was picked up, and how far the finger has taken it since. */
  const homeX = useSharedValue(0)
  const travel = useSharedValue(0)
  /** Where on the screen the finger took hold. Not `translationX`, which starts again at the first move after the hold. */
  const grabX = useSharedValue(0)
  /**
   * How far the finger got before the hold became a drag. The card starts that
   * far behind it and closes the gap at once, rather than jumping it, or
   * trailing the finger for the whole drag.
   */
  const slack = useSharedValue(0)
  const stripLeft = useSharedValue(0)

  const lift = useCallback(() => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
    onDragStateChange(true)
  }, [onDragStateChange])

  /** The others have stepped aside: a tick for each place passed, as a list wheel gives. */
  const tick = useCallback(() => void Haptics.selectionAsync(), [])

  const drop = useCallback(
    (to: number, changed: boolean) => {
      onDragStateChange(false)
      if (changed) onReorder(fileId, to)
    },
    [fileId, onDragStateChange, onReorder],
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

  /*
   * One gesture for the hold and the drag.
   *
   * They were two, a long press and a pan that waited for it, and Android ends
   * a long press the moment the finger strays 10 dp. Hold and then move briskly
   * and both happened in one event: the hold was over, so the card went back
   * down and the row was free to scroll, while the drag began anyway.
   */
  const gesture = Gesture.Pan()
    .enabled(!selecting)
    // Moving before this is a scroll of the row: the gesture fails and lets it.
    .activateAfterLongPress(HOLD_MS)
    // A second finger puts the card back rather than throwing it to the middle.
    .maxPointers(1)
    .onStart((e) => {
      moved.value = 0
      travel.value = 0
      grabX.value = e.absoluteX
      // The one place a visible overshoot is wanted: the small bounce is what
      // communicates "picked up".
      lifted.value = withSpring(1, Spring.playful)
      runOnJS(lift)()
    })
    .onUpdate((e) => {
      const gone = e.absoluteX - grabX.value
      if (moved.value === 0) {
        // Lifted: a drag only once the finger has really moved.
        if (Math.abs(gone) <= HOLD_SLOP) return
        moved.value = 1
        slack.value = gone
        slack.value = withTiming(0, { duration: Duration.instant, easing: Ease.enter })
        // Where it is, not where its slot is: it may still be settling from the last drop.
        homeX.value = x.value
        strip.start.value = strip.offset.value
        strip.scrolled.value = 0
        riding.value = 1
        stripLeft.value = measure(strip.ref)?.pageX ?? 0
      }
      // X only. Vertical movement is deliberately ignored so the drag cannot
      // wander toward another group.
      travel.value = gone
      strip.pull.value = strip.width.value > 0 ? edgePull(e.absoluteX, stripLeft.value, strip.width.value) : 0
    })
    .onEnd((e, released) => {
      lifted.value = withSpring(0, Spring.snappy)
      strip.pull.value = 0
      if (moved.value === 0) {
        // Held, and never dragged. Straying up or down is a change of mind, not a hold.
        runOnJS(endHold)(released && Math.abs(e.translationY) <= HOLD_SLOP)
        return
      }
      riding.value = 0
      // Taken away mid-drag, by a call or the system: everything goes back.
      if (!released) strip.slots.value = moveSlot(strip.slots.value, fileId, index)
      const to = strip.slots.value[fileId] ?? index
      // Carrying on at the finger's speed, but not a flick's: that would overshoot by whole cards.
      const speed = released ? Math.max(-MAX_THROW, Math.min(MAX_THROW, e.velocityX)) : 0
      x.value = withSpring(to * SLOT, { ...Spring.smooth, velocity: speed })
      runOnJS(drop)(to, to !== index)
    })

  /*
   * The held card: under the finger, and carried along when the row scrolls
   * beneath it. The slot it is over moves the others.
   */
  useAnimatedReaction(
    () => (riding.value === 1 ? homeX.value + travel.value - slack.value + strip.scrolled.value : null),
    (at) => {
      if (at === null) return
      x.value = heldX(at, (count - 1) * SLOT)
      const last = strip.slots.value[fileId]
      if (last === undefined) return
      const to = slotUnder(at, SLOT, last, count)
      if (to === last) return
      strip.slots.value = moveSlot(strip.slots.value, fileId, to)
      runOnJS(tick)()
    },
  )

  /*
   * Every other card: to its slot, whatever moved it — a card dragged past, a
   * file removed, the group sorted. A card that would only move out of sight
   * goes there at once, so a long row costs what is on screen and no more.
   */
  useAnimatedReaction(
    () => strip.slots.value[fileId],
    (slot, before) => {
      if (slot === undefined || slot === before || riding.value === 1) return
      const to = slot * SLOT
      // Just mounted, and already there.
      if (before === null && to === x.value) return
      const left = strip.offset.value - SLOT
      const right = strip.offset.value + strip.width.value
      const seen = (at: number) => at > left && at < right
      x.value = seen(x.value) || seen(to) ? withSpring(to, Spring.smooth) : to
    },
  )

  const seat = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }],
    /*
     * In front of the cards it passes. On this view because only cards that are
     * siblings can be ordered; on the one inside, where it was, it did nothing
     * and the card slid under its neighbours. Elevation and not `zIndex`, which
     * would take the view out of the row and put it back, mid-touch.
     */
    elevation: lifted.value > 0.01 ? 8 : 0,
  }))

  const style = useAnimatedStyle(() => ({ transform: [{ scale: 1 + lifted.value * (Scale.lift - 1) }] }))
  const shadow = useAnimatedStyle(() => ({ opacity: lifted.value }))

  /*
   * A delay is not an animation, so `ReducedMotionConfig` does not remove it.
   * Left alone, "Remove animations" would turn the stagger into dead time
   * before each card simply appeared — strictly worse than no stagger.
   */
  const reduced = useReducedMotion()

  return (
    <GestureDetector gesture={gesture}>
      {/*
        Three views, deliberately: where the card stands, how it arrives and
        leaves, and how it lifts. An entering animation drives its own view's
        `transform`, so on the same view as either of the others it would
        overwrite it.
      */}
      <Animated.View style={[styles.seat, seat]}>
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
        >
          <Animated.View style={style}>
            {/*
              The cover's shape, so the shadow is the card's and not its title's.
              Made again when the look changes that shape: given a new one in
              place, Android stopped drawing the shadow (seen going from Folio to
              Classic, until the app was restarted).
            */}
            <Animated.View
              key={kit.selectFrame.height === undefined ? 'card' : 'cover'}
              pointerEvents="none"
              style={[styles.outline, styles.shadow, kit.selectFrame, shadow]}
            />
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
                  styles.outline,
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
      </Animated.View>
    </GestureDetector>
  )
}

const styles = StyleSheet.create({
  // Takes no room, so every card in the row starts from the same place while the
  // row is still as tall as its tallest card (GroupRow's `deck` is the width).
  seat: { width: SLOT, marginRight: -SLOT },
  outline: { position: 'absolute', top: 0, left: 0, width: CARD.width, bottom: 0, borderRadius: 12 },
  selectFrame: { borderWidth: 3 },
  // Android draws `elevation` as a shadow only under a view with a background, which the card's has not.
  shadow: { boxShadow: '0px 8px 20px rgba(0,0,0,0.26)' },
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
