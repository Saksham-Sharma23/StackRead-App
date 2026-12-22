import { StyleSheet, Text, View } from 'react-native'

import { useKit } from '../looks/kit'
import { offerProblemReport } from '../ui/crashPrompt'
import type { Theme } from '../ui/theme'
import { KitButton } from './KitButton'

/**
 * The board when the library index could not be opened (AUDIT7 D9).
 *
 * It used to look like a new, empty app, which reads as "everything is gone".
 * The files are still on the phone, so that is said first.
 */
export function LibraryUnavailable({ theme, onRetry }: { theme: Theme; onRetry: () => void }) {
  const { fonts } = useKit()
  return (
    <View style={[styles.fill, { backgroundColor: theme.bg }]}>
      <Text style={[styles.title, { color: theme.fg }, fonts.title]} accessibilityRole="header">
        Your library could not be opened
      </Text>
      <Text style={[styles.body, { color: theme.fgDim }, fonts.body]}>
        Your files are still on this phone. This can happen when storage is full: free some space, then try again. Don’t
        clear StackRead’s data or uninstall it, because that would delete them.
      </Text>
      <KitButton theme={theme} label="Try again" primary onPress={onRetry} style={styles.button} />
      <KitButton theme={theme} label="Send a report" onPress={offerProblemReport} style={styles.button} />
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 12 },
  title: { fontSize: 20, textAlign: 'center' },
  body: { fontSize: 15, lineHeight: 22, textAlign: 'center', maxWidth: 420, marginBottom: 8 },
  button: { alignSelf: 'stretch' },
})
