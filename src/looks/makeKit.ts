import type { TextStyle } from 'react-native'

import { CARD, type Theme } from '../ui/theme'
import type { LookFonts, LookKit } from './skin'

/**
 * A look's kit, made from the three things a look is: its type, its corners and
 * its theme's colours (AUDIT7 A2).
 *
 * Only Folio had a kit, so in the other five looks every prompt, toast, error
 * and find bar fell back to Classic's styling, and each shared part carried two
 * designs behind `kit ?`. A fix to one missed the other. Now every look has a
 * kit, the shared parts have one design, and a new look cannot forget one:
 * `LookKit` has no optional fields. Folio writes its own (folioKit.ts), because
 * its surfaces are glass.
 *
 * Classic's is here too, so it is in the startup bundle: no icon, no skin.
 */

/** Sheets and rows step up from the page the way cards do: a lighter surface in both modes. */
export const panelColor = (t: Theme): string => (t.dark ? t.surfaceAlt : t.surface)

export function makeKit({ fonts, corner }: { fonts: LookFonts; corner: number }): LookKit {
  // A square look stays square; a soft one gets softer as the surface gets bigger.
  const square = corner < 4
  return {
    sheetTitle: { ...fonts.title, fontSize: 18 },
    sheet: (t) => ({ fill: t.dark ? t.surface : t.bg, glass: null }),
    sheetRadius: square ? corner * 2 : 22,
    onSheet: (t) => t.fgDim,
    dim: (t) => t.overlay,
    menu: (t) => ({ fill: panelColor(t), glass: null }),
    panel: (t) => ({ backgroundColor: panelColor(t), borderRadius: corner, overflow: 'hidden' }),
    rule: (t) => t.border,
    press: (t) => (t.dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.05)'),
    tile: (t) => (t.dark ? 'rgba(255,255,255,0.07)' : t.surfaceAlt),
    primary: (t) => ({ fill: t.accent, ink: t.onAccent }),
    secondary: (t) => ({ fill: t.surfaceAlt, ink: t.fg }),
    button: { height: 48, borderRadius: corner },
    field: (t) => ({ backgroundColor: panelColor(t), borderColor: t.border, borderRadius: corner }),
    float: (t) => ({
      backgroundColor: panelColor(t),
      borderRadius: square ? corner : corner + 4,
      borderWidth: 1,
      borderColor: t.border,
      boxShadow: t.dark ? undefined : '0px 8px 28px rgba(0,0,0,0.16)',
    }),
    scrim: (t) => t.overlay,
    cover: (t) => ({ paper: t.surfaceAlt, ink: t.fg, title: fonts.title }),
    tileRadius: corner,
    selectFrame: { borderRadius: corner },
  }
}

const weight = (fontWeight: TextStyle['fontWeight']): TextStyle => ({ fontWeight })

/** Classic keeps the phone's own typeface; what it sets by role is the weight. */
export const CLASSIC_FONTS: LookFonts = {
  display: weight('700'),
  title: weight('600'),
  strong: weight('600'),
  body: weight('400'),
  medium: weight('500'),
  meta: weight('400'),
  metaStrong: weight('600'),
}
export const CLASSIC_CORNER = CARD.radius
export const CLASSIC_KIT: LookKit = makeKit({ fonts: CLASSIC_FONTS, corner: CLASSIC_CORNER })
