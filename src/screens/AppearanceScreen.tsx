import { memo } from 'react'
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useColorScheme,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Animated, { FadeIn } from 'react-native-reanimated'
import * as Haptics from 'expo-haptics'

import { useAppearance } from '../store/appearance'
import { useIsPro, useProStore, PAYWALL_ENABLED } from '../store/pro'
import { CLASSIC_THEMES, useTheme, type Theme } from '../ui/theme'
import { Duration, Ease } from '../ui/motion'
import { usePressAnimation } from '../ui/usePressAnimation'
import { loadIconsNow } from '../ui/icons'
import { GlyphIcon } from '../components/GlyphIcon'
import { StatusBar } from 'expo-status-bar'
import { StepButton } from '../components/StepButton'
import { Toggle } from '../components/Toggle'
import { LOOK_CHOICES, chooseLook, setMode, skinFor } from '../looks/registry'
import { useKit } from '../looks/kit'
import { CLASSIC_CORNER, CLASSIC_FONTS } from '../looks/makeKit'
import {
  folioTheme,
  isLookLocked,
  modeIsDark,
  paletteTheme,
  previewTheme,
  type FolioMode,
  type Look,
  type LookTheme,
  type ReadingFont,
} from '../looks/appearance'
import { PALETTES, THEME_NAMES, type ThemeName } from '../looks/palettes'
import { READING_FONT_CHOICES } from '../looks/readingFonts'
import { face, type LookFonts } from '../looks/skin'

/**
 * Appearance — the look, its colours and the reading font, in one place
 * (TASKS3 L2).
 *
 * Replaces the plain list of look names that "Look…" opened. Each look is a
 * tile drawing a miniature board in that look's own type, corners and colours,
 * so the choice is made by seeing it rather than by reading a name — and the
 * whole screen re-themes the moment a tile is tapped. Below the tiles:
 *
 *  - **Colours** — follow the phone between a light and a dark theme, or pin
 *    one; every app theme is offered as a swatch.
 *  - **Reading font** — the five reading faces, each named in its own type.
 *
 * Folio (the default) and Classic have their own colours in light and dark, so
 * their Colours section is just Automatic / Light / Dark. The reading font is
 * for every look (AUDIT7 U5).
 *
 * ## Pro
 *
 * The paywall is off (`PAYWALL_ENABLED`), so nothing is locked today. When it
 * is on, a Pro look without Pro shows a lock (Folio and Classic never do), and tapping it explains instead of
 * applying — with an "Unlock (dev)" escape in development builds. The stored
 * choice is never what decides this; `resolveAppearance` is (looks/appearance).
 *
 * A full-screen `Modal`, like the sheets, for Android's back button
 * (`onRequestClose`). Loaded on first open, not at startup: it pulls in every
 * look's module and react-native-svg.
 */

loadIconsNow()

/** The words each reading font is shown with. */
const FONT_SAMPLE = 'The quick brown fox jumps over the lazy dog.'

export function AppearanceScreen({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const theme = useTheme()
  const { fonts, kit } = useKit()
  const insets = useSafeAreaInsets()
  const systemDark = useColorScheme() === 'dark'

  const stored = useAppearance()
  const set = useAppearance((s) => s.set)
  const isPro = useIsPro()
  const devPro = useProStore((s) => s.devPro)
  const setDevPro = useProStore((s) => s.setDevPro)

  const pick = (look: Look) => {
    if (isLookLocked(look, isPro)) {
      Alert.alert(
        'Part of StackRead Pro',
        'The other looks are coming with StackRead Pro, which isn’t available yet. Folio and Classic are always free.',
        [
          { text: 'OK', style: 'cancel' },
          ...(__DEV__
            ? [{ text: 'Unlock (dev)', onPress: () => { setDevPro(true); chooseLook(look) } }]
            : []),
        ],
      )
      return
    }
    if (look === stored.look) return
    void Haptics.selectionAsync()
    chooseLook(look)
  }

  const pickTheme = (key: 'theme' | 'lightTheme' | 'darkTheme', name: ThemeName) => {
    void Haptics.selectionAsync()
    set(key, name)
    if (key === 'theme') set('followSystem', false)
  }

  const pickFont = (font: ReadingFont) => {
    if (font === stored.readingFont) return
    void Haptics.selectionAsync()
    set('readingFont', font)
  }

  const look = stored.look
  const mode = look === 'folio' ? stored.folioMode : look === 'classic' ? stored.classicMode : null

  const pickMode = (next: FolioMode) => {
    if (next === mode || (look !== 'folio' && look !== 'classic')) return
    void Haptics.selectionAsync()
    setMode(look, next)
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      {/* Over a document this takes the clock from the reader's bars, and gives it back. */}
      {visible ? <StatusBar style={theme.dark ? 'light' : 'dark'} /> : null}
      <View style={[styles.root, { backgroundColor: theme.bg, paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}>
        <View style={styles.bar}>
          <StepButton theme={theme} icon="back" glyph="‹" size={24} label="Back" onPress={onClose} />
          <Text style={[styles.barTitle, { color: theme.fg }, fonts.title]}>Appearance</Text>
        </View>

        <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}>
          {/* ---------------------------------------------------------- looks */}
          <SectionTitle theme={theme} fonts={fonts} title="Look" detail="Restyles the board and the reader" />
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tiles}>
            {LOOK_CHOICES.map((choice) => (
              <LookTile
                key={choice.look}
                look={choice.look}
                label={choice.label}
                themeName={previewTheme(choice.look, stored, systemDark, choice)}
                ownDark={modeIsDark(choice.look === 'classic' ? stored.classicMode : stored.folioMode, systemDark)}
                fonts={fonts}
                selected={choice.look === stored.look}
                locked={isLookLocked(choice.look, isPro)}
                theme={theme}
                onPress={() => pick(choice.look)}
              />
            ))}
          </ScrollView>

          {/* -------------------------------------------------------- colours */}
          <SectionTitle theme={theme} fonts={fonts} title="Colours" />
          {mode !== null ? (
            <Animated.View entering={FadeIn.duration(Duration.medium).easing(Ease.enter)}>
              <ModeRow theme={theme} mode={mode} systemDark={systemDark} onPick={pickMode} />
            </Animated.View>
          ) : (
            <Animated.View entering={FadeIn.duration(Duration.medium).easing(Ease.enter)}>
              <SwitchRow
                theme={theme}
                label="Match phone light / dark"
                detail="Switches between two themes with your phone"
                on={stored.followSystem}
                onChange={(on) => set('followSystem', on)}
              />

              {stored.followSystem ? (
                <>
                  <SwatchRow
                    label="Light"
                    current={stored.lightTheme}
                    active={!systemDark}
                    theme={theme}
                    fonts={fonts}
                    onPick={(n) => pickTheme('lightTheme', n)}
                  />
                  <SwatchRow
                    label="Dark"
                    current={stored.darkTheme}
                    active={systemDark}
                    theme={theme}
                    fonts={fonts}
                    onPick={(n) => pickTheme('darkTheme', n)}
                  />
                </>
              ) : (
                <SwatchRow
                  label="Theme"
                  current={stored.theme}
                  active
                  theme={theme}
                  fonts={fonts}
                  onPick={(n) => pickTheme('theme', n)}
                />
              )}
            </Animated.View>
          )}

          {/* --------------------------------------------------- reading font */}
          <SectionTitle theme={theme} fonts={fonts} title="Reading font" detail="For books and documents" />
            <View style={[styles.fontList, kit.panel(theme)]}>
              {READING_FONT_CHOICES.map((choice) => (
                <FontRow
                  key={choice.font}
                  label={choice.label}
                  family={choice.preview}
                  selected={choice.font === stored.readingFont}
                  theme={theme}
                  fonts={fonts}
                  onPress={() => pickFont(choice.font)}
                />
              ))}
            </View>

          {/* --------------------------------------------- developer Pro switch */}
          {__DEV__ ? (
            <>
              <SectionTitle theme={theme} fonts={fonts} title="Developer" />
              <SwitchRow
                theme={theme}
                label="Pro (development builds only)"
                detail={
                  PAYWALL_ENABLED
                    ? 'Unlocks the looks without a purchase'
                    : 'The paywall is off, so every look is open either way'
                }
                on={devPro}
                onChange={setDevPro}
              />
            </>
          ) : null}
        </ScrollView>
      </View>
    </Modal>
  )
}

export default AppearanceScreen

/* ------------------------------------------------------------------ parts */

function SectionTitle({ theme, fonts, title, detail }: { theme: Theme; fonts: LookFonts; title: string; detail?: string }) {
  return (
    <View style={styles.section}>
      <Text style={[styles.sectionTitle, { color: theme.fg }, fonts.title]}>{title}</Text>
      {detail ? <Text style={[styles.sectionDetail, { color: theme.fgDim }, fonts.meta]}>{detail}</Text> : null}
    </View>
  )
}

/** A setting that is on or off. The whole row is the switch, for a thumb and for TalkBack. */
function SwitchRow({
  theme,
  label,
  detail,
  on,
  onChange,
}: {
  theme: Theme
  label: string
  detail: string
  on: boolean
  onChange: (on: boolean) => void
}) {
  const { fonts, kit } = useKit()
  return (
    <View style={[styles.switchPanel, kit.panel(theme)]}>
      <Pressable
        onPress={() => onChange(!on)}
        android_ripple={{ color: kit.press(theme) }}
        accessibilityRole="switch"
        accessibilityState={{ checked: on }}
        style={styles.switchRow}
      >
        <View style={styles.toggleText}>
          <Text style={[styles.rowLabel, { color: theme.fg }, fonts.body]}>{label}</Text>
          <Text style={[styles.rowDetail, { color: theme.fgDim }, fonts.meta]}>{detail}</Text>
        </View>
        <Toggle on={on} theme={theme} />
      </Pressable>
    </View>
  )
}

/**
 * One look, drawn as a miniature board in its own colours, type and corners.
 *
 * Memoised on primitives: the tiles re-render only when what they show changes,
 * not on every unrelated appearance update.
 */
const LookTile = memo(function LookTile({
  look,
  label,
  themeName,
  ownDark,
  fonts,
  selected,
  locked,
  theme,
  onPress,
}: {
  look: Look
  label: string
  themeName: ThemeName | null
  /** What Folio or Classic draws in its own mode, so its tile shows exactly that. */
  ownDark: boolean
  /** The screen's type (the look in use), for the label under the tile. */
  fonts: LookFonts
  selected: boolean
  locked: boolean
  theme: Theme
  onPress: () => void
}) {
  const press = usePressAnimation()
  const skin = skinFor(look)
  const tileTheme = themeName
    ? paletteTheme(themeName)
    : look === 'folio'
      ? folioTheme(ownDark)
      : ownDark
        ? CLASSIC_THEMES.dark
        : CLASSIC_THEMES.light

  return (
    <AnimatedPressable
      onPress={onPress}
      {...press.pressProps}
      accessibilityRole="button"
      accessibilityLabel={`${label} look${selected ? ', current' : ''}${locked ? ', Pro' : ''}`}
      accessibilityState={{ selected }}
      style={[styles.tile, press.animatedStyle]}
    >
      <View
        style={[
          styles.tileFrame,
          { borderColor: selected ? theme.accent : theme.border, borderWidth: selected ? 2 : StyleSheet.hairlineWidth },
        ]}
      >
        <MiniBoard theme={tileTheme} fonts={skin?.fonts ?? CLASSIC_FONTS} corner={skin?.corner ?? CLASSIC_CORNER} />
        {locked ? (
          <View style={[styles.lock, { backgroundColor: 'rgba(0,0,0,0.72)' }]}>
            <Text style={[styles.lockText, fonts.metaStrong]}>PRO</Text>
          </View>
        ) : null}
      </View>
      <View style={styles.tileLabelRow}>
        {selected ? <GlyphIcon name="check" color={theme.accent} size={16} /> : null}
        <Text style={[styles.tileLabel, { color: selected ? theme.fg : theme.fgDim }, fonts.strong]}>{label}</Text>
      </View>
      <Text style={[styles.tileTheme, { color: theme.fgDim }, fonts.meta]}>{themeName ?? 'Light & dark'}</Text>
    </AnimatedPressable>
  )
})

/** A board in miniature: wordmark, then two groups of three cards with progress. */
function MiniBoard({ theme, fonts, corner }: { theme: Theme; fonts: LookFonts; corner: number }) {
  const groups = (theme as LookTheme).ext?.groups
  const tint = (i: number) => (groups ? groups[i % groups.length] : theme.accent)
  const radius = Math.max(2, Math.round(corner / 2.5))

  return (
    <View style={[styles.mini, { backgroundColor: theme.bg }]}>
      <Text numberOfLines={1} style={[styles.miniTitle, { color: theme.fg }, fonts.display, styles.miniTitleSize]}>
        StackRead
      </Text>
      {[0, 1].map((row) => (
        <View key={row} style={styles.miniRow}>
          <View style={styles.miniHead}>
            <View style={[styles.miniChip, { backgroundColor: tint(row) }]} />
            <View style={[styles.miniBar, { backgroundColor: theme.fgDim, width: row ? 30 : 44 }]} />
          </View>
          <View style={styles.miniCards}>
            {[0, 1, 2].map((c) => (
              <View
                key={c}
                style={[styles.miniCard, { backgroundColor: theme.surface, borderColor: theme.border, borderRadius: radius }]}
              >
                <View style={[styles.miniLine, { backgroundColor: theme.fgFaint }]} />
                <View style={[styles.miniLine, { backgroundColor: theme.fgFaint, width: '62%' }]} />
                <View style={[styles.miniTrack, { backgroundColor: theme.border }]}>
                  <View style={[styles.miniFill, { backgroundColor: tint(row + c), width: `${[72, 34, 100][c]}%` }]} />
                </View>
              </View>
            ))}
          </View>
        </View>
      ))}
    </View>
  )
}

/** The app themes as swatches: page colour, accent dot, name. */
function SwatchRow({
  label,
  current,
  active,
  theme,
  fonts,
  onPick,
}: {
  label: string
  current: ThemeName
  /** Whether this is the theme on screen right now (the light or dark half). */
  active: boolean
  theme: Theme
  fonts: LookFonts
  onPick: (name: ThemeName) => void
}) {
  return (
    <View style={styles.swatchBlock}>
      <Text style={[styles.swatchLabel, { color: theme.fgDim }, fonts.meta]}>
        {label}
        {active && label !== 'Theme' ? '  · now' : ''}
      </Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.swatches}>
        {THEME_NAMES.map((name) => {
          const p = PALETTES[name]
          const selected = name === current
          return (
            <Pressable
              key={name}
              onPress={() => onPick(name)}
              accessibilityRole="button"
              accessibilityLabel={`${name} theme${selected ? ', selected' : ''}`}
              accessibilityState={{ selected }}
              style={styles.swatch}
            >
              <View style={[styles.swatchRing, { borderColor: selected ? theme.accent : 'transparent' }]}>
                <View style={[styles.swatchDisc, { backgroundColor: p.bg, borderColor: p.line }]}>
                  <View style={[styles.swatchCard, { backgroundColor: p.surface }]} />
                  <View style={[styles.swatchDot, { backgroundColor: p.accent }]} />
                </View>
              </View>
              <Text style={[styles.swatchName, { color: selected ? theme.fg : theme.fgDim }, fonts.meta]}>{name}</Text>
            </Pressable>
          )
        })}
      </ScrollView>
    </View>
  )
}

/** Automatic / Light / Dark, as one segmented control, for Folio and Classic. */
const MODES: { mode: FolioMode; label: string }[] = [
  { mode: 'system', label: 'Automatic' },
  { mode: 'light', label: 'Light' },
  { mode: 'dark', label: 'Dark' },
]

function ModeRow({
  theme,
  mode,
  systemDark,
  onPick,
}: {
  theme: Theme
  mode: FolioMode
  systemDark: boolean
  onPick: (mode: FolioMode) => void
}) {
  const { fonts, corner } = useKit()
  return (
    <View style={styles.modeBlock}>
      <View style={[styles.segment, { backgroundColor: theme.surfaceAlt, borderRadius: corner }]} accessibilityRole="radiogroup">
        {MODES.map((m) => {
          const sel = m.mode === mode
          return (
            <Pressable
              key={m.mode}
              onPress={() => onPick(m.mode)}
              accessibilityRole="radio"
              accessibilityState={{ selected: sel }}
              style={[
                styles.segmentItem,
                { borderRadius: Math.max(4, corner - 3) },
                sel && { backgroundColor: theme.surface, boxShadow: theme.dark ? undefined : '0px 1px 3px rgba(0,0,0,0.12)' },
              ]}
            >
              <Text style={[styles.segmentText, { color: sel ? theme.fg : theme.fgDim }, sel ? fonts.strong : fonts.medium]}>{m.label}</Text>
            </Pressable>
          )
        })}
      </View>
      <Text style={[styles.rowDetail, styles.modeDetail, { color: theme.fgDim }, fonts.meta]}>
        {mode === 'system' ? `Follows your phone — ${systemDark ? 'dark' : 'light'} now` : `Always ${mode}, whatever the phone is set to`}
      </Text>
    </View>
  )
}

/** One reading font, named in its own face. */
function FontRow({
  label,
  family,
  selected,
  theme,
  fonts,
  onPress,
}: {
  label: string
  /** The React Native family (the asset file name); undefined for "Original". */
  family?: string
  selected: boolean
  theme: Theme
  fonts: LookFonts
  onPress: () => void
}) {
  return (
    <Pressable
      onPress={onPress}
      android_ripple={{ color: theme.border }}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      style={styles.fontRow}
    >
      <View style={styles.fontText}>
        <Text style={[styles.fontName, { color: theme.fg }, family ? face(family) : fonts.strong]}>{label}</Text>
        <Text numberOfLines={1} style={[styles.fontSample, { color: theme.fgDim }, family ? face(family) : fonts.body]}>
          {family ? FONT_SAMPLE : 'Each book’s own typeface'}
        </Text>
      </View>
      {selected ? <GlyphIcon name="check" color={theme.accent} size={20} /> : null}
    </Pressable>
  )
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

const TILE_W = 132

const styles = StyleSheet.create({
  root: { flex: 1 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 6, paddingVertical: 4 },
  barTitle: { fontSize: 20 },

  section: { paddingHorizontal: 20, marginTop: 22, marginBottom: 10 },
  sectionTitle: { fontSize: 16 },
  sectionDetail: { fontSize: 13, marginTop: 2 },

  tiles: { paddingHorizontal: 16, gap: 12 },
  tile: { width: TILE_W },
  tileFrame: { borderRadius: 14, overflow: 'hidden' },
  tileLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 8 },
  tileLabel: { fontSize: 14 },
  tileTheme: { fontSize: 12, marginTop: 1 },
  lock: {
    position: 'absolute',
    top: 8,
    right: 8,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
  },
  lockText: { color: '#fff', fontSize: 12, letterSpacing: 0.6 },

  mini: { height: 168, padding: 10, gap: 9 },
  miniTitle: {},
  // After the look's own display style, so its size cannot overflow the tile.
  miniTitleSize: { fontSize: 13, lineHeight: 17 },
  miniRow: { gap: 5 },
  miniHead: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  miniChip: { width: 7, height: 7, borderRadius: 2 },
  miniBar: { height: 4, borderRadius: 2, opacity: 0.7 },
  miniCards: { flexDirection: 'row', gap: 5 },
  miniCard: { flex: 1, height: 48, borderWidth: StyleSheet.hairlineWidth, padding: 4, gap: 3 },
  miniLine: { height: 2.5, borderRadius: 1, opacity: 0.6 },
  miniTrack: { marginTop: 'auto', height: 2.5, borderRadius: 1, overflow: 'hidden' },
  miniFill: { height: 2.5 },

  switchPanel: { marginHorizontal: 16 },
  switchRow: { flexDirection: 'row', alignItems: 'center', minHeight: 62, paddingHorizontal: 14, paddingVertical: 10, gap: 12 },
  toggleText: { flex: 1 },
  rowLabel: { fontSize: 15 },
  modeBlock: { marginHorizontal: 16 },
  segment: { flexDirection: 'row', padding: 3, gap: 3 },
  segmentItem: { flex: 1, height: 48, alignItems: 'center', justifyContent: 'center' },
  segmentText: { fontSize: 14 },
  modeDetail: { marginTop: 8, marginHorizontal: 4 },
  rowDetail: { fontSize: 13, marginTop: 2 },

  swatchBlock: { marginTop: 14 },
  swatchLabel: { fontSize: 13, paddingHorizontal: 20, marginBottom: 8 },
  swatches: { paddingHorizontal: 14, gap: 6 },
  swatch: { width: 64, alignItems: 'center', gap: 5 },
  swatchRing: { padding: 3, borderRadius: 30, borderWidth: 2 },
  swatchDisc: { width: 44, height: 44, borderRadius: 22, borderWidth: 1, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  swatchCard: { position: 'absolute', left: 8, right: 8, top: 10, bottom: 10, borderRadius: 4 },
  swatchDot: { width: 12, height: 12, borderRadius: 6 },
  swatchName: { fontSize: 12 },

  fontList: { marginHorizontal: 16 },
  fontRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 12, gap: 12 },
  fontText: { flex: 1 },
  fontName: { fontSize: 16 },
  fontSample: { fontSize: 13, marginTop: 2 },
})
