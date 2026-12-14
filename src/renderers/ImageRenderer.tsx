import { useCallback, useEffect } from 'react'
import { StyleSheet, useWindowDimensions } from 'react-native'
import { Image } from 'expo-image'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated'

import { fileUri } from '../storage/paths'
import { Spring } from '../ui/motion'
import { getPan, getZoom, setPan, setZoom } from '../store/scroll'
import type { RendererProps } from './types'

const MAX_SCALE = 5
const MIN_SCALE = 1

/**
 * Images: pinch to zoom, drag to pan while zoomed, double-tap to toggle.
 *
 * Zoom state is reported upward so the pager can lock horizontal paging — while
 * zoomed in, a horizontal drag must pan the image, not change file.
 */
/** How far a finger may move and still be part of a double-tap, in points. */
const DOUBLE_TAP_SLOP = 12

export function ImageRenderer({ file, active, onScaleChange }: RendererProps) {
  const { width, height } = useWindowDimensions()

  const scale = useSharedValue(1)
  const savedScale = useSharedValue(1)
  const tx = useSharedValue(0)
  const ty = useSharedValue(0)
  const savedTx = useSharedValue(0)
  const savedTy = useSharedValue(0)

  // Restore the remembered zoom for this file, and where it was panned to
  // (AUDIT5 D9), clamped to this window, which may not be the one it was left in.
  useEffect(() => {
    const remembered = getZoom(file.id)
    const pan = getPan(file.id)
    scale.value = remembered
    savedScale.value = remembered
    const maxX = Math.max(0, (width * remembered - width) / 2)
    const maxY = Math.max(0, (height * remembered - height) / 2)
    tx.value = remembered > 1 ? Math.min(maxX, Math.max(-maxX, pan.x * width)) : 0
    ty.value = remembered > 1 ? Math.min(maxY, Math.max(-maxY, pan.y * height)) : 0
    onScaleChange?.(remembered)
    // Once per file: a rotation re-clamps through `clampPan`, not a restore.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.id, scale, savedScale, onScaleChange])

  const persistView = useCallback(
    (s: number, x: number, y: number) => {
      setZoom(file.id, s)
      setPan(file.id, s > 1 ? x / width : 0, s > 1 ? y / height : 0)
      onScaleChange?.(s)
    },
    [file.id, onScaleChange, width, height],
  )

  /** Keeps the image from being dragged entirely off screen. */
  const clampPan = useCallback(
    (s: number) => {
      'worklet'
      const maxX = Math.max(0, (width * s - width) / 2)
      const maxY = Math.max(0, (height * s - height) / 2)
      tx.value = Math.min(maxX, Math.max(-maxX, tx.value))
      ty.value = Math.min(maxY, Math.max(-maxY, ty.value))
    },
    [width, height, tx, ty],
  )

  /*
   * Zoom about a point (AUDIT5 D9).
   *
   * The transform is translate, then scale about the centre. Keeping the
   * content under a point `f` fixed while the scale goes from `s0` to `s1`
   * means the new translation is `fc - (s1 / s0) * (fc - t0)`, where `fc` is
   * `f` measured from the centre. Pinch used to zoom about the centre and
   * double-tap always zoomed the middle, so whatever you aimed at slid away.
   */
  const focusX = useSharedValue(0)
  const focusY = useSharedValue(0)

  const pinch = Gesture.Pinch()
    .onStart((e) => {
      savedScale.value = scale.value
      savedTx.value = tx.value
      savedTy.value = ty.value
      focusX.value = e.focalX - width / 2
      focusY.value = e.focalY - height / 2
    })
    .onUpdate((e) => {
      const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, savedScale.value * e.scale))
      const ratio = next / savedScale.value
      scale.value = next
      tx.value = focusX.value - ratio * (focusX.value - savedTx.value)
      ty.value = focusY.value - ratio * (focusY.value - savedTy.value)
      clampPan(next)
    })
    .onEnd(() => {
      savedScale.value = scale.value
      clampPan(scale.value)
      runOnJS(persistView)(scale.value, tx.value, ty.value)
    })

  /**
   * Pan, only while zoomed, decided before it can win the touch (AUDIT5 B1).
   *
   * It was always enabled and returned early in `onUpdate` at scale 1, which
   * is the pattern CLAUDE.md §5.2 forbids: by `onUpdate` the gesture has
   * already taken the touch, at a shorter distance than the pager's 24pt, so
   * swiping from one image to the next most likely never reached the pager.
   * Manual activation asks the question first: zoomed, it pans; not zoomed,
   * it fails and the pager has the swipe.
   */
  const pan = Gesture.Pan()
    .averageTouches(true)
    .manualActivation(true)
    .onTouchesMove((_e, state) => {
      if (scale.value > 1.01) state.activate()
      else state.fail()
    })
    .onBegin(() => {
      savedTx.value = tx.value
      savedTy.value = ty.value
    })
    .onUpdate((e) => {
      // Clamp live rather than only on release, so the image cannot be dragged
      // into empty space and then snap back.
      const s = scale.value
      const maxX = Math.max(0, (width * s - width) / 2)
      const maxY = Math.max(0, (height * s - height) / 2)
      tx.value = Math.min(maxX, Math.max(-maxX, savedTx.value + e.translationX))
      ty.value = Math.min(maxY, Math.max(-maxY, savedTy.value + e.translationY))
    })
    .onEnd(() => {
      clampPan(scale.value)
      runOnJS(persistView)(scale.value, tx.value, ty.value)
    })

  /*
   * A movement limit is what lets a zoomed image pan. The pan below waits for
   * this to fail (`Gesture.Exclusive`), and on Android a Tap's distance limit
   * defaults to "ignore": a drag never failed it, so the pan sat waiting out
   * the tap's timeout and a quick drag did nothing (reported on a device).
   * Past 12pt it is a drag, not a tap, and the pan takes over at once.
   */
  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .maxDistance(DOUBLE_TAP_SLOP)
    .onEnd((e) => {
      const from = scale.value
      const next = from > 1.05 ? 1 : 2.5
      // Springs, because double-tap-to-zoom is a spring everywhere it feels
      // right (iOS Photos included). Critically damped rather than the usual
      // 0.85 default: overshooting past scale 1 on a zoom-out would expose
      // background beyond the image edge, so here the damping is correctness
      // rather than taste.
      let nextX = 0
      let nextY = 0
      if (next > 1) {
        // Zoom into the point tapped, clamped to the image's edges.
        const fx = e.x - width / 2
        const fy = e.y - height / 2
        const maxX = Math.max(0, (width * next - width) / 2)
        const maxY = Math.max(0, (height * next - height) / 2)
        nextX = Math.min(maxX, Math.max(-maxX, fx - (next / from) * (fx - tx.value)))
        nextY = Math.min(maxY, Math.max(-maxY, fy - (next / from) * (fy - ty.value)))
      }
      scale.value = withSpring(next, Spring.smooth)
      tx.value = withSpring(nextX, Spring.smooth)
      ty.value = withSpring(nextY, Spring.smooth)
      savedScale.value = next
      runOnJS(persistView)(next, nextX, nextY)
    })

  // Pinch and pan run together; the double-tap only wins if no drag started.
  const gesture = Gesture.Simultaneous(pinch, Gesture.Exclusive(doubleTap, pan))

  const style = useAnimatedStyle(() => ({
    transform: [{ translateX: tx.value }, { translateY: ty.value }, { scale: scale.value }],
  }))

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View style={styles.fill}>
        <Animated.View style={[styles.fill, style]}>
          <Image
            source={{ uri: fileUri(file.storedName) }}
            style={styles.fill}
            contentFit="contain"
            recyclingKey={file.id}
            // Only the active file is mounted (see HorizontalPager); this still
            // matters during the brief overlap while a swipe hands over.
            priority={active ? 'high' : 'low'}
            transition={120}
          />
        </Animated.View>
      </Animated.View>
    </GestureDetector>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1, width: '100%', height: '100%' },
})
