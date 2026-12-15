import { createContext, useContext, type ReactNode } from 'react'
import { StyleSheet, View, type StyleProp, type View as RNView, type ViewStyle } from 'react-native'
import { requireOptionalNativeModule } from 'expo'

/**
 * Frosted glass for the Folio look: a real blur of what is behind, with a
 * tint on top so text stays readable.
 *
 * ## How Android blurs (expo-blur, SDK 57)
 *
 * A `BlurView` on Android blurs a `BlurTargetView` it is pointed at, not
 * "whatever is behind it". App.tsx wraps the board in one target
 * (`BlurRoot`), and every glass surface over the board — sheets, the
 * long-press preview — samples it through `blurTargetRef`. The reader's glass
 * is tint only (`NoGlassBlur`).
 *
 * `dimezisBlurViewSdk31Plus`: the RenderNode path, which is cheap, on Android
 * 12+; older phones get the tint alone (the docs call RenderScript, the only
 * blur below 12, "much less efficient"). The tint is opaque enough to stand on
 * its own, so the fallback still looks designed rather than broken.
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

/** Whether real blur can be drawn in this build. */
export const blurAvailable = FOLIO_BLUR && blur !== null

/** The one blur target. A plain ref object: it never re-renders anything. */
export const blurTargetRef: { current: RNView | null } = { current: null }

/*
 * Whether a Glass here may blur at all (AUDIT6 F1).
 *
 * The reader turns it off for everything under it, its sheets and ⋯ menu
 * included (React context reaches into a Modal). Those surfaces would
 * otherwise re-record the open document every frame — a live Chromium
 * WebView or the pdfium view — through a second RenderNode. That is the
 * likely cause of the Folio-only crash on opening a file, and a per-frame
 * cost even where it does not crash. They keep their tint, made opaque
 * (`solidTint`): a tint chosen to sit over a blur lets a page of text show
 * through when there is no blur under it.
 */
const BlurAllowed = createContext(true)

/** Everything inside draws Glass as tint only. The reader wraps itself in this. */
export function NoGlassBlur({ children }: { children?: ReactNode }) {
  return <BlurAllowed.Provider value={false}>{children}</BlurAllowed.Provider>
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

export function Glass({
  style,
  tint,
  intensity = 60,
  dark = false,
  children,
}: {
  style?: StyleProp<ViewStyle>
  /** The colour laid over the blur; carries the surface's look on its own when blur is off. */
  tint: string
  intensity?: number
  dark?: boolean
  children?: ReactNode
}) {
  const allowed = useContext(BlurAllowed)
  if (!allowed || !blurAvailable || !blur) {
    return <View style={[style, { backgroundColor: solidTint(tint) }]}>{children}</View>
  }
  const Blur = blur.BlurView
  return (
    // `overflow: hidden` is how a BlurView takes its parent's corners (the
    // docs: borderRadius on the BlurView itself is not applied).
    <View style={[style, styles.clip]}>
      <Blur
        style={StyleSheet.absoluteFill}
        intensity={intensity}
        tint={dark ? 'dark' : 'light'}
        blurMethod="dimezisBlurViewSdk31Plus"
        blurTarget={blurTargetRef}
      />
      <View style={[StyleSheet.absoluteFill, { backgroundColor: tint }]} />
      {children}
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
 * A glass tint for use without blur: the same colour, opaque. The tints
 * are chosen to sit over a blur (0.8–0.86), which hides what is behind; on
 * their own, over a page of text, they let the text show through the sheet.
 */
export function solidTint(tint: string): string {
  const m = /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/.exec(tint)
  if (!m || Number(m[4]) >= SOLID_ALPHA) return tint
  return `rgba(${m[1]},${m[2]},${m[3]},${SOLID_ALPHA})`
}

const styles = StyleSheet.create({ clip: { overflow: 'hidden' } })
