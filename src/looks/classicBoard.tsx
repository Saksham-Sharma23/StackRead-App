import { Pressable, StyleSheet, Text, View } from 'react-native'

import { ActionSheet } from '../components/ActionSheet'
import { AddTile } from '../components/AddTile'
import { EmptyBoard } from '../components/EmptyBoard'
import { FileCard } from '../components/FileCard'
import { GlyphIcon } from '../components/GlyphIcon'
import { LibrarySearch } from '../components/LibrarySearch'
import type { Theme } from '../ui/theme'
import type { BoardHeaderProps, EmptyBoardProps, GroupHeaderProps, LookCardProps, Skin } from './skin'

/**
 * Classic's board, as a skin (AUDIT5 E3).
 *
 * The board and its rows branched on every slot (`skin ? <skin.X/> : <Classic,
 * inline>`): header, empty state, search, the new-group button, each row's
 * header and the rename field inside it, the card and the add tile. The rename
 * field existed twice in one file, and the header and search twice in another.
 * A fix to one copy could miss the other, the bug class CLAUDE.md §6 records.
 *
 * Classic now implements the same slots, and the screens render `slots.X`
 * with no branch. What it draws is unchanged: these are the inline blocks,
 * moved with their styles. Kept apart from `classicReader.tsx` because this
 * half is in the startup bundle and must not pull in the reader.
 */
export type BoardSlots = Pick<
  Skin,
  | 'headerStyle'
  | 'BoardHeader'
  | 'Empty'
  | 'Search'
  | 'Sheet'
  | 'NewGroup'
  | 'GroupHeader'
  | 'groupTitle'
  | 'rowStyle'
  | 'stripStyle'
  | 'Card'
  | 'AddTile'
  | 'Fab'
>

function ClassicBoardHeader({ theme, fileCount, groupCount, onMenu }: BoardHeaderProps) {
  return (
    <>
      <View style={styles.headerRow}>
        <Text style={[styles.appTitle, { color: theme.fg }]}>StackRead</Text>
        <Pressable onPress={onMenu} hitSlop={12} accessibilityRole="button" accessibilityLabel="Library options">
          <GlyphIcon name="more" glyph="⋯" color={theme.fgDim} size={26} glyphStyle={styles.gear} />
        </Pressable>
      </View>
      <Text style={[styles.appSub, { color: theme.fgFaint }]}>
        {fileCount === 0
          ? 'Add files to get started'
          : `${fileCount} file${fileCount === 1 ? '' : 's'} · ${groupCount} group${groupCount === 1 ? '' : 's'}`}
      </Text>
    </>
  )
}

/** The board teaches itself while it is empty. Classic offers adding files only. */
function ClassicEmpty({ theme, onAddFiles }: EmptyBoardProps) {
  return <EmptyBoard theme={theme} onAddFiles={onAddFiles} />
}

function ClassicNewGroup({ theme, onPress }: { theme: Theme; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      android_ripple={{ color: theme.border }}
      accessibilityRole="button"
      style={({ pressed }) => [
        styles.newGroup,
        { borderColor: theme.border, backgroundColor: pressed ? theme.surfaceAlt : 'transparent' },
      ]}
    >
      <Text style={[styles.newGroupText, { color: theme.fgDim }]}>+ New group</Text>
    </Pressable>
  )
}

function ClassicGroupHeader({ group, count, theme, title, onMenu }: GroupHeaderProps) {
  return (
    <View style={styles.groupHeader}>
      {title}
      <Text style={[styles.count, { color: theme.fgFaint }]}>{count === 0 ? 'empty' : `${count}`}</Text>
      <Pressable
        onPress={onMenu}
        hitSlop={10}
        style={styles.groupMenuBtn}
        accessibilityRole="button"
        accessibilityLabel={`Options for group ${group.title}`}
      >
        <GlyphIcon name="more" glyph="⋯" color={theme.fgDim} size={20} glyphStyle={styles.groupMenuGlyph} />
      </Pressable>
    </View>
  )
}

/** Classic's card takes no position number; the looks' cards do. */
function ClassicCard({ fileId, theme, onOpen, onMenu }: LookCardProps) {
  return <FileCard fileId={fileId} theme={theme} onOpen={onOpen} onMenu={onMenu} />
}

export const CLASSIC_BOARD: BoardSlots = {
  headerStyle: { paddingHorizontal: 16, marginBottom: 22 },
  BoardHeader: ClassicBoardHeader,
  Empty: ClassicEmpty,
  Search: LibrarySearch,
  Sheet: ActionSheet,
  NewGroup: ClassicNewGroup,
  GroupHeader: ClassicGroupHeader,
  groupTitle: (theme) => ({ color: theme.fg }),
  Card: ClassicCard,
  AddTile,
}

const styles = StyleSheet.create({
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  gear: { fontSize: 24, fontWeight: '700' },
  appTitle: { fontSize: 30, fontWeight: '700', letterSpacing: -0.6 },
  appSub: { fontSize: 13, marginTop: 3 },
  newGroup: {
    marginHorizontal: 16,
    marginTop: 4,
    paddingVertical: 16,
    borderRadius: 14,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    alignItems: 'center',
  },
  newGroupText: { fontSize: 14, fontWeight: '600' },
  groupHeader: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, marginBottom: 10, gap: 8 },
  count: { fontSize: 13, fontVariant: ['tabular-nums'] },
  groupMenuBtn: { marginLeft: 'auto', paddingHorizontal: 4 },
  groupMenuGlyph: { fontSize: 18, fontWeight: '700' },
})
