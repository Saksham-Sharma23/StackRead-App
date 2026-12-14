import { ActivityIndicator, StyleSheet, Text, View } from 'react-native'

import type { Theme } from '../ui/theme'
import { useKit } from '../looks/kit'

/**
 * The screen-wide "please wait": imports, backups, restores, and a file
 * arriving from another app. It takes every touch while it is up (AUDIT5 A7).
 *
 * One component, so the board's busy state and the app-level "Opening file…"
 * can never look like two different apps again. In a look with a kit
 * (Folio) it is a small card on a light scrim; in Classic, as it always was,
 * a white spinner and label on the overlay colour.
 *
 * Never a `Glass`: the board's busy state is drawn inside the blur target, and
 * a blur inside the target it blurs contains itself (AUDIT6 F2).
 */
export function BusyOverlay({ theme, label }: { theme: Theme; label: string }) {
  const { fonts, kit } = useKit()
  return (
    <View
      style={[styles.fill, { backgroundColor: kit ? kit.scrim(theme) : theme.overlay }]}
      onStartShouldSetResponder={() => true}
      accessible
      accessibilityLabel={label}
      accessibilityLiveRegion="polite"
    >
      <View style={kit ? [kit.float(theme), styles.card] : styles.plain}>
        <ActivityIndicator color={kit ? theme.accent : '#fff'} size={kit ? 'large' : 'small'} />
        <Text style={kit ? [styles.cardText, { color: theme.fg }, fonts?.title] : styles.plainText}>{label}</Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  plain: { alignItems: 'center', gap: 10 },
  plainText: { color: '#fff', fontSize: 14 },
  card: { width: 220, paddingVertical: 26, paddingHorizontal: 20, alignItems: 'center', gap: 12 },
  cardText: { fontSize: 17, letterSpacing: -0.3, textAlign: 'center' },
})
