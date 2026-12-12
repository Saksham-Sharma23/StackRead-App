import { useEffect, useState } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View, type KeyboardTypeOptions } from 'react-native'

import type { Theme } from '../ui/theme'
import { SheetShell } from './SheetShell'

/**
 * Asks for one line of text: a new name, a page number.
 *
 * Android has no `Alert.prompt`, and the board's group title was only
 * editable by tapping it, which nobody discovers (AUDIT5 D1, D2, D8). One
 * sheet serves every "type a value" question so they all look and behave alike.
 */
export function TextPromptSheet({
  visible,
  theme,
  title,
  initial,
  placeholder,
  submitLabel = 'Save',
  keyboardType,
  validate,
  onSubmit,
  onClose,
}: {
  visible: boolean
  theme: Theme
  title: string
  initial: string
  placeholder?: string
  submitLabel?: string
  keyboardType?: KeyboardTypeOptions
  /** An error to show for this value, or null when it is acceptable. */
  validate?: (value: string) => string | null
  onSubmit: (value: string) => void
  onClose: () => void
}) {
  const [value, setValue] = useState(initial)
  // Each opening starts from the current value, never a stale draft.
  useEffect(() => {
    if (visible) setValue(initial)
  }, [visible, initial])

  const trimmed = value.trim()
  const error = trimmed && validate ? validate(trimmed) : null
  const canSubmit = trimmed.length > 0 && !error

  const submit = () => {
    if (!canSubmit) return
    onSubmit(trimmed)
    onClose()
  }

  return (
    <SheetShell visible={visible} theme={theme} onClose={onClose}>
      <View style={styles.body}>
        <Text style={[styles.title, { color: theme.fg }]}>{title}</Text>
        <TextInput
          value={value}
          onChangeText={setValue}
          onSubmitEditing={submit}
          autoFocus
          selectTextOnFocus
          placeholder={placeholder}
          placeholderTextColor={theme.fgFaint}
          keyboardType={keyboardType}
          returnKeyType="done"
          accessibilityLabel={title}
          style={[styles.input, { color: theme.fg, borderColor: error ? theme.danger : theme.border, backgroundColor: theme.surface }]}
        />
        {error && <Text style={[styles.error, { color: theme.danger }]}>{error}</Text>}
        <View style={styles.row}>
          <Pressable onPress={onClose} accessibilityRole="button" style={[styles.button, { borderColor: theme.border }]}>
            <Text style={[styles.buttonText, { color: theme.fg }]}>Cancel</Text>
          </Pressable>
          <Pressable
            onPress={submit}
            disabled={!canSubmit}
            accessibilityRole="button"
            accessibilityState={{ disabled: !canSubmit }}
            style={[styles.button, styles.primary, { backgroundColor: theme.accent, opacity: canSubmit ? 1 : 0.4 }]}
          >
            <Text style={[styles.buttonText, styles.primaryText]}>{submitLabel}</Text>
          </Pressable>
        </View>
      </View>
    </SheetShell>
  )
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: 20, paddingTop: 4, paddingBottom: 12, gap: 10 },
  title: { fontSize: 17, fontWeight: '700' },
  input: { borderWidth: 1.5, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 11, fontSize: 16 },
  error: { fontSize: 13 },
  row: { flexDirection: 'row', gap: 10, marginTop: 4 },
  button: { flex: 1, alignItems: 'center', borderRadius: 10, paddingVertical: 12, borderWidth: 1 },
  primary: { borderWidth: 0 },
  buttonText: { fontSize: 15, fontWeight: '600' },
  primaryText: { color: '#fff' },
})
