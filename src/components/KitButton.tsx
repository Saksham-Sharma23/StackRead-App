import { Pressable, StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native'

import { useKit } from '../looks/kit'
import type { Theme } from '../ui/theme'

/**
 * The app's filled button: one primary action, and quieter ones beside it.
 *
 * The prompt, password, error, lock and "library unavailable" screens each drew
 * their own, two ways each, and half of them put plain white on the accent
 * (AUDIT7 U8). The colours come as a pair from the look's kit, so text and fill
 * cannot be chosen apart.
 */
export function KitButton({
  theme,
  label,
  primary,
  danger,
  disabled,
  onPress,
  style,
}: {
  theme: Theme
  label: string
  primary?: boolean
  danger?: boolean
  disabled?: boolean
  onPress: () => void
  style?: StyleProp<ViewStyle>
}) {
  const { fonts, kit } = useKit()
  const { fill, ink } = primary ? kit.primary(theme) : kit.secondary(theme)
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(disabled) }}
      style={({ pressed }) => [
        kit.button,
        styles.button,
        { backgroundColor: fill, opacity: disabled ? 0.4 : pressed ? 0.75 : 1 },
        style,
      ]}
    >
      <Text numberOfLines={1} style={[styles.label, { color: danger ? theme.danger : ink }, fonts.strong]}>
        {label}
      </Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  button: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  label: { fontSize: 15 },
})
