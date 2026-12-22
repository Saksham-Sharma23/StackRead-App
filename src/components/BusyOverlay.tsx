import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import type { Theme } from '../ui/theme'
import { useKit } from '../looks/kit'

/**
 * The screen-wide "please wait": imports, backups, restores, and a file
 * arriving from another app. It takes every touch while it is up (AUDIT5 A7).
 *
 * One component, so the board's busy state and the app-level "Opening file…"
 * can never look like two different apps again. A small card on a scrim, both
 * the look's own.
 *
 * With `onCancel` it can be stopped, and it is then a card at the bottom, so the board stays in view. The import overlays were drawn by the board
 * itself, and Classic's let touches through to it (AUDIT7 B3).
 *
 * Never a `Glass`: the board's busy state is drawn inside the blur target, and
 * a blur inside the target it blurs contains itself (AUDIT6 F2).
 */
export function BusyOverlay({ theme, label, onCancel }: { theme: Theme; label: string; onCancel?: () => void }) {
  const { fonts, kit } = useKit()
  const insets = useSafeAreaInsets()
  const low = Boolean(onCancel)
  return (
    <View
      style={[styles.fill, { backgroundColor: kit.scrim(theme) }, low && styles.low]}
      onStartShouldSetResponder={() => true}
    >
      <View style={[kit.float(theme), low ? [styles.bar, { marginBottom: insets.bottom + 20 }] : styles.card]}>
        <ActivityIndicator color={theme.accent} size={low ? 'small' : 'large'} />
        <Text
          numberOfLines={2}
          accessibilityLiveRegion="polite"
          style={[{ color: theme.fg }, low ? [styles.barText, fonts.strong] : [styles.cardText, fonts.title]]}
        >
          {label}
        </Text>
        {onCancel && (
          <Pressable
            onPress={onCancel}
            hitSlop={8}
            style={[styles.cancel, { backgroundColor: kit.press(theme) }]}
            accessibilityRole="button"
          >
            <Text style={[styles.cancelText, { color: theme.fg }, fonts.strong]}>Cancel</Text>
          </Pressable>
        )}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  card: { width: 220, paddingVertical: 26, paddingHorizontal: 20, alignItems: 'center', gap: 12 },
  low: { justifyContent: 'flex-end', alignItems: 'stretch' },
  bar: { marginHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 10, paddingLeft: 18, paddingRight: 10 },
  barText: { flex: 1, fontSize: 14 },
  cancel: { height: 48, paddingHorizontal: 18, borderRadius: 24, justifyContent: 'center' },
  cancelText: { fontSize: 14 },
  cardText: { fontSize: 17, textAlign: 'center' },
})
