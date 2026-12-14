import { memo } from 'react'
import { ScrollView, StyleSheet, Text, View } from 'react-native'

import type { FileEntry } from '../types'
import type { OpenRect } from '../ui/openTransition'
import type { Theme } from '../ui/theme'
import type { BoardSlots } from '../looks/classicBoard'

/**
 * "Continue reading": the files being read, most recent first, above the
 * rows (AUDIT5).
 *
 * The board is organised by topic, which is right for finding a file and slow
 * for getting back into the one you were reading yesterday. This row answers
 * that in one tap. It is built from the look's own slots (its card, its row
 * title and strip styles), so it is one component in every look rather than a
 * new slot with a copy per look (CLAUDE.md: Classic is a skin).
 */
function ContinueShelfImpl({
  ids,
  slots,
  theme,
  onOpen,
  onMenu,
}: {
  ids: readonly string[]
  slots: BoardSlots
  theme: Theme
  onOpen: (file: FileEntry, rect?: OpenRect) => void
  onMenu: (file: FileEntry) => void
}) {
  if (!ids.length) return null
  return (
    <View style={[styles.row, slots.rowStyle]}>
      <Text
        style={[
          styles.title,
          { color: theme.fg },
          slots.groupTitle(theme),
          // In line with the cards under it and the group titles below it, whatever the look's inset.
          slots.stripStyle?.paddingHorizontal != null && { paddingHorizontal: slots.stripStyle.paddingHorizontal },
        ]}
        accessibilityRole="header"
        numberOfLines={1}
      >
        Continue reading
      </Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={[styles.strip, slots.stripStyle]}
      >
        {ids.map((id, i) => (
          <slots.Card key={id} fileId={id} index={i} theme={theme} onOpen={onOpen} onMenu={onMenu} />
        ))}
      </ScrollView>
    </View>
  )
}

export const ContinueShelf = memo(ContinueShelfImpl)

const styles = StyleSheet.create({
  row: { marginBottom: 22 },
  title: { fontSize: 17, fontWeight: '600', letterSpacing: -0.2, paddingHorizontal: 16, marginBottom: 10 },
  strip: { paddingHorizontal: 16, alignItems: 'flex-start' },
})
