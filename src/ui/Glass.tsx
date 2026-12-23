import { createContext, useContext, useMemo, type ReactNode } from 'react'
import {
  PixelRatio,
  Platform,
  StyleSheet,
  useWindowDimensions,
  View,
  type StyleProp,
  type View as RNView,
  type ViewStyle,
} from 'react-native'
import Animated, { FadeIn } from 'react-native-reanimated'
import { Image } from 'expo-image'
import { requireOptionalNativeModule } from 'expo'

import type { ScreenPicture } from '../../modules/screen-picture/src'
import { Duration, Ease } from './motion'

/**
 * Frosted glass for the Folio look: what is behind, blurred wide, its colour
 * brought up a little, under a tint thin enough to see it through. A fine
 * light line along the top edge is what makes it read as a sheet of something.
 *
 * ## Two ways to see what is behind
 *
 * Over the board it is live: a `BlurView` (expo-blur, SDK 57) blurs the
 * `BlurTargetView` it is pointed at, not "whatever is behind it". App.tsx wraps
 * the board in one target (`BlurRoot`), and the sheets and the long-press
 * preview sample it through `blurTargetRef`.
 *
 * Over the reader it is a still picture of the page, taken as the sheet opens
 * (`GlassPicture`, components/ReaderGlass). A live blur there would re-record the
 * open document every frame (AUDIT6 F1, below); the page does not move under a
 * sheet, so a picture looks the same.
 *
 * `dimezisBlurViewSdk31Plus`: the RenderNode path, which is cheap, on Android
 * 12+ (the docs call RenderScript, the only blur below 12, "much less
 * efficient").
 *
 * Whenever there is nothing to show (an older phone, no picture yet) the tint is
 * drawn opaque (`solidTint`), so text is never over a sharp page.
 *
 * ## Why expo-blur is required, not imported
 *
 * Its module calls `requireNativeViewManager` on import. JS arrives over Fast
 * Refresh and native code does not (CLAUDE.md §8), so a dev client built
 * before expo-blur was added would have no `ExpoBlur` — and because the blur
 * target wraps the whole app, a static import would break launch for every
 * look. `requireOptionalNativeModule` answers null there instead, as
 * `incoming-files` and `pdf-text` do, and everything falls back to plain views.
 */

/** Turns the blur off everywhere at once, leaving the tint — the escape hatch if a device draws it badly. */
export const FOLIO_BLUR = true

type ExpoBlur = typeof import('expo-blur')
const blur: ExpoBlur | null = requireOptionalNativeModule('ExpoBlur') ? (require('expo-blur') as ExpoBlur) : null

/**
 * Whether the board can be blurred live: the module is in the build, and this
 * is Android 12 or later (31), the first with a blur cheap enough. Asked here
 * because on an older phone the BlurView draws nothing at all, which would
 * leave a thin tint over a sharp board.
 */
export const blurAvailable = FOLIO_BLUR && blur !== null && Number(Platform.Version) >= 31

/** The one blur target. A plain ref object: it never re-renders anything. */
export const blurTargetRef: { current: RNView | null } = { current: null }

/*
 * What a Glass here looks through: the live board, a picture, or nothing.
 *
 * The reader takes the board away from everything under it, its sheets and ⋯
 * menu included (React context reaches into a Modal). A live blur there would
 * re-record the open document every frame, a Chromium WebView or the pdfium
 * view, through a second RenderNode. That is the likely cause of the
 * Folio-only crash on opening a file, and a per-frame cost even where it does
 * not crash (AUDIT6 F1). `GlassPicture` gives those surfaces a still instead.
 */
type Behind = 'board' | { picture: ScreenPicture | null }
const NOTHING: Behind = { picture: null }
const BehindGlass = createContext<Behind>('board')

/** Nothing inside may blur live. The reader wraps itself in this. */
export function NoGlassBlur({ children }: { children?: ReactNode }) {
  return <BehindGlass.Provider value={NOTHING}>{children}</BehindGlass.Provider>
}

/** Every Glass inside shows this picture of the screen, blurred; opaque while there is none. */
export function GlassPicture({ picture, children }: { picture: ScreenPicture | null; children?: ReactNode }) {
  const value = useMemo(() => ({ picture }), [picture])
  return <BehindGlass.Provider value={value}>{children}</BehindGlass.Provider>
}

/**
 * The view Glass surfaces blur: the board goes inside it (App.tsx).
 *
 * The board only. The reader sits beside it, never inside: a BlurView may not
 * be inside the target it blurs (Dimezis BlurView's README), and the target
 * records every frame of what it holds, so holding the reader's WebView and
 * PDF view cost every look a re-record of the document (AUDIT6 F1, F4).
 */
export function BlurRoot({ style, children }: { style?: StyleProp<ViewStyle>; children?: ReactNode }) {
  if (!blur) return <View style={style}>{children}</View>
  const Target = blur.BlurTargetView
  return (
    <Target ref={blurTargetRef} style={style}>
      {children}
    </Target>
  )
}

type At = Pick<ViewStyle, 'top' | 'right' | 'bottom' | 'left'>
const BOTTOM_LEFT: At = { left: 0, bottom: 0 }

/** How far the blur spreads, in dp. Wide, so what is behind is colour and light and never a shape to read. */
const SPREAD = 44

/**
 * expo-blur lays its own white or black over the blur, thicker as `intensity`
 * goes up: at the 60 this used to pass, 47% white, under our tint. Between them
 * a twelfth of the board got through, which is why the glass looked like fog.
 *
 * So the intensity is kept low enough for that layer to vanish (about 3%), and
 * the blur is set by the other prop instead. On Android the radius drawn is
 * `intensity / blurReductionFactor * 4` pixels.
 */
const INTENSITY = 4
const reductionFor = (spread: number) => (INTENSITY * 4) / PixelRatio.getPixelSizeForLayoutSize(spread)

/** A blur averages colours towards grey; this puts them back, and only just: more, and a bright cover shouts through. */
const VIVID: ViewStyle = { filter: [{ saturate: 1.4 }] }

/**
 * The picture's blur. expo-image shrinks it by four first, so at the
 * `PICTURE_WIDTH` it is taken (components/ReaderGlass) this is `SPREAD` on a phone.
 */
const PICTURE_BLUR = 15

export function Glass({
  style,
  tint,
  spread = SPREAD,
  dark = false,
  edge,
  screenAt = BOTTOM_LEFT,
}: {
  style?: StyleProp<ViewStyle>
  /** The colour laid over the blur; drawn opaque when there is nothing to blur. */
  tint: string
  spread?: number
  dark?: boolean
  /** The surface's corners, for the light along its top edge; without them it has none. */
  edge?: ViewStyle
  /** Where the screen lies from this surface, so a picture of it lines up. A sheet's is the default. */
  screenAt?: At
}) {
  const behind = useContext(BehindGlass)
  const { width } = useWindowDimensions()
  const light = edge ? <View style={[StyleSheet.absoluteFill, edge, dark ? styles.edgeDark : styles.edgeLight]} /> : null
  const film = <View style={[StyleSheet.absoluteFill, { backgroundColor: tint }]} />

  if (behind === 'board' && blurAvailable && blur) {
    const Blur = blur.BlurView
    return (
      // `overflow: hidden` is how a BlurView takes its parent's corners (the
      // docs: borderRadius on the BlurView itself is not applied).
      <View style={[style, styles.clip]}>
        <View style={[StyleSheet.absoluteFill, VIVID]}>
          <Blur
            style={StyleSheet.absoluteFill}
            intensity={INTENSITY}
            blurReductionFactor={reductionFor(spread)}
            tint={dark ? 'dark' : 'light'}
            blurMethod="dimezisBlurViewSdk31Plus"
            blurTarget={blurTargetRef}
          />
        </View>
        {film}
        {light}
      </View>
    )
  }

  const picture = behind === 'board' ? null : behind.picture
  return (
    <View style={[style, styles.clip, { backgroundColor: solidTint(tint) }]}>
      {picture ? (
        // Fades in over the opaque tint: the picture arrives a moment after the sheet starts up.
        <Animated.View entering={FadeIn.duration(Duration.fast).easing(Ease.enter)} style={StyleSheet.absoluteFill}>
          <View style={[StyleSheet.absoluteFill, VIVID]}>
            <Image
              source={picture.uri}
              // The page may be from a protected document: never on disk.
              cachePolicy="none"
              contentFit="fill"
              blurRadius={PICTURE_BLUR}
              transition={120}
              style={[styles.picture, { width, height: (width * picture.height) / picture.width }, screenAt]}
            />
          </View>
          {film}
        </Animated.View>
      ) : null}
      {light}
    </View>
  )
}

/**
 * Opaque. 0.97 was tried first and, on a device, a page of text still read
 * through a dark sheet: 3% of white text on near-black is a visible ghost.
 * With no blur under it there is nothing for a glass tint to show.
 */
export const SOLID_ALPHA = 1

/**
 * A glass tint for use without blur: the same colour, opaque. The tints are
 * chosen to sit over a blur, which hides what is behind; on their own, over a
 * page of text, they let the text show through the sheet.
 */
export function solidTint(tint: string): string {
  const m = /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/.exec(tint)
  if (!m || Number(m[4]) >= SOLID_ALPHA) return tint
  return `rgba(${m[1]},${m[2]},${m[3]},${SOLID_ALPHA})`
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  picture: { position: 'absolute' },
  edgeLight: { boxShadow: 'inset 0px 1px 0px 0px rgba(255,255,255,0.55)' },
  edgeDark: { boxShadow: 'inset 0px 1px 0px 0px rgba(255,255,255,0.14)' },
})
