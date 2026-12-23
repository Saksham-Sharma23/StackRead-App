import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import Animated, { FadeIn } from 'react-native-reanimated'

import type { IconName } from '../looks/Icon'
import { useKit } from '../looks/kit'
import { Duration, Ease } from '../ui/motion'
import type { Theme } from '../ui/theme'
import { GlyphIcon } from './GlyphIcon'
import { SheetShell } from './SheetShell'
import { Toggle } from './Toggle'

/**
 * A bottom sheet of choices: the card ⋯, group ⋯, library ⋯, Add and New group
 * sheets, in every look.
 *
 * There were three of these, one for Classic, one for Folio and one for the
 * rest, with three row layouts between them (AUDIT7 A2, U2). A row is now the
 * same everywhere, here and in `PopoverMenu`: icon, label, and the value or
 * switch on the right.
 *
 * Rows sit in rounded panels. Panels are derived, not declared, so no caller
 * decides them: "Open" (the primary action) stands alone at the top,
 * destructive actions stand alone at the bottom, and the rest share the middle.
 *
 * The Modal, backdrop and slide live in `SheetShell`, including why it is a
 * `Modal` at all: Android's back button.
 */

export interface SheetAction {
  key: string
  label: string
  /**
   * Secondary text, right-aligned on the same row.
   *
   * Kept separate from `label` rather than appended to it so the label can
   * ellipsize on its own — a long filename with the size glued on the end would
   * push the size out of sight, which is precisely when it matters most.
   */
  meta?: string
  /** Rendered dimmed and unpressable. */
  disabled?: boolean
  destructive?: boolean
  icon?: IconName
  /** One-line description under the label. */
  detail?: string
  /** An on/off setting's current value, drawn as a switch in place of `meta`. */
  toggle?: boolean
  onPress: () => void
}

export interface ActionSheetProps {
  visible: boolean
  title?: string
  subtitle?: string
  actions: SheetAction[]
  theme: Theme
  onClose: () => void
}

/** Rows arrive with a short staggered fade, capped so a long list is not a wait. */
const rowIn = (i: number) => FadeIn.duration(Duration.fast).easing(Ease.enter).delay(Math.min(i, 8) * 22)

function panelsOf(actions: SheetAction[]): SheetAction[][] {
  const primary = actions.filter((a) => a.key === 'open')
  const danger = actions.filter((a) => a.destructive && a.key !== 'open')
  const rest = actions.filter((a) => !a.destructive && a.key !== 'open')
  return [primary, rest, danger].filter((p) => p.length > 0)
}

function Row({ action: a, first, index, theme, onClose }: { action: SheetAction; first: boolean; index: number; theme: Theme; onClose: () => void }) {
  const { fonts, kit } = useKit()
  const ink = a.destructive ? theme.danger : a.key === 'open' ? theme.accent : theme.fg
  return (
    <Animated.View entering={rowIn(index)}>
      <Pressable
        disabled={a.disabled}
        onPress={() => {
          onClose()
          // Let the sheet start dismissing before the action mutates state.
          requestAnimationFrame(a.onPress)
        }}
        android_ripple={{ color: kit.press(theme) }}
        accessibilityRole={a.toggle === undefined ? 'button' : 'switch'}
        accessibilityState={{ disabled: a.disabled, checked: a.toggle }}
        style={[
          styles.row,
          a.detail ? styles.rowTall : null,
          !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: kit.rule(theme) },
          a.disabled && styles.disabled,
        ]}
      >
        {a.icon ? (
          <View style={[styles.tile, { backgroundColor: kit.tile(theme), borderRadius: Math.min(8, kit.tileRadius) }]}>
            <GlyphIcon name={a.icon} size={18} color={a.destructive ? theme.danger : theme.fg} strokeWidth={1.9} />
          </View>
        ) : null}
        <View style={styles.text}>
          <Text numberOfLines={1} style={[styles.label, { color: ink }, fonts.body]}>
            {a.label}
          </Text>
          {a.detail ? <Text style={[styles.detail, { color: theme.fgDim }, fonts.body]}>{a.detail}</Text> : null}
        </View>
        {a.toggle !== undefined ? (
          <Toggle on={a.toggle} theme={theme} />
        ) : a.meta ? (
          <Text style={[styles.meta, { color: theme.fgDim }, fonts.meta]}>{a.meta}</Text>
        ) : null}
      </Pressable>
    </Animated.View>
  )
}

export function ActionSheet({ visible, title, subtitle, actions, theme, onClose }: ActionSheetProps) {
  const { fonts, kit } = useKit()
  let index = 0
  return (
    <SheetShell visible={visible} theme={theme} onClose={onClose}>
      {title ? (
        <View style={styles.head}>
          <Text numberOfLines={1} style={[{ color: theme.fg }, kit.sheetTitle]} accessibilityRole="header">
            {title}
          </Text>
          {subtitle ? (
            <Text numberOfLines={2} style={[styles.subtitle, { color: kit.onSheet(theme) }, fonts.body]}>
              {subtitle}
            </Text>
          ) : null}
        </View>
      ) : null}
      <ScrollView style={styles.list} contentContainerStyle={styles.panels} bounces={false}>
        {panelsOf(actions).map((panel) => (
          <View key={panel[0].key} style={kit.panel(theme)}>
            {panel.map((a, i) => (
              <Row key={a.key} action={a} first={i === 0} index={index++} theme={theme} onClose={onClose} />
            ))}
          </View>
        ))}
      </ScrollView>
    </SheetShell>
  )
}

const styles = StyleSheet.create({
  head: { paddingHorizontal: 20, paddingTop: 2, paddingBottom: 12, gap: 2 },
  subtitle: { fontSize: 13, lineHeight: 18 },
  list: { flexGrow: 0 },
  panels: { paddingHorizontal: 14, gap: 10, paddingBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingHorizontal: 14 },
  rowTall: { minHeight: 62, paddingVertical: 9 },
  disabled: { opacity: 0.45 },
  tile: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center' },
  // `minWidth: 0` so a long filename ellipsizes instead of pushing the value off the row.
  text: { flex: 1, minWidth: 0, gap: 2 },
  label: { fontSize: 16 },
  detail: { fontSize: 13, lineHeight: 18 },
  meta: { fontSize: 14, fontVariant: ['tabular-nums'], flexShrink: 0 },
})
