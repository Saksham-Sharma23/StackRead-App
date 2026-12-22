import { Pressable, StyleSheet } from 'react-native'

import type { IconName } from '../looks/Icon'
import { useKit } from '../looks/kit'
import type { Theme } from '../ui/theme'
import { GlyphIcon } from './GlyphIcon'

/** The smallest a control may be, in dp: Android's own advice (AUDIT7 U9). */
export const TOUCH = 48

/**
 * A 48 dp icon button for stepping and closing: matches in the find bar, pages
 * in the PDF text sheet, − and + in Display. They were 26 to 44 dp, which is
 * hard to hit one after another. Dimmed, and not pressable, at the limit.
 */
export function StepButton({
  theme,
  icon,
  glyph,
  label,
  disabled,
  size = 22,
  onPress,
}: {
  theme: Theme
  icon: IconName
  /** The text stand-in until the icon set has loaded. */
  glyph: string
  label: string
  disabled?: boolean
  size?: number
  onPress: () => void
}) {
  const { kit } = useKit()
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      android_ripple={{ color: kit.press(theme), borderless: true, radius: TOUCH / 2 }}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: Boolean(disabled) }}
      style={[styles.button, disabled && styles.disabled]}
    >
      <GlyphIcon name={icon} glyph={glyph} color={theme.fg} size={size} />
    </Pressable>
  )
}

const styles = StyleSheet.create({
  button: { width: TOUCH, height: TOUCH, alignItems: 'center', justifyContent: 'center' },
  disabled: { opacity: 0.3 },
})
