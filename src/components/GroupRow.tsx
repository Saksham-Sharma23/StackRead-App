import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import Animated, {
  FadeIn,
  FadeOut,
  scrollTo,
  useAnimatedRef,
  useFrameCallback,
  useScrollOffset,
  useSharedValue,
} from 'react-native-reanimated'

import type { FileEntry, Group } from '../types'
import type { OpenRect } from '../ui/openTransition'
import { useGroupFileIds } from '../store/selectors'
import { useLibrary } from '../store/library'
import type { Theme } from '../ui/theme'
import { Duration, Ease, layoutTransition } from '../ui/motion'
import { MoreTile } from './MoreTile'
import { DraggableCard, SLOT, type DragStrip } from './DraggableCard'
import { edgeScroll, slotsOf, type Slots } from '../ui/dragEdge'
import type { BoardSlots } from '../looks/classicBoard'

/**
 * One group: a horizontal row of cards.
 *
 * The horizontal axis is the group; the vertical axis (rows) is handled by the
 * board above. A row scrolls independently, which is the phone equivalent of the
 * desktop board's 2-D pan.
 *
 * Uses a plain `ScrollView` rather than a nested list. Groups hold tens of files,
 * not thousands, and a horizontally-virtualized list nested inside a vertical one
 * costs more in measurement complexity and gesture conflicts than it saves here.
 *
 * The vertical axis is the one that can grow without bound, so that is where
 * virtualization belongs — see `LibraryScreen`, which uses a `FlatList` for the
 * board while these rows stay plain. Keeping the horizontal axis unvirtualized
 * is what avoids nesting one virtualized list inside another.
 */

/**
 * Cards mounted before the row is expanded.
 *
 * Comfortably more than fits on screen, so the window is invisible for any row
 * of ordinary size and the "show more" tile only appears where it is earning
 * something.
 */
const INITIAL_WINDOW = 30

/** How many more each tap reveals. */
const WINDOW_STEP = 30

/**
 * Room above and below the cards inside the scrolling strip, which clips what
 * is outside it: a lifted card grows by 6%, and had its corners cut off, and it
 * throws a shadow down. Taken back from the space around the strip, so the
 * board is laid out as before.
 */
const HEADROOM = 8
const FOOTROOM = 30

interface Props {
  group: Group
  theme: Theme
  onOpenFile: (file: FileEntry, rect?: OpenRect) => void
  onFileMenu: (file: FileEntry) => void
  onAddFiles: (groupId: string) => void
  onGroupMenu: (group: Group) => void
  /** A card held and released without dragging: preview that file. */
  onPreviewFile?: (fileId: string) => void
  /** The row's slots: the look's, or Classic's own (AUDIT5 E3). */
  skin: BoardSlots
}

function GroupRowImpl({ group, theme, onOpenFile, onFileMenu, onAddFiles, onGroupMenu, onPreviewFile, skin }: Props) {
  /*
   * Ids, not entries.
   *
   * `useGroupFiles` subscribes to the whole `filesById` map, which every
   * reducer replaces — so one thumbnail landing re-ran this row's `useMemo`,
   * produced a new array, and re-rendered every card in it. On a board of
   * twenty rows an import re-rendered all of them, repeatedly
   * ([AUDIT2 §3.1](../../docs/history/AUDIT2.md)).
   *
   * The row only ever needed ids: order, count and identity. The entry is
   * subscribed by the card that draws it.
   */
  const files = useGroupFileIds(group.id)
  const renameGroup = useLibrary((s) => s.renameGroup)
  const reorderWithinGroup = useLibrary((s) => s.reorderWithinGroup)

  // A drag must not fight the row's own horizontal scroll.
  const [dragging, setDragging] = useState(false)

  /*
   * A card held at the row's edge scrolls the row under it (AUDIT7 U14). The
   * card says how hard it is pulling; one frame callback here, running only
   * while a card is lifted, moves the row and says how far it has gone, so the
   * card stays under the finger. All on the UI thread.
   */
  const stripRef = useAnimatedRef<Animated.ScrollView>()
  const offset = useScrollOffset(stripRef)
  const pull = useSharedValue(0)
  const start = useSharedValue(0)
  const scrolled = useSharedValue(0)
  const contentWidth = useSharedValue(0)
  const stripPadding = Number(skin.stripStyle?.paddingVertical ?? 0)
  const viewWidth = useSharedValue(0)
  const autoScroll = useFrameCallback(({ timeSincePreviousFrame }) => {
    if (pull.value === 0) return
    // Capped, so a stalled frame does not throw the row across the group.
    const ms = Math.min(timeSincePreviousFrame ?? 16, 48)
    // Counted from where the row stood when the card was picked up. The scroll
    // events trail this by a frame, so `offset` itself would be out of date.
    const at = start.value + scrolled.value
    const next = edgeScroll(at, pull.value, ms, contentWidth.value, viewWidth.value)
    if (next === at) return
    scrolled.value = next - start.value
    scrollTo(stripRef, next, 0, false)
  }, false)
  const handleDragState = useCallback(
    (on: boolean) => {
      setDragging(on)
      autoScroll.setActive(on)
    },
    [autoScroll],
  )

  /*
   * How many cards of this row are mounted.
   *
   * The vertical axis is virtualized (P3-4), but a row is a plain ScrollView,
   * so every card in it mounts the moment the row scrolls into view — each one
   * an expo-image instance, a `useMMKVNumber` subscription and two Reanimated
   * shared values. The docstring above says groups hold "tens of files, not
   * thousands", and that is a product assumption nothing enforces: a row with
   * 400 files mounts 400 card trees.
   *
   * A window plus a "show more" tile keeps the plain ScrollView — and therefore
   * the drag behaviour and the absence of nested virtualization — while
   * bounding what a single row can cost.
   */
  const [windowSize, setWindowSize] = useState(INITIAL_WINDOW)

  /*
   * Reset when the row changes identity.
   *
   * Without this, expanding one long row and then switching to a different
   * group would leave the new row mounted at the old row's expanded size —
   * paying the cost this exists to avoid, for a row nobody expanded.
   */
  useEffect(() => setWindowSize(INITIAL_WINDOW), [group.id])

  // The same array until the row changes: the effect below runs when it does.
  const visible = useMemo(() => (files.length > windowSize ? files.slice(0, windowSize) : files), [files, windowSize])
  const hidden = files.length - visible.length

  /*
   * Where each card stands (DraggableCard). A drag writes it first and the store
   * after, so when the store's order arrives here it already matches and nothing
   * moves; any other change, a file removed or the group sorted, moves the cards.
   */
  const slots = useSharedValue<Slots>(slotsOf(visible))
  useEffect(() => {
    slots.value = slotsOf(visible)
  }, [visible, slots])
  const strip = useMemo<DragStrip>(
    () => ({ ref: stripRef, slots, width: viewWidth, offset, start, pull, scrolled }),
    [stripRef, slots, viewWidth, offset, start, pull, scrolled],
  )

  /*
   * A drag reports the place it ended at in this row, which leaves out files in
   * their undo window. It is turned into an id here, against the same list the
   * cards were drawn from, so the store puts the file where it was dropped
   * ([AUDIT5 A5](../../AUDIT5.md)).
   *
   * Read through a ref so the callback keeps its identity: every card takes
   * it as a prop, and a new one each time the row changed would re-render
   * them all.
   */
  const filesRef = useRef(files)
  filesRef.current = files
  const handleReorder = useCallback(
    (fileId: string, to: number) => {
      const targetId = filesRef.current[to]
      if (targetId) reorderWithinGroup(group.id, fileId, targetId)
    },
    [group.id, reorderWithinGroup],
  )

  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(group.title)

  const commitTitle = useCallback(() => {
    const next = draft.trim()
    if (next && next !== group.title) renameGroup(group.id, next)
    else setDraft(group.title)
    setEditing(false)
  }, [draft, group.id, group.title, renameGroup])

  /*
   * The draft is seeded when editing starts ([AUDIT5 A12](../../AUDIT5.md)).
   * `useState(group.title)` read the title once, at mount, so a title changed
   * while the row stayed mounted (a restore that keeps group ids, say) opened
   * the editor on the old name, and saving it put the old name back.
   */
  const startEditing = useCallback(() => {
    setDraft(group.title)
    setEditing(true)
  }, [group.title])

  return (
    <Animated.View
      entering={FadeIn.duration(Duration.medium).easing(Ease.enter)}
      exiting={FadeOut.duration(Duration.medium).easing(Ease.exit)}
      // A row is the tallest thing on the board, so its collapse is the most
      // visible reflow in the app — and the most valuable layout transition.
      layout={layoutTransition()}
      style={[styles.row, skin.rowStyle]}
    >
      {/*
        One header and one rename field, whichever look draws the row: Classic
        is a skin too (AUDIT5 E3). The field used to exist twice in this file.
      */}
      <View style={styles.header}>
        <skin.GroupHeader
          group={group}
          count={files.length}
          theme={theme}
          onMenu={() => onGroupMenu(group)}
          title={
            editing ? (
              <TextInput
                value={draft}
                onChangeText={setDraft}
                onBlur={commitTitle}
                onSubmitEditing={commitTitle}
                autoFocus
                selectTextOnFocus
                returnKeyType="done"
                accessibilityLabel="Group name"
                style={[styles.title, styles.titleInput, skin.groupTitle(theme), { borderColor: theme.accent }]}
              />
            ) : (
              <Pressable onPress={startEditing} hitSlop={{ top: 12, bottom: 12 }} style={styles.titlePress} accessibilityHint="Renames the group">
                <Text style={[styles.title, { color: theme.fg }, skin.groupTitle(theme)]} numberOfLines={1}>
                  {group.title}
                </Text>
              </Pressable>
            )
          }
        />
      </View>

      <Animated.ScrollView
        ref={stripRef}
        horizontal
        onContentSizeChange={(w: number) => {
          contentWidth.value = w
        }}
        onLayout={(e) => {
          viewWidth.value = e.nativeEvent.layout.width
        }}
        scrollEventThrottle={16}
        showsHorizontalScrollIndicator={false}
        style={styles.scroller}
        contentContainerStyle={[
          styles.strip,
          skin.stripStyle,
          { paddingTop: HEADROOM + stripPadding, paddingBottom: FOOTROOM + stripPadding },
        ]}
        // Keeps the row responsive while the vertical board is also scrollable.
        directionalLockEnabled
        // Freeze the strip while a card is lifted, or the scroll view and the
        // drag would both claim the same horizontal movement.
        scrollEnabled={!dragging}
      >
        <View style={[styles.deck, { width: visible.length * SLOT }]}>
          {visible.map((fileId, i) => (
            <DraggableCard
              key={fileId}
              fileId={fileId}
              index={i}
              // The cards drawn, not all in the group: a card dropped past the last
              // one drawn would vanish behind the "+N more" tile.
              count={visible.length}
              theme={theme}
              onOpen={onOpenFile}
              onMenu={onFileMenu}
              onReorder={handleReorder}
              onDragStateChange={handleDragState}
              strip={strip}
              onPreview={onPreviewFile}
              Card={skin.Card}
            />
          ))}
        </View>
        {hidden > 0 && (
          <MoreTile
            count={hidden}
            theme={theme}
            onPress={() => setWindowSize((n) => n + WINDOW_STEP)}
          />
        )}

        <skin.AddTile theme={theme} onPress={() => onAddFiles(group.id)} />
      </Animated.ScrollView>
    </Animated.View>
  )
}

export const GroupRow = memo(GroupRowImpl)

const styles = StyleSheet.create({
  row: { marginBottom: 22 },
  titlePress: { flexShrink: 1 },
  title: { fontSize: 17, fontWeight: '600', letterSpacing: -0.2 },
  titleInput: {
    borderBottomWidth: 1.5,
    paddingVertical: 2,
    minWidth: 140,
  },
  // Over the row's headroom, so its ⋯ keeps the whole of its touch target.
  header: { zIndex: 1 },
  scroller: { marginTop: -HEADROOM, marginBottom: -FOOTROOM },
  strip: { paddingHorizontal: 16, alignItems: 'flex-start' },
  // In front of the tiles after it, for a card pulled past the end of its group.
  deck: { flexDirection: 'row', alignItems: 'flex-start', zIndex: 1 },
})
