import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import Animated, { interpolateColor, useAnimatedStyle } from 'react-native-reanimated'

import type { TocEntry } from '../renderers/webview/pagination'
import type { Theme } from '../ui/theme'
import { usePressAnimation } from '../ui/usePressAnimation'
import { useKit } from '../looks/kit'
import { SheetShell } from './SheetShell'

const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

/** One chapter row, indented by depth. */
function Entry({
  entry,
  first,
  theme,
  onPress,
}: {
  entry: TocEntry
  first: boolean
  theme: Theme
  onPress: () => void
}) {
  const { fonts, kit } = useKit()
  const press = usePressAnimation({ scale: 1 })

  // Worked out here: the kit's functions cannot be called from the UI thread.
  const pressed = kit.press(theme)
  const tint = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(press.progress.value, [0, 1], ['transparent', pressed]),
  }))

  return (
    <AnimatedPressable
      onPress={onPress}
      {...press.pressProps}
      android_ripple={{ color: kit.press(theme) }}
      style={[
        styles.item,
        { paddingLeft: 14 + entry.depth * 18 },
        !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: kit.rule(theme) },
        tint,
      ]}
    >
      <Text
        numberOfLines={2}
        style={[
          styles.itemText,
          { color: entry.depth === 0 ? theme.fg : theme.fgDim },
          entry.depth === 0 ? fonts.medium : fonts.body,
        ]}
      >
        {entry.title}
      </Text>
    </AnimatedPressable>
  )
}

/**
 * The book's chapter list.
 *
 * EPUBs carry a navigation document (EPUB 3 `nav epub:type="toc"`, EPUB 2 NCX
 * `navMap`) that the app previously ignored entirely — leaving no way to move
 * around a long book except by scrolling.
 *
 * Entries are indented by their nesting depth, so a book's section structure
 * stays legible rather than being flattened.
 */
export function TocSheet({
  visible,
  entries,
  theme,
  onSelect,
  onClose,
}: {
  visible: boolean
  entries: TocEntry[]
  theme: Theme
  onSelect: (href: string) => void
  onClose: () => void
}) {
  const { fonts, kit } = useKit()
  return (
    <SheetShell visible={visible} theme={theme} onClose={onClose}>
      <View style={styles.head}>
        <Text style={[{ color: theme.fg }, kit.sheetTitle]}>Chapters</Text>
        <Text style={[styles.count, { color: kit.onSheet(theme) }, fonts.meta]}>
          {entries.length === 0 ? 'none' : `${entries.length}`}
        </Text>
      </View>

      {entries.length === 0 ? (
        <Text style={[styles.empty, { color: kit.onSheet(theme) }, fonts.body]}>
          This file doesn’t include a chapter list.
        </Text>
      ) : (
        <ScrollView style={styles.list} contentContainerStyle={styles.listContent} bounces={false}>
          <View style={kit.panel(theme)}>
          {entries.map((entry, i) => (
            <Entry
              key={`${entry.href}-${i}`}
              entry={entry}
              first={i === 0}
              theme={theme}
              onPress={() => {
                onClose()
                // Let the sheet start dismissing before the document scrolls.
                requestAnimationFrame(() => onSelect(entry.href))
              }}
            />
          ))}
          </View>
        </ScrollView>
      )}
    </SheetShell>
  )
}

const styles = StyleSheet.create({
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingBottom: 8,
  },
  count: { fontSize: 13, fontVariant: ['tabular-nums'] },
  empty: { fontSize: 14, paddingHorizontal: 20, paddingVertical: 18 },
  list: { flexGrow: 0 },
  item: { minHeight: 48, justifyContent: 'center', paddingVertical: 13, paddingRight: 14 },
  itemText: { fontSize: 15, lineHeight: 20 },
  listContent: { paddingHorizontal: 14, paddingBottom: 4 },
})
