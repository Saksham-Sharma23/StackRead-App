import { useEffect, useState } from 'react'
import { StyleSheet, Text, TextInput, View, type KeyboardTypeOptions } from 'react-native'

import type { Theme } from '../ui/theme'
import { useKit } from '../looks/kit'
import { KitButton } from './KitButton'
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
  const { fonts, kit } = useKit()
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
        <Text style={[{ color: theme.fg }, kit.sheetTitle]}>{title}</Text>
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
          selectionColor={theme.accent}
          style={[
            styles.input,
            { color: theme.fg },
            kit.field(theme),
            fonts.body,
            error ? { borderColor: theme.danger } : null,
          ]}
        />
        {error && (
          // On a panel: red straight on glass cannot be read over every cover.
          <View style={[kit.panel(theme), styles.error]}>
            <Text style={[styles.errorText, { color: theme.danger }, fonts.body]}>{error}</Text>
          </View>
        )}
        <View style={styles.row}>
          <KitButton theme={theme} label="Cancel" onPress={onClose} style={styles.button} />
          <KitButton theme={theme} label={submitLabel} primary disabled={!canSubmit} onPress={submit} style={styles.button} />
        </View>
      </View>
    </SheetShell>
  )
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: 20, paddingTop: 4, paddingBottom: 12, gap: 10 },
  input: { borderWidth: 1.5, paddingHorizontal: 14, paddingVertical: 11, fontSize: 16 },
  error: { paddingHorizontal: 14, paddingVertical: 8 },
  errorText: { fontSize: 13 },
  row: { flexDirection: 'row', gap: 10, marginTop: 4 },
  button: { flex: 1 },
})
