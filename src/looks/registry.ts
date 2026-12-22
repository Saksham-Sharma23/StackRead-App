import { useAppearance } from '../store/appearance'
import { useLook } from '../ui/theme'
import { switchLook, type ActiveLook, type FolioMode, type Look } from './appearance'
import type { ThemeName } from './palettes'
import type { Skin } from './skin'

/**
 * Which skin draws each look. Classic has none, on purpose: a screen that gets
 * `undefined` renders exactly what it rendered before looks existed (its
 * chrome is `CLASSIC_BOARD` / `CLASSIC_READER`).
 *
 * ## Loaded on first use, not at startup
 *
 * The board and the shared sheets ask for the skin, and both are in the startup
 * graph. Static imports here would make every launch — Classic included —
 * evaluate every look and react-native-svg behind them. A `require` inside
 * a function is only evaluated when called (Metro's `inlineRequires` is off, so
 * this is the explicit form of it), so a look's code loads the first time that
 * look is drawn and never otherwise. `startupBundle.test.ts` pins this.
 *
 */
const LOADERS: Partial<Record<ActiveLook, () => Skin>> = {
  folio: () => require('./folio').folioSkin,
  modern: () => require('./modern').modernSkin,
  notebook: () => require('./notebook').notebookSkin,
  shelf: () => require('./shelf').shelfSkin,
  terminal: () => require('./terminal').terminalSkin,
}

const loaded = new Map<ActiveLook, Skin>()

/** The skin for a look, loading its module the first time. Same object every call. */
export function skinFor(look: ActiveLook): Skin | undefined {
  const hit = loaded.get(look)
  if (hit) return hit
  const load = LOADERS[look]
  if (!load) return undefined
  const skin = load()
  loaded.set(look, skin)
  return skin
}

/** The looks the picker offers, in order, with the theme each one starts in. */
export const LOOK_CHOICES: { look: Look; label: string; home?: ThemeName; follow?: [ThemeName, ThemeName] }[] = [
  { look: 'folio', label: 'Folio' },
  { look: 'classic', label: 'Classic' },
  { look: 'modern', label: 'Modern', home: 'Midnight', follow: ['Daylight', 'Midnight'] },
  { look: 'notebook', label: 'Notebook', home: 'Paper' },
  { look: 'shelf', label: 'Shelf', home: 'Ember' },
  { look: 'terminal', label: 'Terminal', home: 'Terminal' },
]

/**
 * Switches look, in the colours it was last left in (`switchLook`).
 *
 * Folio and Classic have their own light and dark (`setMode`). The first time a
 * palette look is chosen it takes the colours it is designed around: Modern a
 * light and a dark theme with the phone, the others one theme each.
 */
export function chooseLook(look: Look) {
  const s = useAppearance.getState()
  // One write, so no frame is drawn in the new look with the old one's colours.
  s.restore(switchLook(s.saved(), look, LOOK_CHOICES.find((c) => c.look === look) ?? {}))
}

/** Light or dark for a look with its own colours: Automatic (follow the phone), Light or Dark. */
export function setMode(look: 'folio' | 'classic', mode: FolioMode) {
  useAppearance.getState().set(look === 'folio' ? 'folioMode' : 'classicMode', mode)
}

export function useSkin(): Skin | undefined {
  return skinFor(useLook())
}

