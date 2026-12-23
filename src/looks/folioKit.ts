import { StyleSheet } from 'react-native'

import { CARD, type Theme } from '../ui/theme'
import { toneOf } from './folioTones'
import { face, type LookKit } from './skin'

/**
 * Folio's kit (skin.ts `LookKit`): the values its own sheets already used,
 * given to every shared part so a prompt, a toast or the error screen reads as
 * the same app as the board. The other looks' kits come from makeKit.ts; this
 * one is written out because its surfaces are glass.
 */

/*
 * How thin the glass is.
 *
 * About a quarter of what is behind comes through a sheet, blurred, and a
 * little more of that through its panels. These are the thinnest at which every
 * colour of text on them still has 4.5:1 with the worst thing behind: a black
 * cover under light glass, a white page under dark. `looksKit.test.ts` works
 * that out, so a thinner tint fails there before it is hard to read here.
 */
const SHEET = { light: 'rgba(246,246,248,0.72)', dark: 'rgba(28,28,30,0.74)' }
const MENU = { light: 'rgba(250,250,252,0.72)', dark: 'rgba(30,30,32,0.74)' }

/** A row panel inside the glass sheet: denser, for the small and coloured text rows carry. */
const panelFill = (t: Theme) => (t.dark ? 'rgba(40,40,42,0.91)' : 'rgba(255,255,255,0.82)')
const ruleColor = (t: Theme) => (t.dark ? 'rgba(84,84,88,0.6)' : 'rgba(60,60,67,0.18)')

/** Floating surfaces lift with a shadow in light; in dark, where shadows vanish, an edge. */
const FLOAT_SHADOW = '0px 0px 0px 0.5px rgba(0,0,0,0.06), 0px 14px 40px rgba(0,0,0,0.16)'

export const FOLIO_KIT: LookKit = {
  sheetTitle: { ...face('Geist-SemiBold'), fontSize: 17, letterSpacing: -0.3 },
  sheet: (t) => ({ fill: t.bg, glass: t.dark ? SHEET.dark : SHEET.light }),
  sheetRadius: 30,
  onSheet: (t) => (t.dark ? '#D8D8DE' : '#3A3A3E'),
  // Lighter than `overlay`, so the board still reads through the glass.
  dim: () => 'rgba(18,18,22,0.24)',
  menu: (t) => ({ fill: t.surface, glass: t.dark ? MENU.dark : MENU.light }),
  panel: (t) => ({ backgroundColor: panelFill(t), borderRadius: 16, overflow: 'hidden' }),
  rule: ruleColor,
  press: (t) => (t.dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.05)'),
  tile: (t) => (t.dark ? 'rgba(255,255,255,0.07)' : '#F2F2F5'),
  // Ink on page — the Add button's and the preview's Open — so there is one
  // primary button in the whole look. The accent stays for links and state.
  primary: (t) => ({ fill: t.fg, ink: t.bg }),
  secondary: (t) => ({ fill: t.dark ? '#2C2C2E' : 'rgba(118,118,128,0.12)', ink: t.fg }),
  button: { height: 48, borderRadius: 14 },
  field: (t) => ({ backgroundColor: panelFill(t), borderColor: t.dark ? 'transparent' : 'rgba(60,60,67,0.12)', borderRadius: 12 }),
  float: (t) => ({
    backgroundColor: t.surface,
    borderRadius: 22,
    boxShadow: t.dark ? undefined : FLOAT_SHADOW,
    borderWidth: t.dark ? StyleSheet.hairlineWidth : 0,
    borderColor: t.border,
  }),
  scrim: (t) => (t.dark ? 'rgba(0,0,0,0.55)' : 'rgba(240,240,244,0.72)'),
  // The covers its board draws: a tint for each format, and a serif.
  cover: (t, format) => {
    const [paper, ink] = toneOf(t.dark, format)
    return { paper, ink, title: { fontFamily: 'SourceSerif4-Regular', fontWeight: 'normal', letterSpacing: -0.4 } }
  },
  // Folio's covers have corner 12 (folio.tsx COVER_R).
  tileRadius: 12,
  // The cover is the slot's top CARD.height: outline that, not the title under it.
  selectFrame: { bottom: undefined, height: CARD.height, borderRadius: 14, top: 0 },
}
