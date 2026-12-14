import { Alert, Pressable, StyleSheet, Text, View } from 'react-native'

import type { FileEntry } from '../types'
import type { Theme } from '../ui/theme'
import { shareLibraryFile } from '../storage/shareFile'
import { usePendingRemoval } from '../store/pendingRemoval'
import { describe } from './errorText'
import { useKit } from '../looks/kit'

/**
 * What the reader shows when a file will not open, and what to do about it
 * (AUDIT5 D6).
 *
 * The error screens were dead ends: a title, the raw message ("Error: file not
 * in PDF format or corrupted"), and no way forward but the back button. This
 * says what happened in plain words and offers the three things that help:
 * try again, open the file in another app, or remove it from the library.
 */
export function ErrorView({
  theme,
  file,
  message,
  onRetry,
}: {
  theme: Theme
  file: FileEntry
  message: string
  onRetry?: () => void
}) {
  const { title, body } = describe(message)
  const { fonts, kit } = useKit()

  const remove = () =>
    Alert.alert('Remove from library?', `“${file.name}” will be removed from StackRead.`, [
      { text: 'Cancel', style: 'cancel' },
      // The usual undo window applies; the reader moves on, or closes if this
      // was the group's last file.
      { text: 'Remove', style: 'destructive', onPress: () => usePendingRemoval.getState().queue(file) },
    ])

  const share = () =>
    shareLibraryFile(file).catch((err: unknown) =>
      Alert.alert('Couldn’t share this file', err instanceof Error ? err.message : String(err)),
    )

  const missing = /missing/i.test(message)

  return (
    <View style={[styles.center, { backgroundColor: theme.bg }]} accessibilityLiveRegion="polite">
      <Text style={[styles.title, { color: theme.fg }, fonts?.title, kit && styles.kitTitle]} accessibilityRole="header">
        {title}
      </Text>
      <Text style={[styles.body, { color: theme.fgDim }, fonts?.body]}>{body}</Text>
      <View style={styles.actions}>
        {onRetry && !missing && <Action theme={theme} label="Try again" primary onPress={onRetry} />}
        {!missing && <Action theme={theme} label="Open in another app" onPress={share} />}
        <Action theme={theme} label="Remove from library" danger onPress={remove} />
      </View>
    </View>
  )
}

function Action({
  theme,
  label,
  primary,
  danger,
  onPress,
}: {
  theme: Theme
  label: string
  primary?: boolean
  danger?: boolean
  onPress: () => void
}) {
  const { fonts, kit } = useKit()
  const fill = kit ? (primary ? kit.primary(theme) : kit.secondary(theme)) : null
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => [
        styles.button,
        primary
          ? { backgroundColor: theme.accent, borderColor: theme.accent }
          : { borderColor: theme.border },
        fill && [kit!.button, styles.kitButton, { backgroundColor: fill.fill }],
        pressed && styles.pressed,
      ]}
    >
      <Text
        style={[
          styles.buttonText,
          { color: fill ? (danger ? theme.danger : fill.ink) : primary ? '#fff' : danger ? theme.danger : theme.fg },
          fonts?.strong,
        ]}
      >
        {label}
      </Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 10 },
  title: { fontSize: 17, fontWeight: '600', textAlign: 'center' },
  body: { fontSize: 14, lineHeight: 20, textAlign: 'center', maxWidth: 420 },
  actions: { alignSelf: 'stretch', maxWidth: 420, width: '100%', alignItems: 'stretch', gap: 10, marginTop: 10 },
  button: { borderWidth: 1, borderRadius: 10, paddingVertical: 12, alignItems: 'center' },
  pressed: { opacity: 0.75 },
  buttonText: { fontSize: 15, fontWeight: '600' },
  kitTitle: { fontSize: 20, letterSpacing: -0.4 },
  kitButton: { paddingVertical: 0, justifyContent: 'center' },
})
