import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import Animated, { FadeIn } from 'react-native-reanimated'

import type { FileEntry, Group } from '../types'
import { useLook, type Theme } from '../ui/theme'
import { GlyphIcon } from '../components/GlyphIcon'
import { SheetShell } from '../components/SheetShell'
import { StepButton } from '../components/StepButton'
import { formatBytes } from '../storage/formats'
import { fileSize } from '../storage/files'
import {
  FONT_SIZE_RANGE,
  LINE_HEIGHT_RANGE,
  MARGIN_RANGE,
  stepValue,
  useReaderSettings,
  type ReaderSettings,
} from '../store/readerSettings'
import { useAppearance } from '../store/appearance'
import type { IconName } from './Icon'
import { PAGE_CHOICES, READING_FONT_CHOICES, pageColors } from './readingFonts'
import { useKit } from './kit'
import { ext, face, groupTint } from './skin'
import { positionLabel, titleOf } from './text'
import { Duration, Ease } from '../ui/motion'

/**
 * The reader's own sheets: Jump to file, Switch group and Display. One of each,
 * for every look, dressed by the look's kit (AUDIT7 A2, U4).
 *
 * Classic had its own three. Its Display sheet offered five page themes where
 * the others had seven, and none of the reading fonts, and its group list was
 * plain rows of text. Reached only from the reader, so not in the startup
 * bundle.
 */

const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

/**
 * Rows arrive with a short, staggered fade as a sheet opens — 24ms apart and
 * capped at eight rows, so even a 100-file list is fully in within about a third
 * of a second. A fade only: no slide, no spring. Rows that appear later (a
 * filter narrowing and widening) take the same quick fade.
 */
const rowIn = (i: number) => FadeIn.duration(Duration.fast).easing(Ease.enter).delay(Math.min(i, 8) * 24)

/** Closes first, then acts — the same order ActionSheet uses, so a sheet never mutates state mid-slide. */
const after = (onClose: () => void, fn: () => void) => () => {
  onClose()
  requestAnimationFrame(fn)
}

function Header({ title, theme, right }: { title: string; theme: Theme; right?: ReactNode }) {
  const { fonts, kit } = useKit()
  return (
    <View style={styles.head}>
      <Text numberOfLines={1} style={[styles.title, { color: theme.fg }, kit.sheetTitle]} accessibilityRole="header">
        {title}
      </Text>
      {typeof right === 'string' ? <Text style={[styles.meta, { color: kit.onSheet(theme) }, fonts.meta]}>{right}</Text> : right}
    </View>
  )
}

/** One row of a list sheet: what leads it, its name, a check when it is the one in use, and a value. */
function PickRow({
  theme,
  order,
  lead,
  label,
  value,
  current,
  disabled,
  onPress,
}: {
  theme: Theme
  /** Position among the rows shown: the rule above it, and its turn to fade in. */
  order: number
  lead?: ReactNode
  label: string
  value: string
  current: boolean
  disabled: boolean
  onPress: () => void
}) {
  const { fonts, kit } = useKit()
  return (
    <AnimatedPressable
      entering={rowIn(order)}
      disabled={disabled}
      onPress={onPress}
      android_ripple={{ color: kit.press(theme) }}
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${value}`}
      accessibilityState={{ selected: current, disabled }}
      style={[styles.row, order > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: kit.rule(theme) }]}
    >
      {lead}
      <Text
        numberOfLines={1}
        style={[
          styles.label,
          { color: current ? theme.accent : disabled ? theme.fgFaint : theme.fg },
          current ? fonts.strong : fonts.body,
        ]}
      >
        {label}
      </Text>
      {current && <GlyphIcon name="check" glyph="✓" size={18} color={theme.accent} strokeWidth={2} />}
      <Text style={[styles.meta, { color: theme.fgDim }, fonts.meta]}>{value}</Text>
    </AnimatedPressable>
  )
}

// ------------------------------------------------------------ jump to file

export interface JumpSheetProps {
  visible: boolean
  theme: Theme
  files: FileEntry[]
  index: number
  groupId: string
  groupTitle: string
  onPick: (index: number) => void
  onClose: () => void
}

/** Below this many files the list is its own index. */
const FILTER_FROM = 9

/**
 * Jump to file: numbered rows with their sizes, the current file marked, and a
 * filter for the 100-file groups the flat list made hard to use.
 */
export function JumpSheet({ visible, theme, files, index, groupId, groupTitle, onPick, onClose }: JumpSheetProps) {
  const { fonts, kit } = useKit()
  const [filter, setFilter] = useState('')
  useEffect(() => {
    if (visible) setFilter('')
  }, [visible])

  const rows = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return files
      .map((f, i) => ({ f, i, title: titleOf(f) }))
      .filter((r) => !q || r.title.toLowerCase().includes(q) || r.f.name.toLowerCase().includes(q))
  }, [files, filter])

  return (
    <SheetShell visible={visible} theme={theme} onClose={onClose}>
      <Header title="Jump to file" theme={theme} right={`${files.length} file${files.length === 1 ? '' : 's'}`} />
      <View style={styles.groupLine}>
        {ext(theme) && <View style={[styles.dot, { backgroundColor: groupTint(theme, groupId) }]} />}
        <Text numberOfLines={1} style={[styles.groupName, { color: kit.onSheet(theme) }, fonts.body]}>
          {groupTitle}
        </Text>
      </View>
      {files.length >= FILTER_FROM && (
        <View style={[styles.filter, kit.field(theme)]}>
          <GlyphIcon name="search" glyph="⌕" size={16} color={theme.fgFaint} />
          <TextInput
            value={filter}
            onChangeText={setFilter}
            placeholder="Filter this group"
            placeholderTextColor={theme.fgFaint}
            accessibilityLabel="Filter this group"
            style={[styles.filterInput, { color: theme.fg }, fonts.body]}
            autoCorrect={false}
            autoCapitalize="none"
            selectionColor={theme.accent}
          />
        </View>
      )}
      <ScrollView style={styles.list} contentContainerStyle={styles.listContent} bounces={false} keyboardShouldPersistTaps="handled">
        <View style={kit.panel(theme)}>
          {rows.map(({ f, i, title }, order) => (
            <PickRow
              key={f.id}
              theme={theme}
              order={order}
              lead={
                <Text style={[styles.no, { color: i === index ? theme.accent : theme.fgDim }, fonts.meta]}>{positionLabel(i)}</Text>
              }
              label={title}
              // `size` is backfilled at launch (AUDIT5 A13); the stat is the
              // fallback for the moments before that has run.
              value={formatBytes(f.size ?? fileSize(f))}
              current={i === index}
              disabled={i === index}
              onPress={after(onClose, () => onPick(i))}
            />
          ))}
          {rows.length === 0 && <Text style={[styles.empty, { color: theme.fgDim }, fonts.body]}>No files match</Text>}
        </View>
      </ScrollView>
    </SheetShell>
  )
}

// ------------------------------------------------------------ switch group

export interface GroupSheetProps {
  visible: boolean
  theme: Theme
  groups: Group[]
  counts: Record<string, number>
  currentId: string
  onPick: (groupId: string) => void
  onClose: () => void
}

export function GroupSheet({ visible, theme, groups, counts, currentId, onPick, onClose }: GroupSheetProps) {
  const { kit } = useKit()
  return (
    <SheetShell visible={visible} theme={theme} onClose={onClose}>
      <Header title="Switch group" theme={theme} />
      <ScrollView style={styles.list} contentContainerStyle={styles.listContent} bounces={false}>
        <View style={kit.panel(theme)}>
          {groups.map((g, order) => {
            const count = counts[g.id] ?? 0
            const current = g.id === currentId
            return (
              <PickRow
                key={g.id}
                theme={theme}
                order={order}
                lead={ext(theme) && <View style={[styles.chip, { backgroundColor: groupTint(theme, g.id) }]} />}
                label={g.title}
                value={count === 0 ? 'Empty' : String(count)}
                current={current}
                // Switching into an empty group would show nothing.
                disabled={current || count === 0}
                onPress={after(onClose, () => onPick(g.id))}
              />
            )
          })}
        </View>
      </ScrollView>
    </SheetShell>
  )
}

// ----------------------------------------------------------------- display

type Stepped = 'fontSize' | 'lineHeight' | 'margin'

const STEPPERS: Record<
  Stepped,
  {
    title: string
    icon: IconName
    range: { min: number; max: number; step: number }
    less: string
    more: string
    show: (value: number) => string
  }
> = {
  fontSize: { title: 'Size', icon: 'type', range: FONT_SIZE_RANGE, less: 'Smaller text', more: 'Larger text', show: String },
  lineHeight: {
    title: 'Line spacing',
    icon: 'spacing',
    range: LINE_HEIGHT_RANGE,
    less: 'Less line spacing',
    more: 'More line spacing',
    show: (v) => v.toFixed(2).replace(/0$/, ''),
  },
  margin: { title: 'Margins', icon: 'margins', range: MARGIN_RANGE, less: 'Narrower margins', more: 'Wider margins', show: String },
}

function Stepper({ name, theme }: { name: Stepped; theme: Theme }) {
  const { fonts, kit } = useKit()
  const value = useReaderSettings((s: ReaderSettings) => s[name])
  const set = useReaderSettings((s) => s.set)
  const { title, icon, range, less, more, show } = STEPPERS[name]
  const step = (by: 1 | -1) => set(name, stepValue(value, by, range))
  return (
    <View style={styles.block}>
      <Text style={[styles.section, { color: kit.onSheet(theme) }, fonts.medium]}>{title}</Text>
      <View style={[styles.stepper, kit.panel(theme)]}>
        {/* Off at the end of the range: a button that does nothing looks broken (AUDIT7 U4). */}
        <StepButton theme={theme} icon="minus" glyph="−" label={less} disabled={value <= range.min} onPress={() => step(-1)} />
        <View style={styles.stepMid}>
          <GlyphIcon name={icon} size={16} color={theme.fgDim} />
          <Text style={[styles.stepValue, { color: theme.fg }, fonts.meta]} accessibilityLiveRegion="polite">
            {show(value)}
          </Text>
        </View>
        <StepButton theme={theme} icon="plus" glyph="+" label={more} disabled={value >= range.max} onPress={() => step(1)} />
      </View>
    </View>
  )
}

/** How the page reads: font, size, line spacing, margins and page colour. */
export function DisplaySheet({ visible, theme, onClose }: { visible: boolean; theme: Theme; onClose: () => void }) {
  const { fonts, kit, corner } = useKit()
  // Swatches show the page the look will draw: Classic has its own.
  const classic = useLook() === 'classic'
  const page = useReaderSettings((s) => s.theme)
  const set = useReaderSettings((s) => s.set)
  const reset = useReaderSettings((s) => s.reset)
  const readingFont = useAppearance((a) => a.readingFont)
  const setAppearance = useAppearance((a) => a.set)

  return (
    <SheetShell visible={visible} theme={theme} onClose={onClose}>
      <Header
        title="Display"
        theme={theme}
        right={
          <Pressable
            onPress={() => {
              reset()
              setAppearance('readingFont', 'default')
            }}
            accessibilityRole="button"
            accessibilityLabel="Reset display settings"
            style={styles.reset}
          >
            {/* On a panel, as all coloured text is: the sheet itself may be glass. */}
            <View style={[kit.panel(theme), styles.resetChip]}>
              <Text style={[styles.resetText, { color: theme.accent }, fonts.medium]}>Reset</Text>
            </View>
          </Pressable>
        }
      />
      {/* Scrolls when it must: with large system text, or the phone on its side, it is taller than the screen. */}
      <ScrollView style={styles.list} contentContainerStyle={styles.display} bounces={false}>
        <View style={styles.block}>
          <Text style={[styles.section, { color: kit.onSheet(theme) }, fonts.medium]}>Font</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.fontRow}>
            {READING_FONT_CHOICES.map((c) => {
              const selected = c.font === readingFont
              return (
                <Pressable
                  key={c.font}
                  onPress={() => setAppearance('readingFont', c.font)}
                  accessibilityRole="button"
                  accessibilityLabel={`${c.label} font`}
                  accessibilityState={{ selected }}
                  style={[styles.fontChip, kit.panel(theme), { borderColor: selected ? theme.accent : 'transparent', borderRadius: corner }]}
                >
                  <Text style={[styles.fontAa, { color: theme.fg }, c.preview ? face(c.preview) : null]}>Aa</Text>
                  <Text numberOfLines={1} style={[styles.choiceName, { color: selected ? theme.accent : theme.fgDim }, fonts.meta]}>
                    {c.label}
                  </Text>
                </Pressable>
              )
            })}
          </ScrollView>
        </View>

        <Stepper name="fontSize" theme={theme} />
        <View style={styles.twoCol}>
          <Stepper name="lineHeight" theme={theme} />
          <Stepper name="margin" theme={theme} />
        </View>

        <View style={styles.block}>
          <Text style={[styles.section, { color: kit.onSheet(theme) }, fonts.medium]}>Page</Text>
          <View style={[kit.panel(theme), styles.pages]}>
            {PAGE_CHOICES.map(({ key, label }) => {
              const selected = key === page
              const palette = key === 'system' ? null : pageColors(key, classic, theme)
              return (
                <Pressable
                  key={key}
                  onPress={() => set('theme', key)}
                  accessibilityRole="button"
                  accessibilityLabel={`${label} page`}
                  accessibilityState={{ selected }}
                  style={styles.page}
                >
                  <View
                    style={[
                      styles.pageDot,
                      {
                        backgroundColor: palette ? palette.page : pageColors('light', classic, theme).page,
                        borderColor: selected ? theme.accent : theme.border,
                        borderWidth: selected ? 2.5 : 1,
                      },
                    ]}
                  >
                    {palette ? (
                      <Text style={[styles.pageA, { color: palette.ink }]}>A</Text>
                    ) : (
                      <View style={[styles.pageHalf, { backgroundColor: pageColors('dark', classic, theme).page }]} />
                    )}
                  </View>
                  <Text numberOfLines={1} style={[styles.choiceName, { color: selected ? theme.accent : theme.fgDim }, fonts.meta]}>
                    {label}
                  </Text>
                </Pressable>
              )
            })}
          </View>
        </View>
        <Text style={[styles.note, { color: kit.onSheet(theme) }, fonts.body]}>
          Fonts and page colours apply to text documents; PDFs keep their own.
        </Text>
      </ScrollView>
    </SheetShell>
  )
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 40, paddingHorizontal: 20, paddingBottom: 6 },
  title: { flexShrink: 1 },
  list: { flexGrow: 0 },
  // Rows sit in a rounded panel, inset from the sheet's edge, as in ActionSheet.
  listContent: { paddingHorizontal: 14, paddingBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, minHeight: 52, paddingVertical: 6 },
  label: { fontSize: 16, flex: 1, minWidth: 0 },
  meta: { fontSize: 13, fontVariant: ['tabular-nums'], flexShrink: 0 },
  empty: { fontSize: 14, padding: 16, textAlign: 'center' },

  groupLine: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 20, marginTop: -4, marginBottom: 10 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  groupName: { fontSize: 14, flexShrink: 1 },
  filter: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 14, marginBottom: 8, minHeight: 48, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12 },
  filterInput: { flex: 1, fontSize: 15, paddingVertical: 0, minHeight: 48 },
  no: { fontSize: 13, minWidth: 24, fontVariant: ['tabular-nums'] },
  chip: { width: 12, height: 12, borderRadius: 3 },

  reset: { minHeight: 48, minWidth: 48, alignItems: 'flex-end', justifyContent: 'center' },
  resetChip: { paddingHorizontal: 14, paddingVertical: 6 },
  resetText: { fontSize: 15 },
  display: { paddingHorizontal: 14, gap: 14, paddingBottom: 8 },
  block: { flex: 1, gap: 6 },
  section: { fontSize: 13, paddingHorizontal: 6 },
  fontRow: { gap: 8 },
  fontChip: { width: 84, paddingVertical: 8, paddingHorizontal: 4, alignItems: 'center', borderWidth: 2 },
  fontAa: { fontSize: 22, lineHeight: 28 },
  choiceName: { fontSize: 12 },
  stepper: { flexDirection: 'row', alignItems: 'center' },
  stepMid: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  stepValue: { fontSize: 15, fontVariant: ['tabular-nums'] },
  twoCol: { flexDirection: 'row', gap: 10 },
  pages: { flexDirection: 'row', paddingVertical: 10, paddingHorizontal: 4 },
  page: { flex: 1, minHeight: 60, alignItems: 'center', justifyContent: 'center', gap: 6 },
  pageDot: { width: 38, height: 38, borderRadius: 19, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  pageA: { fontSize: 14, fontWeight: '600' },
  pageHalf: { position: 'absolute', right: 0, top: 0, bottom: 0, width: '50%' },
  note: { fontSize: 13, lineHeight: 18, paddingHorizontal: 6 },
})
