import { Pressable, StyleSheet, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import { CARD, type Theme } from '../ui/theme'
import { usePressAnimation } from '../ui/usePressAnimation'
import { GlyphIcon } from './GlyphIcon'

const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

/** The dashed "+" tile that ends every group row. */
export function AddTile({ theme, onPress }: { theme: Theme; onPress: () => void }) {
  const press = usePressAnimation()

  return (
    <AnimatedPressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel="Add files to this group"
      {...press.pressProps}
      android_ripple={{ color: theme.border }}
      style={[styles.tile, { borderColor: theme.border }, press.animatedStyle]}
    >
      <View style={styles.inner}>
        <GlyphIcon name="plus" glyph="+" color={theme.fgFaint} size={30} glyphStyle={styles.plus} />
        <Text style={[styles.label, { color: theme.fgFaint }]}>Add files</Text>
      </View>
    </AnimatedPressable>
  )
}

const styles = StyleSheet.create({
  tile: {
    width: CARD.width,
    height: CARD.height,
    borderRadius: CARD.radius,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    marginRight: CARD.gap,
    alignItems: 'center',
    justifyContent: 'center',
  },
  inner: { alignItems: 'center', gap: 4 },
  plus: { fontSize: 28, fontWeight: '300', lineHeight: 32 },
  label: { fontSize: 12 },
})
