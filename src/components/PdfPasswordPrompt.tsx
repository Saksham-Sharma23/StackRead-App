import { useState } from 'react'
import { StyleSheet, Text, TextInput, View } from 'react-native'

import type { Theme } from '../ui/theme'
import { useKit } from '../looks/kit'
import { KitButton } from './KitButton'

/**
 * Asks for a protected PDF's password, in the reader, where the page would be
 * ([AUDIT5 A16](../../AUDIT5.md)).
 *
 * In the page rather than in an `Alert`: React Native's `Alert.prompt` is
 * iOS-only, and a sheet would sit over a reader that has nothing to show
 * behind it. Placed in the upper part of the screen so the keyboard never
 * covers the field.
 *
 * `focus` is the reader's `active`: the pager keeps neighbours mounted, and
 * only the file on screen may raise the keyboard.
 */
export function PdfPasswordPrompt({
  theme,
  wrong,
  focus,
  onSubmit,
  title = 'This PDF is password-protected',
}: {
  theme: Theme
  /** What is protected; Word and Excel files use this prompt too (AUDIT5). */
  title?: string
  /** The last password tried did not open it. */
  wrong: boolean
  focus: boolean
  onSubmit: (password: string) => void
}) {
  const { fonts, kit } = useKit()
  const [value, setValue] = useState('')
  const submit = () => {
    if (value) onSubmit(value)
  }

  return (
    <View style={[styles.host, { backgroundColor: theme.bg }]}>
      <Text style={[styles.title, { color: theme.fg }, fonts.title]}>{title}</Text>
      <Text style={[styles.body, { color: theme.fgDim }, fonts.body]}>
        Enter its password to read it. StackRead keeps the password only until the app is closed.
      </Text>
      <TextInput
        value={value}
        onChangeText={setValue}
        onSubmitEditing={submit}
        secureTextEntry
        autoFocus={focus}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="password"
        returnKeyType="go"
        placeholder="Password"
        placeholderTextColor={theme.fgFaint}
        // Word and Excel files use this prompt too, so not "PDF password".
        accessibilityLabel="Password for this file"
        selectionColor={theme.accent}
        style={[
          styles.input,
          { color: theme.fg },
          kit.field(theme),
          fonts.body,
          wrong ? { borderColor: theme.danger } : null,
        ]}
      />
      {wrong && (
        <Text style={[styles.wrong, { color: theme.danger }, fonts.body]} accessibilityLiveRegion="polite">
          That password didn’t open it. Try again.
        </Text>
      )}
      <KitButton theme={theme} label="Open" primary disabled={!value} onPress={submit} style={styles.button} />
    </View>
  )
}

const styles = StyleSheet.create({
  host: { flex: 1, alignItems: 'center', paddingHorizontal: 28, paddingTop: '28%', gap: 10 },
  title: { fontSize: 20, textAlign: 'center' },
  body: { fontSize: 13, textAlign: 'center', lineHeight: 19, marginBottom: 8 },
  input: {
    alignSelf: 'stretch',
    borderWidth: 1.5,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 16,
  },
  wrong: { fontSize: 13, alignSelf: 'stretch' },
  button: { alignSelf: 'stretch', marginTop: 4 },
})
