import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native'

import { GlyphIcon } from '../components/GlyphIcon'
import { useKit } from './kit'

/** Height of the reader's top bar below the status bar, unless a look says otherwise (`readerTopHeight`). */
export const READER_TOP_H = 60

/**
 * What the reader's bar says, in every look: the file's name across the whole
 * bar, and its group as a smaller line above. Tapping either opens its list.
 *
 * The bar was two boxes side by side, "File" and "Group", so on a phone both
 * names were cut to a dozen letters: "01-prerequisites…", "JavaS…" (AUDIT7 U13).
 *
 * The two lines share the bar's height, so each is as wide as the bar rather
 * than 48 high, and its touch area reaches out to the bar's own edge.
 */
export function ReaderTitle({
  title,
  group,
  dot,
  ink,
  dim,
  press,
  onFile,
  onGroup,
  style,
}: {
  title: string
  group: string
  /** The group's colour, in the looks that give groups one. */
  dot?: string
  ink: string
  dim: string
  /** A line under the finger. */
  press: string
  onFile: () => void
  onGroup: () => void
  style?: StyleProp<ViewStyle>
}) {
  const { fonts } = useKit()
  return (
    <View style={[styles.wrap, style]}>
      <Pressable
        onPress={onGroup}
        hitSlop={{ top: 12 }}
        android_ripple={{ color: press }}
        accessibilityRole="button"
        accessibilityLabel={`Switch group: ${group}`}
        style={styles.group}
      >
        {dot ? <View style={[styles.dot, { backgroundColor: dot }]} /> : null}
        <Text numberOfLines={1} style={[styles.groupText, { color: dim }, fonts.medium]}>
          {group}
        </Text>
        <GlyphIcon name="down" glyph="⌄" color={dim} size={13} strokeWidth={2.2} />
      </Pressable>
      <Pressable
        onPress={onFile}
        hitSlop={{ bottom: 10 }}
        android_ripple={{ color: press }}
        accessibilityRole="button"
        accessibilityLabel={`Jump to file: ${title}`}
        style={styles.file}
      >
        <Text numberOfLines={1} style={[styles.fileText, { color: ink }, fonts.strong]}>
          {title}
        </Text>
        <GlyphIcon name="down" glyph="⌄" color={ink} size={16} strokeWidth={2} />
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { flex: 1, minWidth: 0 },
  group: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 24 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  groupText: { fontSize: 13, flexShrink: 1 },
  file: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 30 },
  fileText: { fontSize: 16, flexShrink: 1 },
})
