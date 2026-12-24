import { memo, useEffect } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import Animated, {
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated'
import { Image } from 'expo-image'

import { cardLabel } from '../components/cardLabel'
import { PageScrubber } from '../components/PageScrubber'
import { thumbUri } from '../storage/paths'
import { useLastRead } from '../store/lastRead'
import { CARD, type Theme } from '../ui/theme'
import { usePressAnimation } from '../ui/usePressAnimation'
import { Duration, Ease, Timing } from '../ui/motion'
import type { FileFormat } from '../types'
import { folioTheme, luminance } from './appearance'
import { useReaderSettings } from '../store/readerSettings'
import { isWebViewFormat } from '../renderers/types'
import { lookPageColors } from './readingFonts'
import { Icon } from './Icon'
import { makeLayout } from './layout'
import { getShownProgress, setShownProgress } from './shownProgress'
import {
  face,
  type BoardHeaderProps,
  type FabProps,
  type GroupHeaderProps,
  type LookCardProps,
  type LookFonts,
  type ReaderBottomProps,
  type ReaderTopProps,
  type Skin,
} from './skin'
import { useSideRoom } from '../ui/sideRoom'
import { StatusIcons } from '../ui/StatusIcons'
import { coverTitleSize, titleOf } from './text'
import { useCard } from './useCard'
import { toneOf as tone, type Tone } from './folioTones'
import { FOLIO_KIT } from './folioKit'

/**
 * FOLIO — the default look, Apple-style, in light and dark (Appearance →
 * Automatic / Light / Dark). Design: the "StackRead — new look" canvas.
 *
 * Built on the shared layout (layout.tsx) for everything it does not redraw,
 * and takes the same sheets, menus and search as every look through its kit
 * (folioKit.ts). What Folio redraws is presentation only:
 *
 * - a large "Library" title with one round ⋯ button;
 * - covers set in type (or the real cover, when the file has one) at the
 *   shared card slot, so drag-to-reorder maths is untouched (CARD.width + gap);
 * - a floating Add button that opens the same add / new-group choices;
 * - a floating reader bar, Back · File ▾ · Group ▾ · ⋯, the same pickers and
 *   menu as every look, and a bottom capsule with page, progress and the group's dots.
 *
 * Type is Geist (UI) and Source Serif 4 (covers): both already bundled, so the
 * look needs no native rebuild.
 */

const FONTS: LookFonts = {
  display: face('Geist-SemiBold'),
  title: face('Geist-SemiBold'),
  strong: face('Geist-SemiBold'),
  body: face('Geist-Regular'),
  medium: face('Geist-Medium'),
  meta: face('Geist-Regular'),
  metaStrong: face('Geist-Medium'),
}
const SERIF = face('SourceSerif4-Regular')
const CORNER = 14
/** Cover corner — a little tighter than panels, like a book's. */
const COVER_R = 12

const base = makeLayout({ fonts: FONTS, corner: CORNER })

const toneOf = (theme: Theme, format: FileFormat): Tone => tone(theme.dark, format)
/** A cover whose paper is dark gets light overlays (menu dot, progress), and the reverse. */
const isDarkTone = (t: Tone) => luminance(t[0]) < 0.3

// Soft, layered shadows (RN's `boxShadow`, New Architecture). Invisible on
// black, which is right: dark mode separates with surfaces, not shadows.
const LIFT = '0px 1px 2px rgba(0,0,0,0.06), 0px 6px 16px rgba(0,0,0,0.07)'
const FLOAT = '0px 1px 2px rgba(0,0,0,0.06), 0px 10px 28px rgba(0,0,0,0.12)'

const COVER_H = CARD.height
// Return-to-board timings, as the shared card (layout.tsx) explains.
const GROW_DELAY = 220
const RING_HOLD = 450
const RING_WINDOW = 1200

const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

const s = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  round: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },

  headRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 12, paddingTop: 10 },
  caption: { ...FONTS.medium, fontSize: 13 },
  large: { ...FONTS.display, fontSize: 34, lineHeight: 41, letterSpacing: -0.9 },

  groupHead: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 20, paddingRight: 8, paddingTop: 6, paddingBottom: 4 },
  count: { ...FONTS.medium, fontSize: 15 },
  groupMenu: { marginLeft: 'auto', width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },

  slot: { width: CARD.width, marginRight: CARD.gap, gap: 8 },
  cover: { width: CARD.width, height: COVER_H, borderRadius: COVER_R, overflow: 'hidden', padding: 12, paddingBottom: 15, justifyContent: 'space-between' },
  coverImg: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  badge: { ...FONTS.metaStrong, fontSize: 12, letterSpacing: 0.4, opacity: 0.8 },
  badgePill: { alignSelf: 'flex-start', paddingHorizontal: 7, paddingVertical: 3, borderRadius: 7, backgroundColor: 'rgba(0,0,0,0.45)' },
  badgeOnImg: { ...FONTS.metaStrong, fontSize: 12, letterSpacing: 0.4, color: '#FFFFFF' },
  coverTitle: { ...SERIF, letterSpacing: -0.2 },
  track: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 3 },
  fill: { height: 3 },
  menuHit: { position: 'absolute', top: -2, right: -2, width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  menuDot: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  name: { ...FONTS.strong, fontSize: 13, letterSpacing: -0.1, paddingHorizontal: 2 },
  meta: { ...FONTS.meta, fontSize: 12, paddingHorizontal: 2, marginTop: -6 },
  ring: { position: 'absolute', top: -3, left: -3, width: CARD.width + 6, height: COVER_H + 6, borderRadius: COVER_R + 3, borderWidth: 2 },

  addTile: { width: CARD.width, height: COVER_H, marginRight: CARD.gap, borderRadius: COVER_R, borderWidth: 1.5, borderStyle: 'dashed', alignItems: 'center', justifyContent: 'center', gap: 6 },
  addText: { ...FONTS.medium, fontSize: 12 },
  newGroup: { flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center', marginHorizontal: 20, marginTop: 6, height: 50, borderRadius: CORNER, borderWidth: 1.5, borderStyle: 'dashed' },
  newGroupText: { ...FONTS.medium, fontSize: 15 },

  fabWrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  fab: { height: 50, paddingLeft: 18, paddingRight: 22, borderRadius: 25, flexDirection: 'row', alignItems: 'center', gap: 8 },
  fabText: { ...FONTS.strong, fontSize: 15 },

  rScrim: { position: 'absolute', top: 0, left: 0, right: 0 },
  rTop: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingBottom: 8 },
  pill: { height: 48, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  side: { width: 44 },
  picker: { flex: 1, minWidth: 0, flexDirection: 'row', gap: 6, paddingHorizontal: 12 },
  pickText: { flex: 1, minWidth: 0, gap: 1 },
  pickLabel: { ...FONTS.metaStrong, fontSize: 10, letterSpacing: 0.5 },
  pickValue: { ...FONTS.strong, fontSize: 13.5, letterSpacing: -0.15 },

  rBottom: { gap: 10 },
  nextChip: { alignSelf: 'flex-end', flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7, paddingLeft: 12, paddingRight: 8, borderRadius: 16, maxWidth: '80%' },
  nextText: { alignItems: 'flex-end', flexShrink: 1 },
  nextLabel: { ...FONTS.medium, fontSize: 11 },
  nextName: { ...FONTS.strong, fontSize: 13, letterSpacing: -0.1 },
  nextCover: { width: 22, height: 30, borderRadius: 4, overflow: 'hidden' },
  lastChip: { alignSelf: 'flex-end', paddingHorizontal: 14, paddingVertical: 9, borderRadius: 16 },
  capsule: { height: 54, borderRadius: 27, flexDirection: 'row', alignItems: 'center', gap: 14, paddingLeft: 20, paddingRight: 18 },
  pageNo: { ...FONTS.strong, fontSize: 13, fontVariant: ['tabular-nums'] },
  dotsPill: { alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 11, paddingVertical: 8, borderRadius: 12 },
  dot: { height: 6, borderRadius: 3 },
  dotsText: { ...FONTS.metaStrong, fontSize: 12, fontVariant: ['tabular-nums'] },
})

/**
 * Translucent page-coloured surface for the reader's floating chrome. A tint,
 * not Glass: nothing in the reader blurs (ui/Glass.tsx, NoGlassBlur).
 */
const glass = (theme: Theme) => ({
  backgroundColor: theme.dark ? 'rgba(28,28,30,0.92)' : 'rgba(255,255,255,0.92)',
  boxShadow: theme.dark ? undefined : FLOAT,
  borderWidth: theme.dark ? StyleSheet.hairlineWidth : 0,
  borderColor: theme.border,
})

// ------------------------------------------------------------------- board

function BoardHeader({ theme, fileCount, groupCount, onMenu }: BoardHeaderProps) {
  return (
    <View style={s.headRow}>
      <View style={s.flex}>
        <Text style={[s.caption, { color: theme.fgDim }]}>
          {fileCount === 0
            ? 'No files yet'
            : `${fileCount} file${fileCount === 1 ? '' : 's'} · ${groupCount} group${groupCount === 1 ? '' : 's'}`}
        </Text>
        <Text style={[s.large, { color: theme.fg }]} accessibilityRole="header">
          Library
        </Text>
      </View>
      <Pressable
        onPress={onMenu}
        hitSlop={6}
        style={[s.round, { backgroundColor: theme.surface, boxShadow: theme.dark ? undefined : LIFT }]}
        accessibilityRole="button"
        accessibilityLabel="Library options"
      >
        <Icon name="more" size={20} color={theme.fg} />
      </Pressable>
    </View>
  )
}

function GroupHeader({ group, count, theme, title, onMenu }: GroupHeaderProps) {
  return (
    <View style={s.groupHead}>
      <View style={{ flexShrink: 1 }}>{title}</View>
      <Text style={[s.count, { color: theme.fgFaint }]}>{count === 0 ? 'Empty' : count}</Text>
      <Pressable onPress={onMenu} hitSlop={4} style={s.groupMenu} accessibilityLabel={`Options for group ${group.title}`}>
        <Icon name="more" size={20} color={theme.fgDim} />
      </Pressable>
    </View>
  )
}

const groupTitle = (theme: Theme) => ({ ...FONTS.title, fontSize: 20, letterSpacing: -0.4, color: theme.fg })

function statusOf(p: number): string {
  if (p >= 100) return 'Finished'
  if (p > 0) return `${Math.round(p)}%`
  return 'New'
}

function FolioCardImpl({ fileId, theme, onOpen, onMenu }: LookCardProps) {
  const c = useCard(fileId, onOpen)
  const press = usePressAnimation()
  const p = c.progress

  // Progress grows from what this card last showed — see layout.tsx's card.
  const fill = useSharedValue(getShownProgress(fileId) ?? p)
  useEffect(() => {
    const from = getShownProgress(fileId)
    setShownProgress(fileId, p)
    fill.value = from !== undefined && from !== p ? withDelay(GROW_DELAY, withTiming(p, Timing.standard)) : p
  }, [fileId, p, fill])
  const fillStyle = useAnimatedStyle(() => ({ width: `${fill.value}%` }))

  // The brief ring on the card you just came back from.
  const returnedAt = useLastRead((st) => (st.id === fileId ? st.returnedAt : 0))
  const ring = useSharedValue(0)
  useEffect(() => {
    if (!returnedAt || Date.now() - returnedAt > RING_WINDOW) return
    ring.value = withSequence(
      withTiming(1, Timing.enter),
      withDelay(RING_HOLD, withTiming(0, { duration: Duration.slow, easing: Ease.standard })),
    )
  }, [returnedAt, ring])
  const ringStyle = useAnimatedStyle(() => ({ opacity: ring.value }))

  if (!c.entry) return null
  const tone = toneOf(theme, c.file.format)
  const hasCover = !!c.file.thumb
  const darkCover = hasCover || isDarkTone(tone)
  return (
    <View style={s.slot}>
      <Animated.View pointerEvents="none" style={[s.ring, { borderColor: theme.accent }, ringStyle]} />
      <AnimatedPressable
        ref={c.ref}
        onPress={c.open}
        accessibilityRole="button"
        accessibilityLabel={cardLabel(c.format, c.title, p)}
        accessibilityHint="Opens the file. The options button on the cover has more."
        {...press.pressProps}
        style={[s.cover, { backgroundColor: tone[0], boxShadow: theme.dark ? undefined : LIFT }, press.animatedStyle]}
      >
        {hasCover ? (
          <>
            <Image
              source={{ uri: thumbUri(c.file.thumb!) }}
              style={s.coverImg}
              contentFit="cover"
              recyclingKey={c.file.id}
              placeholder={c.file.thumbhash ? { thumbhash: c.file.thumbhash } : undefined}
              transition={120}
            />
            <View style={s.badgePill}>
              <Text style={s.badgeOnImg}>{c.format}</Text>
            </View>
          </>
        ) : (
          <>
            <Text style={[s.badge, { color: tone[1] }]}>{c.format}</Text>
            <Text numberOfLines={4} style={[s.coverTitle, coverTitleSize(c.title, CARD.width - 24), { color: tone[1] }]}>
              {c.title}
            </Text>
          </>
        )}
        {p > 0 && (
          /*
           * A real cover can be any colour — most PDF first pages are white — so
           * its line is the accent on a dark track, readable on either. A cover
           * set in type knows its own paper and picks the contrast from that.
           */
          <View
            style={[
              s.track,
              { backgroundColor: hasCover ? 'rgba(0,0,0,0.28)' : darkCover ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.07)' },
            ]}
          >
            <Animated.View
              style={[s.fill, { backgroundColor: hasCover || !darkCover ? theme.accent : '#FFFFFF' }, fillStyle]}
            />
          </View>
        )}
      </AnimatedPressable>
      <Pressable onPress={() => onMenu(c.file)} style={s.menuHit} accessibilityLabel={`Options for ${c.title}`}>
        <View style={[s.menuDot, { backgroundColor: darkCover ? 'rgba(0,0,0,0.38)' : 'rgba(255,255,255,0.72)' }]}>
          <Icon name="more" size={15} color={darkCover ? '#FFFFFF' : '#1D1D1F'} strokeWidth={2.2} />
        </View>
      </Pressable>
      <Text numberOfLines={1} style={[s.name, { color: theme.fg }]}>
        {c.title}
      </Text>
      <Text numberOfLines={1} style={[s.meta, { color: theme.fgDim }]}>
        {`${c.format} · ${statusOf(p)}`}
      </Text>
    </View>
  )
}

function AddTile({ theme, onPress }: { theme: Theme; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[s.addTile, { borderColor: theme.border }]} accessibilityRole="button" accessibilityLabel="Add files to this group">
      <Icon name="plus" size={22} color={theme.fgDim} />
      <Text style={[s.addText, { color: theme.fgDim }]}>Add files</Text>
    </Pressable>
  )
}

function NewGroup({ theme, onPress }: { theme: Theme; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[s.newGroup, { borderColor: theme.border }]} accessibilityRole="button">
      <Icon name="plus" size={18} color={theme.fgDim} />
      <Text style={[s.newGroupText, { color: theme.fgDim }]}>New group</Text>
    </Pressable>
  )
}

function Fab({ theme, bottomInset, onPress }: FabProps) {
  const press = usePressAnimation()
  return (
    <View pointerEvents="box-none" style={[s.fabWrap, { bottom: bottomInset + 22 }]}>
      <AnimatedPressable
        onPress={onPress}
        {...press.pressProps}
        accessibilityRole="button"
        accessibilityLabel="Add files or a new group"
        style={[s.fab, { backgroundColor: theme.fg, boxShadow: '0px 10px 28px rgba(0,0,0,0.24)' }, press.animatedStyle]}
      >
        <Icon name="plus" size={18} color={theme.bg} strokeWidth={2.4} />
        <Text style={[s.fabText, { color: theme.bg }]}>Add</Text>
      </AnimatedPressable>
    </View>
  )
}

// ------------------------------------------------------------------ reader

/**
 * The theme the reader's floating bars draw in: the app's, unless the page
 * under them is the other way round. A Night page in light mode would
 * otherwise sit under white bars, and a Paper page in dark mode under black
 * ones. Only documents take the reader's page colour; a PDF or an image sits
 * on the app's own gutter, so its bars keep the app's theme.
 */
function useChromeTheme(theme: Theme, format: FileFormat | undefined): Theme {
  const page = useReaderSettings((st) => st.theme)
  if (!format || !isWebViewFormat(format)) return theme
  const pageDark = luminance(lookPageColors(page, theme.dark).page) < 0.2
  return pageDark === theme.dark ? theme : folioTheme(pageDark)
}

/*
 * The reader's top bar: Back · File ▾ · Group ▾ · ⋯ — the same four controls,
 * callbacks and sheets as every look, drawn as floating pills over the page.
 */
function Picker({ theme, label, value, onPress, a11y }: { theme: Theme; label: string; value: string; onPress: () => void; a11y: string }) {
  return (
    <Pressable onPress={onPress} style={[s.pill, s.picker, glass(theme)]} accessibilityRole="button" accessibilityLabel={`${a11y}: ${value}`}>
      <View style={s.pickText}>
        <Text style={[s.pickLabel, { color: theme.fgDim }]}>{label}</Text>
        <Text numberOfLines={1} style={[s.pickValue, { color: theme.fg }]}>
          {value}
        </Text>
      </View>
      <Icon name="down" size={13} color={theme.fgDim} strokeWidth={2.4} />
    </Pressable>
  )
}

function ReaderTop(p: ReaderTopProps) {
  const theme = useChromeTheme(p.theme, p.file.format)
  const sides = useSideRoom(12)
  return (
    <View pointerEvents="box-none" style={[s.rTop, sides, { paddingTop: p.insetTop + 8 }]}>
      {/* The page's colour decides the bars, so it decides the clock over them too (AUDIT7 U7). */}
      <StatusIcons light={theme.dark} covered={p.immersive} />
      {/*
        And something under it to be read against. A PDF or a picture has its own
        paper whatever the app's theme, and Folio's bar is only pills: white
        icons on a white page were a missing clock.
      */}
      <View
        pointerEvents="none"
        style={[s.rScrim, { height: p.insetTop + 28, experimental_backgroundImage: theme.dark ? SCRIM_DARK : SCRIM_LIGHT }]}
      />
      <Pressable onPress={p.onBack} hitSlop={4} style={[s.pill, s.side, glass(theme)]} accessibilityRole="button" accessibilityLabel="Back to library">
        <Icon name="back" size={20} color={theme.fg} strokeWidth={2.2} />
      </Pressable>
      <Picker theme={theme} label="FILE" value={titleOf(p.file)} onPress={p.onFile} a11y="Jump to file" />
      <Picker theme={theme} label="GROUP" value={p.groupTitle} onPress={p.onGroup} a11y="Switch group" />
      <Pressable onPress={p.onMenu} hitSlop={4} style={[s.pill, s.side, glass(theme)]} accessibilityRole="button" accessibilityLabel="More options">
        <Icon name="more" size={20} color={theme.fg} />
      </Pressable>
    </View>
  )
}

/* Held under the icons, gone by the pills. */
const SCRIM_DARK = 'linear-gradient(to bottom, rgba(0,0,0,0.62), rgba(0,0,0,0.5) 50%, rgba(0,0,0,0))'
const SCRIM_LIGHT = 'linear-gradient(to bottom, rgba(255,255,255,0.72), rgba(255,255,255,0.6) 50%, rgba(255,255,255,0))'

/** Above this many files the dots become "3 / 12": a row of 40 dots is noise. */
const MAX_DOTS = 7

function Dot({ i, swipe, theme }: { i: number; swipe: SharedValue<number>; theme: Theme }) {
  const style = useAnimatedStyle(() => {
    // 1 when the pager sits on this file, falling to 0 a file away — so the
    // long dot slides with the finger rather than jumping on commit.
    const t = Math.max(0, 1 - Math.abs(swipe.value - i))
    return { width: interpolate(t, [0, 1], [6, 18]), opacity: interpolate(t, [0, 1], [0.3, 1]) }
  })
  return <Animated.View style={[s.dot, { backgroundColor: theme.fg }, style]} />
}

function ReaderBottom({ theme: appTheme, insetBottom, files, index, fileId, swipe, onPickFile, onSeekingChange }: ReaderBottomProps) {
  const theme = useChromeTheme(appTheme, files[index]?.format)
  const next = files[index + 1]
  const many = files.length > MAX_DOTS
  const sides = useSideRoom(14)
  return (
    <View style={[s.rBottom, sides, { paddingBottom: insetBottom + 12 }]} pointerEvents="box-none">
      {next ? (
        <View style={[s.nextChip, glass(theme)]} accessibilityLabel={`Swipe left for ${titleOf(next)}`}>
          <View style={s.nextText}>
            <Text style={[s.nextLabel, { color: theme.fgDim }]}>Swipe for next</Text>
            <Text numberOfLines={1} style={[s.nextName, { color: theme.fg }]}>
              {titleOf(next)}
            </Text>
          </View>
          <View style={[s.nextCover, { backgroundColor: toneOf(theme, next.format)[0], borderWidth: StyleSheet.hairlineWidth, borderColor: theme.border }]}>
            {next.thumb ? <Image source={{ uri: thumbUri(next.thumb) }} style={s.coverImg} contentFit="cover" recyclingKey={next.id} /> : null}
          </View>
        </View>
      ) : files.length > 1 ? (
        <View style={[s.lastChip, glass(theme)]}>
          <Text style={[s.nextLabel, { color: theme.fgDim }]}>Last file in this group</Text>
        </View>
      ) : null}
      {/*
        The group's files, in their own row above the page bar — where Classic
        puts its dots — so the bar is about the page and this is about the file.
      */}
      {files.length > 1 ? (
        <View style={[s.dotsPill, glass(theme)]} accessibilityLabel={`File ${index + 1} of ${files.length} in this group`}>
          {many ? (
            <Text style={[s.dotsText, { color: theme.fg }]}>{`${index + 1} / ${files.length}`}</Text>
          ) : (
            files.map((f, i) => <Dot key={f.id} i={i} swipe={swipe} theme={theme} />)
          )}
        </View>
      ) : null}
      {/*
        The page bar is a control: drag or tap to go to a page (or, for a
        document without pages, to a file of the group). See PageScrubber.
      */}
      <View style={[s.capsule, glass(theme)]}>
        <PageScrubber
          fileId={fileId}
          swipe={swipe}
          fileIndex={index}
          fileCount={files.length}
          labelStyle={s.pageNo}
          colors={{
            fg: theme.fg,
            fgDim: theme.fgDim,
            track: theme.border,
            fill: theme.accent,
            knob: theme.dark ? theme.fg : '#FFFFFF',
          }}
          onPickFile={onPickFile}
          onSeekingChange={onSeekingChange}
        />
      </View>
    </View>
  )
}

export const folioSkin: Skin = {
  ...base,
  kit: FOLIO_KIT,
  headerStyle: { paddingHorizontal: 20, marginBottom: 10 },
  BoardHeader,
  GroupHeader,
  groupTitle,
  rowStyle: { marginBottom: 18 },
  // Vertical room for the return ring, which sits 3px outside its cover.
  stripStyle: { paddingHorizontal: 20, paddingVertical: 4 },
  Card: memo(FolioCardImpl),
  AddTile,
  NewGroup,
  Fab,
  ReaderTop,
  // 8 above the pills + 48 pill + 8 below: see s.rTop and s.pill.
  readerTopHeight: 64,
  ReaderBottom,
}
