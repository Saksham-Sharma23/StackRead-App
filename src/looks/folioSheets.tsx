import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import Animated, { FadeIn } from 'react-native-reanimated'

import { SheetShell } from '../components/SheetShell'
import type { ActionSheetProps, SheetAction } from '../components/ActionSheet'
import type { Theme } from '../ui/theme'
import { Duration, Ease } from '../ui/motion'
import { Icon } from './Icon'
import { face } from './skin'

/**
 * Folio's action sheet — the card ⋯, group ⋯, library ⋯, Add and New group
 * sheets. Same contract as every look's (`ActionSheetProps`), drawn the way
 * the design canvas draws it: the glass shell (SheetShell, Folio branch), a
 * title, and the actions in rounded panels with an icon tile each.
 *
 * Panels are derived, not declared, so no caller changes: "Open" (the primary
 * action) stands alone at the top, destructive actions stand alone at the
 * bottom, and everything else shares the middle panel.
 */

const F = {
  title: face('Geist-SemiBold'),
  body: face('Geist-Regular'),
  medium: face('Geist-Medium'),
}

const AnimatedView = Animated.createAnimatedComponent(View)
const rowIn = (i: number) => FadeIn.duration(Duration.fast).easing(Ease.enter).delay(Math.min(i, 8) * 22)

/** Close first, then act — the order every sheet uses, so nothing changes mid-slide. */
const after = (onClose: () => void, fn: () => void) => () => {
  onClose()
  requestAnimationFrame(fn)
}

function panelsOf(actions: SheetAction[]): SheetAction[][] {
  const primary = actions.filter((a) => a.key === 'open')
  const danger = actions.filter((a) => a.destructive && a.key !== 'open')
  const rest = actions.filter((a) => !a.destructive && a.key !== 'open')
  return [primary, rest, danger].filter((p) => p.length > 0)
}

function Switch({ on, theme }: { on: boolean; theme: Theme }) {
  return (
    <View style={[s.track, { backgroundColor: on ? '#34C759' : theme.dark ? '#39393D' : '#E5E5EA' }]}>
      <View style={[s.knob, { transform: [{ translateX: on ? 18 : 0 }] }]} />
    </View>
  )
}

function Row({ a, first, primary, index, theme, onClose }: { a: SheetAction; first: boolean; primary: boolean; index: number; theme: Theme; onClose: () => void }) {
  const danger = !!a.destructive
  const ink = danger ? theme.danger : primary ? theme.accent : theme.fg
  return (
    <AnimatedView entering={rowIn(index)}>
      <Pressable
        disabled={a.disabled}
        onPress={after(onClose, a.onPress)}
        android_ripple={{ color: theme.dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.05)' }}
        accessibilityRole={a.toggle !== undefined ? 'switch' : 'button'}
        accessibilityState={{ disabled: a.disabled, checked: a.toggle }}
        style={[
          s.row,
          a.detail ? s.rowTall : null,
          !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.dark ? 'rgba(84,84,88,0.6)' : 'rgba(60,60,67,0.18)' },
          a.disabled && s.disabled,
        ]}
      >
        {a.icon ? (
          <View style={[s.tile, { backgroundColor: danger ? (theme.dark ? '#3A1F1F' : '#FFEFEF') : theme.dark ? '#2C2C2E' : '#F2F2F5' }]}>
            <Icon name={a.icon} size={17} color={danger ? theme.danger : theme.fg} strokeWidth={1.9} />
          </View>
        ) : null}
        <View style={s.text}>
          <Text numberOfLines={1} style={[s.label, { color: ink }]}>
            {a.label}
          </Text>
          {a.detail ? <Text style={[s.detail, { color: theme.fgDim }]}>{a.detail}</Text> : null}
        </View>
        {a.toggle !== undefined ? (
          <Switch on={a.toggle} theme={theme} />
        ) : a.meta ? (
          <Text style={[s.meta, { color: theme.fgFaint }]}>{a.meta}</Text>
        ) : null}
      </Pressable>
    </AnimatedView>
  )
}

export function FolioActionSheet({ visible, title, subtitle, actions, theme, onClose }: ActionSheetProps) {
  const panels = panelsOf(actions)
  let index = 0
  return (
    <SheetShell visible={visible} theme={theme} onClose={onClose}>
      {title ? (
        <View style={s.head}>
          <Text numberOfLines={1} style={[s.title, { color: theme.fg }]} accessibilityRole="header">
            {title}
          </Text>
          {subtitle ? <Text numberOfLines={2} style={[s.subtitle, { color: theme.fgDim }]}>{subtitle}</Text> : null}
        </View>
      ) : null}
      <ScrollView style={s.list} contentContainerStyle={s.panels} bounces={false}>
        {panels.map((panel, p) => (
          <View key={p} style={[s.panel, { backgroundColor: theme.dark ? 'rgba(44,44,46,0.92)' : 'rgba(255,255,255,0.94)' }]}>
            {panel.map((a, i) => (
              <Row key={a.key} a={a} first={i === 0} primary={a.key === 'open'} index={index++} theme={theme} onClose={onClose} />
            ))}
          </View>
        ))}
      </ScrollView>
    </SheetShell>
  )
}

const s = StyleSheet.create({
  head: { paddingHorizontal: 20, paddingTop: 2, paddingBottom: 12, gap: 2 },
  title: { ...F.title, fontSize: 17, letterSpacing: -0.3 },
  subtitle: { ...F.body, fontSize: 13, lineHeight: 18 },
  list: { flexGrow: 0 },
  panels: { paddingHorizontal: 14, gap: 10, paddingBottom: 4 },
  panel: { borderRadius: 16, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingHorizontal: 14 },
  rowTall: { minHeight: 62, paddingVertical: 9 },
  disabled: { opacity: 0.38 },
  tile: { width: 30, height: 30, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, minWidth: 0, gap: 2 },
  label: { ...F.body, fontSize: 16, letterSpacing: -0.2 },
  detail: { ...F.body, fontSize: 13, lineHeight: 17 },
  meta: { ...F.body, fontSize: 15 },
  track: { width: 44, height: 26, borderRadius: 13, padding: 2 },
  knob: { width: 22, height: 22, borderRadius: 11, backgroundColor: '#FFFFFF', boxShadow: '0px 1px 3px rgba(0,0,0,0.25)' },
})
