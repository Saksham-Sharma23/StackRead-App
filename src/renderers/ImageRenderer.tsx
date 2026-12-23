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
import { getPan, getZoom, setPan, setProgress, setZoom } from '../store/scroll'
import { usePageNav } from '../store/pageNav'
import { useReaderTap } from '../store/readerTap'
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
  /** The image's own pixel size once it has loaded; 0 until then. */
  const imgW = useSharedValue(0)
  const imgH = useSharedValue(0)

  /**
   * How far the image may move at scale `s`: half of how far its *displayed*
   * size exceeds the window (AUDIT6 A8). `contain` letterboxes it, and limits
   * taken from the window let a zoomed portrait photo be dragged out into its
   * empty side bands. The window stands in until the image has loaded.
   */
  const maxPan = (s: number) => {
    'worklet'
    let w = width
    let h = height
    if (imgW.value > 0 && imgH.value > 0) {
      const fit = Math.min(width / imgW.value, height / imgH.value)
      w = imgW.value * fit
      h = imgH.value * fit
    }
    return { x: Math.max(0, (w * s - width) / 2), y: Math.max(0, (h * s - height) / 2) }
  }

  // Restore the remembered zoom for this file, and where it was panned to
  // (AUDIT5 D9), clamped to this window, which may not be the one it was left in.
  useEffect(() => {
    const remembered = getZoom(file.id)
    const pan = getPan(file.id)
    scale.value = remembered
    savedScale.value = remembered
    const max = maxPan(remembered)
    tx.value = remembered > 1 ? Math.min(max.x, Math.max(-max.x, pan.x * width)) : 0
    ty.value = remembered > 1 ? Math.min(max.y, Math.max(-max.y, pan.y * height)) : 0
    onScaleChange?.(remembered)
    // Once per file: a rotation or the image loading re-clamps (below), not a restore.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.id, scale, savedScale, onScaleChange])

  /*
   * An image is one page, and reports it like any document (AUDIT6 A2). The
   * reader keys its chrome auto-hide on a reported position, so without this
   * the bars never hid on an image; and the card showed "New" forever, since
   * nothing set its progress. Progress only for the file on screen: a
   * neighbour being mounted is not the user looking at it.
   */
  useEffect(() => {
    usePageNav.getState().report(file.id, 1, 1, { percent: 100 })
    return () => usePageNav.getState().forget(file.id)
  }, [file.id])
  useEffect(() => {
    if (active) setProgress(file.id, 100)
  }, [active, file.id])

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
      const max = maxPan(s)
      tx.value = Math.min(max.x, Math.max(-max.x, tx.value))
      ty.value = Math.min(max.y, Math.max(-max.y, ty.value))
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [width, height, tx, ty, imgW, imgH],
  )

  /*
   * Re-clamped when the window changes — a rotation, a split screen — so a
   * zoomed image is never left past its edges in the new size. Effects run
   * after render, so this sees the new limits.
   */
  useEffect(() => {
    clampPan(scale.value)
  }, [clampPan, scale])

  const handleLoad = useCallback(
    (e: { source: { width: number; height: number } }) => {
      imgW.value = e.source.width
      imgH.value = e.source.height
      clampPan(scale.value)
    },
    [imgW, imgH, clampPan, scale],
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
      const max = maxPan(scale.value)
      tx.value = Math.min(max.x, Math.max(-max.x, savedTx.value + e.translationX))
      ty.value = Math.min(max.y, Math.max(-max.y, savedTy.value + e.translationY))
    })
    .onEnd(() => {
      clampPan(scale.value)
      runOnJS(persistView)(scale.value, tx.value, ty.value)
    })

  /** The first of the two taps has already shown or hidden the bars: put them back. */
  const keepBars = useCallback(() => useReaderTap.getState().doubled(), [])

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
        const max = maxPan(next)
        nextX = Math.min(max.x, Math.max(-max.x, fx - (next / from) * (fx - tx.value)))
        nextY = Math.min(max.y, Math.max(-max.y, fy - (next / from) * (fy - ty.value)))
      }
      scale.value = withSpring(next, Spring.smooth)
      tx.value = withSpring(nextX, Spring.smooth)
      ty.value = withSpring(nextY, Spring.smooth)
      savedScale.value = next
      runOnJS(persistView)(next, nextX, nextY)
      runOnJS(keepBars)()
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
            onLoad={handleLoad}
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
