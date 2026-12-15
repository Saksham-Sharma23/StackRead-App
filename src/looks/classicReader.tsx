import { useMemo } from 'react'
import { StyleSheet, View } from 'react-native'

import { ActionSheet, type SheetAction } from '../components/ActionSheet'
import { Dropdown } from '../components/Dropdown'
import { PageDots } from '../components/PageDots'
import { PageScrubber } from '../components/PageScrubber'
import { ReaderSettingsSheet } from '../components/ReaderSettingsSheet'
import { ToolButton } from '../components/ToolButton'
import { fileSize } from '../storage/files'
import { formatBytes } from '../storage/formats'
import { usePageNav } from '../store/pageNav'
import type { ReaderBottomProps, ReaderTopProps, Skin } from './skin'
import type { GroupSheetProps, JumpSheetProps } from './sheets'

/**
 * Classic's reader chrome, as a skin (AUDIT5 E3).
 *
 * The reader used to branch on every slot: `skin ? <skin.ReaderTop/> : <the
 * Classic bar, inline>`, and the same for the bottom bar and three sheets.
 * Two copies of each, so a fix to one look's bar or sheet could miss Classic's,
 * the bug class CLAUDE.md §6 records for the sanitisers. Classic is now one
 * more implementation of the same slots, and the reader renders `slots.X`
 * with no branch. What Classic draws is unchanged: these are the inline
 * blocks moved, with their styles.
 *
 * The reader's half only. The board's half (`classicBoard.tsx`) is separate,
 * so the board, which is in the startup bundle, does not pull in reader code.
 */
export type ReaderSlots = Pick<Skin, 'ReaderTop' | 'ReaderBottom' | 'JumpSheet' | 'GroupSheet' | 'DisplaySheet'>

function ClassicReaderTop({ insetTop, file, groupTitle, onBack, onFile, onGroup, onMenu }: ReaderTopProps) {
  return (
    <View style={[styles.topBar, { paddingTop: insetTop + 8 }]}>
      <ToolButton
        glyph="‹"
        icon="back"
        iconSize={24}
        onPress={onBack}
        accessibilityLabel="Back to library"
        style={styles.backBtn}
        textStyle={styles.backGlyph}
      />
      {/* File and Group pickers, equal widths, as in every look's bar. */}
      <Dropdown label="File" value={file.name} onPress={onFile} flex={1} />
      <Dropdown label="Group" value={groupTitle} onPress={onGroup} flex={1} />
      {/* One button for every tool: chapters, find, display and the rest. */}
      <ToolButton glyph="⋯" icon="more" onPress={onMenu} accessibilityLabel="More options" style={styles.toolBtn} />
    </View>
  )
}

function ClassicReaderBottom({ theme, insetBottom, files, index, fileId, swipe, onPickFile, onSeekingChange }: ReaderBottomProps) {
  /*
   * A page bar above the dots, for a document with pages: drag or tap it to go
   * to a page (components/PageScrubber), as in every other look. The dots stay
   * the group's files, so a document without pages shows only them — a second
   * row saying the same thing would be noise.
   */
  const paged = usePageNav((s) => (s.byFile[fileId]?.total ?? 0) > 1)
  return (
    <View style={[styles.bottomBar, { paddingBottom: insetBottom + 12 }]}>
      {paged ? (
        <View style={styles.pageRow}>
          <PageScrubber
            fileId={fileId}
            fileIndex={index}
            fileCount={files.length}
            onPickFile={onPickFile}
            onSeekingChange={onSeekingChange}
            labelStyle={styles.pageNo}
            colors={{ fg: '#fff', fgDim: 'rgba(255,255,255,0.6)', track: 'rgba(255,255,255,0.25)', fill: theme.accent, knob: '#fff' }}
          />
        </View>
      ) : null}
      <PageDots count={files.length} index={index} progress={swipe} theme={theme} />
    </View>
  )
}

function ClassicJumpSheet({ visible, theme, files, index, onPick, onClose }: JumpSheetProps) {
  const actions = useMemo<SheetAction[]>(
    () =>
      files.map((f, i) => ({
        key: f.id,
        label: i === index ? `${f.name}  (current)` : f.name,
        // `size` is backfilled at launch (AUDIT5 A13); the stat is the fallback
        // for the moments before that has run.
        meta: formatBytes(f.size ?? fileSize(f)),
        disabled: i === index,
        onPress: () => onPick(i),
      })),
    [files, index, onPick],
  )
  return (
    <ActionSheet
      visible={visible}
      title="Jump to file"
      subtitle={`${files.length} in this group`}
      actions={actions}
      theme={theme}
      onClose={onClose}
    />
  )
}

function ClassicGroupSheet({ visible, theme, groups, counts, currentId, onPick, onClose }: GroupSheetProps) {
  const actions = useMemo<SheetAction[]>(
    () =>
      groups.map((g) => {
        const count = counts[g.id] ?? 0
        return {
          key: g.id,
          label: g.id === currentId ? `${g.title}  (current)` : count === 0 ? `${g.title}  (empty)` : g.title,
          // Switching into an empty group would show nothing at all.
          disabled: g.id === currentId || count === 0,
          onPress: () => onPick(g.id),
        }
      }),
    [groups, counts, currentId, onPick],
  )
  return <ActionSheet visible={visible} title="Switch group" actions={actions} theme={theme} onClose={onClose} />
}

export const CLASSIC_READER: ReaderSlots = {
  ReaderTop: ClassicReaderTop,
  ReaderBottom: ClassicReaderBottom,
  JumpSheet: ClassicJumpSheet,
  GroupSheet: ClassicGroupSheet,
  DisplaySheet: ReaderSettingsSheet,
}

const styles = StyleSheet.create({
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 10,
    paddingBottom: 10,
    backgroundColor: 'rgba(0,0,0,0.82)',
  },
  backBtn: { width: 26, alignItems: 'center', justifyContent: 'center' },
  backGlyph: { color: '#fff', fontSize: 26, fontWeight: '400', lineHeight: 28 },
  toolBtn: { width: 30, height: 34, alignItems: 'center', justifyContent: 'center' },
  bottomBar: {
    alignItems: 'center',
    gap: 12,
    paddingTop: 12,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  pageRow: { flexDirection: 'row', alignItems: 'center', gap: 14, alignSelf: 'stretch', paddingHorizontal: 20 },
  pageNo: { fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'], minWidth: 56 },
})
