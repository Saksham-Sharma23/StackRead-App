import { useMemo } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated'

import type { SearchPage } from '../storage/db'
import { badgeOf } from '../storage/formats'
import type { FileEntry } from '../types'
import type { Theme } from '../ui/theme'
import { Duration, Ease, layoutTransition } from '../ui/motion'
import { ext, groupTint } from '../looks/skin'
import { useKit } from '../looks/kit'
import { titleOf } from '../looks/text'
import { useFileCount, useGroupsSorted } from '../store/selectors'
import { count } from '../ui/plural'
import { GlyphIcon } from './GlyphIcon'
import { StepButton } from './StepButton'

/**
 * Find a file by name, anywhere in the library. One for every look.
 *
 * ## Why this exists
 *
 * The board was the only index. Finding a paper in a library of a few thousand
 * meant remembering which group it was in and scrolling the row — and the
 * groups are a *reading* organisation, not an alphabetical one, so there was no
 * systematic way to look something up at all.
 *
 * The index is already SQLite, so this costs one FTS5 virtual table and answers
 * from an index rather than scanning. See `storage/db.ts`.
 *
 * ## Why results are a list, not a board
 *
 * The board's whole meaning is the 2-D arrangement: a row is a group, and
 * horizontal position is reading order within it. Search results are ranked by
 * relevance, so drawing them as rows would imply an order that is not there.
 *
 * They are listed under their group's name, best match first, because "which
 * group is this in" is the question a search result most often raises next.
 * Classic's own list did not say (AUDIT7 A2).
 */

export interface LibrarySearchProps {
  query: string
  results: SearchPage
  /** Rows to render. Raised a page at a time by `onShowMore`. */
  limit: number
  theme: Theme
  onQueryChange: (text: string) => void
  onShowMore: () => void
  onOpenFile: (file: FileEntry) => void
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

export function LibrarySearch({
  query,
  results,
  limit,
  theme,
  onQueryChange,
  onShowMore,
  onOpenFile,
}: LibrarySearchProps) {
  const { fonts, kit, corner } = useKit()
  const groups = useGroupsSorted()
  const fileCount = useFileCount()
  const searching = query.trim().length > 0
  const shown = useMemo(() => results.files.slice(0, limit), [results.files, limit])

  /*
   * Counted against the *database* total, not against the rows in hand.
   *
   * `results.files` is itself capped by the query's LIMIT, so measuring the
   * remainder against it reported "+42 more" for a library with 214 matches —
   * understating by every result past the first fifty. `total` is what the
   * MATCH actually found.
   */
  const extra = results.total - shown.length

  // In order of first appearance, so the best match still leads.
  const sections = useMemo(() => {
    const byGroup = new Map<string, FileEntry[]>()
    for (const file of shown) {
      const list = byGroup.get(file.groupId)
      if (list) list.push(file)
      else byGroup.set(file.groupId, [file])
    }
    return [...byGroup.entries()]
  }, [shown])

  /*
   * How many groups, only when every match is on screen (AUDIT7 B4). It counted
   * the groups of the rows shown beside the total of all of them, so "214 files
   * in 2 groups" was the first page's groups against the whole library's files.
   */
  const found = count(results.total, 'file') + (extra <= 0 && sections.length > 1 ? ` in ${sections.length} groups` : '')

  const term = query.trim().split(/\s+/)[0]?.toLowerCase() ?? ''
  const highlight = (title: string) => {
    const at = term ? title.toLowerCase().indexOf(term) : -1
    if (at < 0) return title
    return (
      <>
        {title.slice(0, at)}
        <Text style={{ color: theme.accent }}>{title.slice(at, at + term.length)}</Text>
        {title.slice(at + term.length)}
      </>
    )
  }

  return (
    <View style={styles.wrap}>
      <View style={[styles.field, kit.field(theme), searching && { borderColor: theme.accent }]}>
        <GlyphIcon name="search" glyph="⌕" color={theme.fgFaint} size={18} />
        <TextInput
          value={query}
          onChangeText={onQueryChange}
          placeholder={`Search ${count(fileCount, 'file')}`}
          placeholderTextColor={theme.fgFaint}
          accessibilityLabel="Search your library"
          style={[styles.input, { color: theme.fg }, fonts.body]}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          selectionColor={theme.accent}
        />
        {searching && (
          <StepButton theme={theme} icon="x" glyph="✕" size={18} label="Clear search" onPress={() => onQueryChange('')} />
        )}
      </View>

      {searching && (
        <Animated.View
          entering={FadeIn.duration(Duration.fast).easing(Ease.enter)}
          exiting={FadeOut.duration(Duration.fast).easing(Ease.exit)}
          style={[styles.results, kit.panel(theme), { borderColor: theme.border }]}
        >
          <Text style={[styles.found, { color: theme.fgDim }, fonts.meta]} accessibilityLiveRegion="polite">
            {shown.length === 0 ? 'No files match' : found}
          </Text>
          {sections.map(([groupId, files]) => (
            <Animated.View key={groupId} layout={layoutTransition()}>
              <View style={styles.group}>
                {ext(theme) && <View style={[styles.dot, { backgroundColor: groupTint(theme, groupId) }]} />}
                <Text numberOfLines={1} style={[styles.groupName, { color: theme.fgDim }, fonts.medium]} accessibilityRole="header">
                  {groups.find((g) => g.id === groupId)?.title ?? ''}
                </Text>
              </View>
              {files.map((file) => (
                <AnimatedPressable
                  key={file.id}
                  /*
                   * Each row fades in and the list closes its own gaps, so
                   * refining a query reads as the results *narrowing* rather
                   * than as a new list replacing the old one.
                   *
                   * No stagger here, unlike the board's cards. A search result
                   * list is scanned in one glance and the user is mid-keystroke
                   * — anything sequential would still be arriving when the next
                   * character lands. `layout` is what does the work: rows that
                   * survive a refinement slide to their new position instead of
                   * blinking out and back.
                   */
                  entering={FadeIn.duration(Duration.fast).easing(Ease.enter)}
                  exiting={FadeOut.duration(Duration.instant).easing(Ease.exit)}
                  layout={layoutTransition()}
                  onPress={() => onOpenFile(file)}
                  android_ripple={{ color: kit.press(theme) }}
                  accessibilityRole="button"
                  style={styles.row}
                >
                  {/*
                    The format rather than a thumbnail: a result row is scanned,
                    not browsed, and a 320px cover would make the list a second
                    board — which is exactly what it should not be.
                  */}
                  <View style={[styles.format, { backgroundColor: kit.tile(theme), borderRadius: Math.min(corner, 8) }]}>
                    <Text style={[styles.formatText, { color: theme.fgDim }, fonts.metaStrong]} numberOfLines={1}>
                      {badgeOf(file.storedName).label}
                    </Text>
                  </View>
                  <View style={styles.names}>
                    <Text style={[styles.title, { color: theme.fg }, fonts.body]} numberOfLines={1}>
                      {highlight(titleOf(file))}
                    </Text>
                    {/* The query matches the file's real name, so the row shows what matched. */}
                    <Text style={[styles.fileName, { color: theme.fgDim }, fonts.meta]} numberOfLines={1}>
                      {file.name}
                    </Text>
                  </View>
                </AnimatedPressable>
              ))}
            </Animated.View>
          ))}

          {extra > 0 && (
            /*
              Says what is missing *and* offers to show it. Truncating silently
              and truncating visibly are different facts about the library, and
              a count with no way past it is a third: the user is told the file
              exists and given no route to it.
            */
            <Pressable onPress={onShowMore} android_ripple={{ color: kit.press(theme) }} accessibilityRole="button" style={styles.more}>
              <Text style={[styles.moreText, { color: theme.accent }, fonts.medium]}>
                Showing {shown.length} of {results.total} — show more
              </Text>
            </Pressable>
          )}
        </Animated.View>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { marginTop: 12, gap: 8 },
  field: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingLeft: 14, borderWidth: 1 },
  input: { flex: 1, fontSize: 15, minHeight: 48, paddingVertical: 0 },
  results: { borderWidth: StyleSheet.hairlineWidth, paddingBottom: 4 },
  found: { fontSize: 13, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 4, fontVariant: ['tabular-nums'] },
  group: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 4 },
  dot: { width: 8, height: 8, borderRadius: 2 },
  groupName: { fontSize: 13, flexShrink: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, minHeight: 54, paddingVertical: 6 },
  format: { minWidth: 48, height: 34, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center' },
  formatText: { fontSize: 12 },
  names: { flex: 1, minWidth: 0, gap: 1 },
  title: { fontSize: 15 },
  fileName: { fontSize: 12 },
  more: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 14 },
  moreText: { fontSize: 14 },
})
