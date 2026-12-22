import { useEffect } from 'react'
import { StyleSheet } from 'react-native'
import Animated, { interpolateColor, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated'

import { Timing } from '../ui/motion'
import type { Theme } from '../ui/theme'

/**
 * The app's one on/off switch (AUDIT7 U1).
 *
 * There were three: two green ones of different sizes in Folio, and Android's
 * own in Appearance. This one takes the theme's accent when on, and the knob
 * the accent's own text colour, because white on Terminal's accent is all but
 * invisible.
 *
 * It only draws. The row it sits in is what is pressed, and carries the
 * `switch` role and state, so the whole row is the target and TalkBack reads
 * one control rather than two.
 */
export function Toggle({ on, theme }: { on: boolean; theme: Theme }) {
  // A shared value and an effect, not a derived value: `on` is a plain prop.
  const t = useSharedValue(on ? 1 : 0)
  useEffect(() => {
    t.value = withTiming(on ? 1 : 0, Timing.standard)
  }, [on, t])

  const track = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(t.value, [0, 1], [theme.border, theme.accent]),
    // An outline when off: some themes' borders are close to the panel behind.
    borderColor: interpolateColor(t.value, [0, 1], [theme.fgFaint, theme.accent]),
  }))
  const knob = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(t.value, [0, 1], [theme.fgFaint, theme.onAccent]),
    transform: [{ translateX: t.value * TRAVEL }, { scale: 0.8 + t.value * 0.2 }],
  }))

  return (
    <Animated.View style={[styles.track, track]} importantForAccessibility="no">
      <Animated.View style={[styles.knob, knob]} />
    </Animated.View>
  )
}

const WIDTH = 46
const HEIGHT = 28
const BORDER = 1.5
const KNOB = 20
const PAD = (HEIGHT - KNOB) / 2 - BORDER
const TRAVEL = WIDTH - KNOB - 2 * (PAD + BORDER)

const styles = StyleSheet.create({
  track: { width: WIDTH, height: HEIGHT, borderRadius: HEIGHT / 2, borderWidth: BORDER, padding: PAD },
  knob: { width: KNOB, height: KNOB, borderRadius: KNOB / 2 },
})
