import { StyleSheet, View } from 'react-native'

import { Dropdown } from '../components/Dropdown'
import { PageDots } from '../components/PageDots'
import { PageScrubber } from '../components/PageScrubber'
import { ToolButton } from '../components/ToolButton'
import { usePageNav } from '../store/pageNav'
import type { ReaderBottomProps, ReaderTopProps, Skin } from './skin'
import { useSideRoom } from '../ui/sideRoom'
import { StatusIcons } from '../ui/StatusIcons'
import { titleOf } from './text'

/**
 * Classic's reader chrome, as a skin (AUDIT5 E3).
 *
 * The reader used to branch on every slot: `skin ? <skin.ReaderTop/> : <the
 * Classic bar, inline>`, and the same for the bottom bar and three sheets.
 * Two copies of each, so a fix to one look's bar or sheet could miss Classic's,
 * the bug class CLAUDE.md §6 records for the sanitisers. Classic is now one
 * more implementation of the same slots, and the reader renders `slots.X`
 * with no branch. The sheets are not slots at all any more: every look has the
 * same ones (looks/sheets.tsx).
 *
 * The reader's half only. The board's half (`classicBoard.tsx`) is separate,
 * so the board, which is in the startup bundle, does not pull in reader code.
 */
export type ReaderSlots = Pick<Skin, 'ReaderTop' | 'ReaderBottom'>

/** Classic's bars are near-black over any page, in light and dark alike. */
const INK = '#fff'

function ClassicReaderTop({ insetTop, immersive, file, groupTitle, onBack, onFile, onGroup, onMenu }: ReaderTopProps) {
  const sides = useSideRoom(10)
  return (
    <View style={[styles.topBar, sides, { paddingTop: insetTop + 8 }]}>
      <StatusIcons light covered={immersive} />
      <ToolButton
        glyph="‹"
        icon="back"
        iconSize={24}
        onPress={onBack}
        accessibilityLabel="Back to library"
        style={styles.backBtn}
        textStyle={styles.backGlyph}
      />
      {/*
        File and Group pickers, equal widths, as in every look's bar. The user
        asked for these two boxes twice: do not merge them into one title.
      */}
      <Dropdown label="File" value={titleOf(file)} onPress={onFile} accessibilityLabel={`Jump to file: ${titleOf(file)}`} />
      <Dropdown label="Group" value={groupTitle} onPress={onGroup} accessibilityLabel={`Switch group: ${groupTitle}`} />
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
  const sides = useSideRoom(0)
  return (
    <View style={[styles.bottomBar, sides, { paddingBottom: insetBottom + 12 }]}>
      {paged ? (
        <View style={styles.pageRow}>
          <PageScrubber
            fileId={fileId}
            fileIndex={index}
            fileCount={files.length}
            onPickFile={onPickFile}
            onSeekingChange={onSeekingChange}
            labelStyle={styles.pageNo}
            colors={{ fg: INK, fgDim: 'rgba(255,255,255,0.6)', track: 'rgba(255,255,255,0.25)', fill: theme.accent, knob: INK }}
          />
        </View>
      ) : null}
      <PageDots count={files.length} index={index} progress={swipe} theme={theme} />
    </View>
  )
}

export const CLASSIC_READER: ReaderSlots = {
  ReaderTop: ClassicReaderTop,
  ReaderBottom: ClassicReaderBottom,
}

const styles = StyleSheet.create({
  // 8 + 34 + 10 is READER_TOP_H.
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingBottom: 10,
    backgroundColor: 'rgba(0,0,0,0.82)',
  },
  // Drawn small; ToolButton's own touch margin takes both to 48.
  backBtn: { width: 26, alignItems: 'center', justifyContent: 'center' },
  backGlyph: { color: INK, fontSize: 26, fontWeight: '400', lineHeight: 28 },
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
