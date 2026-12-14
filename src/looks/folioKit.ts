import { StyleSheet } from 'react-native'

import { CARD, type Theme } from '../ui/theme'
import { face, type LookKit } from './skin'

/**
 * Folio's kit (skin.ts `LookKit`): the values its own sheets already used,
 * given to every shared part so a prompt, a toast or the error screen reads as
 * the same app as the board. Its own module because both folio.tsx and
 * folioSheets.tsx draw with it.
 */

/** A row panel inside the glass sheet: near-opaque, so text never sits on blur alone. */
export const panelFill = (t: Theme) => (t.dark ? 'rgba(44,44,46,0.92)' : 'rgba(255,255,255,0.94)')
export const ruleColor = (t: Theme) => (t.dark ? 'rgba(84,84,88,0.6)' : 'rgba(60,60,67,0.18)')

/** Floating surfaces lift with a shadow in light; in dark, where shadows vanish, an edge. */
const FLOAT_SHADOW = '0px 0px 0px 0.5px rgba(0,0,0,0.06), 0px 14px 40px rgba(0,0,0,0.16)'

export const FOLIO_KIT: LookKit = {
  sheetTitle: { ...face('Geist-SemiBold'), fontSize: 17, letterSpacing: -0.3 },
  panel: (t) => ({ backgroundColor: panelFill(t), borderRadius: 16, overflow: 'hidden' }),
  rule: ruleColor,
  // Ink on page — the Add button's and the preview's Open — so there is one
  // primary button in the whole look. The accent stays for links and state.
  primary: (t) => ({ fill: t.fg, ink: t.bg }),
  secondary: (t) => ({ fill: t.dark ? '#2C2C2E' : 'rgba(118,118,128,0.12)', ink: t.fg }),
  button: { height: 48, borderRadius: 14, borderWidth: 0 },
  field: (t) => ({ backgroundColor: panelFill(t), borderColor: t.dark ? 'transparent' : 'rgba(60,60,67,0.12)', borderRadius: 12 }),
  float: (t) => ({
    backgroundColor: t.surface,
    borderRadius: 22,
    boxShadow: t.dark ? undefined : FLOAT_SHADOW,
    borderWidth: t.dark ? StyleSheet.hairlineWidth : 0,
    borderColor: t.border,
  }),
  scrim: (t) => (t.dark ? 'rgba(0,0,0,0.55)' : 'rgba(240,240,244,0.72)'),
  // Folio's covers have corner 12 (folio.tsx COVER_R).
  tileRadius: 12,
  // The cover is the slot's top CARD.height: outline that, not the title under it.
  selectFrame: { bottom: undefined, height: CARD.height, borderRadius: 14, top: 0 },
}
