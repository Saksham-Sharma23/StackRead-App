import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { StyleSheet, Text, View, type LayoutChangeEvent, type TextStyle } from 'react-native'
import { Gesture, GestureDetector, type ComposedGesture } from 'react-native-gesture-handler'
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, type SharedValue } from 'react-native-reanimated'
import * as Haptics from 'expo-haptics'

import { usePageNav } from '../store/pageNav'
import { targetOf } from './pageScrub'

/**
 * The reader's bottom page bar, as a control: drag or tap it to go to a page.
 *
 * It began as a display that looked like a slider — a track, a fill and a
 * knob — and did nothing when touched, which is the first thing a reader
 * tries (raised from a device run, 2026-12-15). The edge scrollbar
 * (`ScrollPageIndicator`) already seeks; this is the same jump from the place
 * the eye goes for it. Every look has one: Folio's capsule, the shared
 * layout's scrub row, a slim bar above Classic's dots.
 *
 * - **A document with pages** seeks by page through `requestJump`, the path
 *   every other "go to page" uses, so it means the same for a PDF and a book.
 *   While the finger moves the label shows the page under it, and jumps are
 *   throttled so a fast drag cannot queue a re-render per frame on a PDF.
 * - **A document without pages** (a picture, a one-page file) shows where it
 *   sits in its group — following a swipe in progress, as the bars always
 *   have — so dragging picks a file, on release only: opening files mid-drag
 *   would load every one the finger passes.
 *
 * Page `p` of `n` is drawn at `p / n` (the bar is full on the last page), and
 * a touch at fraction `f` is page `round(f × n)`: the two agree, so the knob
 * lands where the finger is.
 *
 * `usePageScrub` is the behaviour; each look draws its own track with the
 * styles it returns. `PageScrubber` is Folio's drawing of it.
 */

/** As the edge scrollbar: often enough to follow the finger, rarely enough for pdfium. */
const SEEK_THROTTLE_MS = 60
/** How long the target page is held on the label while the document gets there. */
const PENDING_MS = 1500
/** Taller than a 3–4dp bar, so a thumb does not have to land on a line. */
const HIT_SLOP = { vertical: 22, horizontal: 8 } as const


export interface PageScrubOptions {
  fileId: string
  fileIndex: number
  fileCount: number
  /** The pager's live position, so the bar follows a swipe between files. */
  swipe?: SharedValue<number>
  /** Pick a file in the group, for a document without pages. */
  onPickFile?: (index: number) => void
  /** True while a finger holds the bar: the reader keeps its bars up meanwhile. */
  onSeekingChange?: (seeking: boolean) => void
}

export interface PageScrub {
  /** True for a document with pages: the bar is pages, not files. */
  paged: boolean
  /** The number to show: the page or file under the finger, else the current one. */
  label: string
  current: number
  count: number
  /** Whether a finger is on the bar, for a look that marks a held knob. */
  held: boolean
  interactive: boolean
  gesture: ComposedGesture
  onLayout: (e: LayoutChangeEvent) => void
  fillStyle: ReturnType<typeof useAnimatedStyle>
  knobStyle: ReturnType<typeof useAnimatedStyle>
  /** Spread on the touch view: TalkBack steps it like any slider. */
  a11y: {
    accessible: true
    accessibilityRole: 'adjustable'
    accessibilityLabel: string
    accessibilityValue: { min: number; max: number; now: number; text: string }
    accessibilityActions?: { name: string }[]
    onAccessibilityAction: (e: { nativeEvent: { actionName: string } }) => void
  }
}

export function usePageScrub({ fileId, fileIndex, fileCount, swipe, onPickFile, onSeekingChange }: PageScrubOptions): PageScrub {
  const reported = usePageNav((s) => s.byFile[fileId])
  // "1 / 1" says nothing: such a document shows its place in the group.
  const pages = reported && reported.total > 1 ? reported : undefined
  const count = pages ? pages.total : fileCount
  const shown = pages ? pages.current : fileIndex + 1

  const [drag, setDrag] = useState<number | null>(null)
  const [pending, setPending] = useState<number | null>(null)
  const interactive = count > 1 && (pages !== undefined || onPickFile !== undefined)

  const width = useSharedValue(0)
  const frac = useSharedValue(count > 0 ? shown / count : 0)
  const holding = useSharedValue(false)
  const pagedSv = useSharedValue(pages !== undefined)
  const countSv = useSharedValue(count)

  useEffect(() => {
    pagedSv.value = pages !== undefined
    countSv.value = count
  }, [pages, count, pagedSv, countSv])

  // Follow the document, except while a finger or a pending jump owns the bar.
  useEffect(() => {
    if (drag === null && pending === null) frac.value = count > 0 ? shown / count : 0
  }, [shown, count, drag, pending, frac])

  // A jump has landed once the document reports a page beside it (a PDF can
  // settle one off); a document that never gets there is let go of.
  useEffect(() => {
    if (pending === null) return
    if (Math.abs(shown - pending) <= 1) {
      setPending(null)
      return
    }
    const t = setTimeout(() => setPending(null), PENDING_MS)
    return () => clearTimeout(t)
  }, [pending, shown])

  // A different file starts clean.
  useEffect(() => {
    setDrag(null)
    setPending(null)
  }, [fileId])

  const lastSeek = useRef(0)
  const lastTarget = useRef(0)

  const begin = useCallback(() => onSeekingChange?.(true), [onSeekingChange])

  const move = useCallback(
    (f: number) => {
      const target = targetOf(f, count)
      setDrag(target)
      if (target !== lastTarget.current) {
        lastTarget.current = target
        void Haptics.selectionAsync()
      }
      if (!pages) return
      const now = Date.now()
      if (now - lastSeek.current < SEEK_THROTTLE_MS) return
      lastSeek.current = now
      usePageNav.getState().requestJump(fileId, target)
    },
    [count, pages, fileId],
  )

  const release = useCallback(
    (f: number) => {
      const target = targetOf(f, count)
      setDrag(null)
      lastTarget.current = 0
      if (pages) {
        if (target !== shown) setPending(target)
        usePageNav.getState().requestJump(fileId, target)
      } else if (onPickFile && target - 1 !== fileIndex) {
        onPickFile(target - 1)
      }
      onSeekingChange?.(false)
    },
    [count, pages, shown, fileId, onPickFile, fileIndex, onSeekingChange],
  )

  const toFrac = (x: number, w: number) => {
    'worklet'
    return w > 0 ? Math.min(1, Math.max(0, x / w)) : 0
  }

  const pan = Gesture.Pan()
    .enabled(interactive)
    .hitSlop(HIT_SLOP)
    .activeOffsetX([-4, 4])
    .onStart((e) => {
      holding.value = true
      frac.value = toFrac(e.x, width.value)
      runOnJS(begin)()
      runOnJS(move)(frac.value)
    })
    .onUpdate((e) => {
      frac.value = toFrac(e.x, width.value)
      runOnJS(move)(frac.value)
    })
    .onFinalize(() => {
      if (!holding.value) return
      holding.value = false
      runOnJS(release)(frac.value)
    })

  const tap = Gesture.Tap()
    .enabled(interactive)
    .hitSlop(HIT_SLOP)
    .onEnd((e) => {
      frac.value = toFrac(e.x, width.value)
      runOnJS(release)(frac.value)
    })

  const gesture = Gesture.Exclusive(pan, tap)

  /*
   * Where the knob is. Files follow a swipe in progress (the pager's live,
   * fractional index) unless a finger holds the bar; pages follow `frac`.
   */
  const at = () => {
    'worklet'
    if (holding.value || pagedSv.value || !swipe || countSv.value <= 0) return frac.value
    return Math.min(1, Math.max(0, (swipe.value + 1) / countSv.value))
  }
  const fillStyle = useAnimatedStyle(() => ({ width: `${at() * 100}%` }))
  const knobStyle = useAnimatedStyle(() => ({ left: `${at() * 100}%` }))

  const step = (by: number) => {
    const target = Math.max(1, Math.min(count, shown + by))
    if (target === shown) return
    if (pages) usePageNav.getState().requestJump(fileId, target)
    else onPickFile?.(target - 1)
  }

  const label = drag !== null || pending !== null ? `${drag ?? pending}` : pages ? (pages.label ?? `${pages.current}`) : `${shown}`

  return {
    paged: pages !== undefined,
    label,
    current: shown,
    count,
    held: drag !== null,
    interactive,
    gesture,
    onLayout: (e) => {
      width.value = e.nativeEvent.layout.width
    },
    fillStyle,
    knobStyle,
    a11y: {
      accessible: true,
      accessibilityRole: 'adjustable',
      accessibilityLabel: pages ? 'Page' : 'File in this group',
      accessibilityValue: { min: 1, max: count, now: shown, text: `${shown} of ${count}` },
      accessibilityActions: interactive ? [{ name: 'increment' }, { name: 'decrement' }] : undefined,
      onAccessibilityAction: (e) => step(e.nativeEvent.actionName === 'increment' ? 1 : -1),
    },
  }
}

/**
 * The touch target around a look's track: the bar's width, taller than the
 * bar. `e.x` is measured from its left edge, which is the track's.
 */
export function ScrubArea({ scrub, style, children }: { scrub: PageScrub; style?: object; children: ReactNode }) {
  return (
    <GestureDetector gesture={scrub.gesture}>
      <View style={[styles.hit, style]} onLayout={scrub.onLayout} {...scrub.a11y}>
        {children}
      </View>
    </GestureDetector>
  )
}

export interface PageScrubberColors {
  fg: string
  fgDim: string
  track: string
  fill: string
  knob: string
}

/** Folio's page bar: "p / n" and a track with a round knob. Also Classic's, above its dots. */
export function PageScrubber({
  colors,
  labelStyle,
  ...options
}: PageScrubOptions & { colors: PageScrubberColors; labelStyle?: TextStyle }) {
  const scrub = usePageScrub(options)
  return (
    <>
      <Text style={[labelStyle, { color: colors.fg }]}>
        {scrub.label}
        <Text style={{ color: colors.fgDim }}>{` / ${scrub.count}`}</Text>
      </Text>
      <ScrubArea scrub={scrub}>
        <View style={[styles.bar, { backgroundColor: colors.track }]}>
          <Animated.View style={[styles.fill, { backgroundColor: colors.fill }, scrub.fillStyle]} />
          <Animated.View style={[styles.knob, scrub.held && styles.knobHeld, { backgroundColor: colors.knob }, scrub.knobStyle]} />
        </View>
      </ScrubArea>
    </>
  )
}

const styles = StyleSheet.create({
  // The whole row height, so the bar is easy to catch; hitSlop adds more.
  hit: { flex: 1, height: 40, justifyContent: 'center' },
  bar: { height: 4, borderRadius: 2, justifyContent: 'center' },
  fill: { position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: 2 },
  knob: { position: 'absolute', width: 14, height: 14, marginLeft: -7, borderRadius: 7, boxShadow: '0px 1px 4px rgba(0,0,0,0.3)' },
  // Grows under the finger, so a held knob reads as held.
  knobHeld: { width: 20, height: 20, marginLeft: -10, borderRadius: 10 },
})
