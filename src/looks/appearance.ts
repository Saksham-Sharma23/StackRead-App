import type { Theme } from '../ui/theme.ts'
import { FOLIO_PALETTES, PALETTES, THEME_NAMES, type Palette, type ThemeName } from './palettes.ts'

/**
 * Which look and colour theme the app draws with — the pure half.
 *
 * Folio is the default look and, with Classic, always free. The rule that
 * keeps the Pro looks optional lives in one place, `resolveAppearance`: the
 * *stored* choice is kept exactly as the user made it, and resolution draws
 * the default (Folio) whenever a Pro look is chosen without Pro. So a refund
 * or a lapsed entitlement falls back without deleting anything, and buying
 * again brings the choice straight back. Nothing else in the app asks whether
 * the user is Pro in order to pick colours.
 *
 * No React or React Native here, so the tests run it directly.
 */

export const LOOKS = ['folio', 'classic', 'modern', 'notebook', 'shelf', 'terminal'] as const
export type Look = (typeof LOOKS)[number]

/**
 * The look actually drawn. Since Folio became a stored look this is simply
 * `Look`; the alias stays so the skin registry keeps one name for "drawn".
 */
export type ActiveLook = Look

/** The looks no one pays for. */
export const FREE_LOOKS: readonly Look[] = ['folio', 'classic']

export const READING_FONTS = ['default', 'literata', 'sourceSerif', 'atkinson', 'geist', 'mono'] as const
export type ReadingFont = (typeof READING_FONTS)[number]

/** Folio's light or dark: follow the phone, or pin one. */
export const FOLIO_MODES = ['system', 'light', 'dark'] as const
export type FolioMode = (typeof FOLIO_MODES)[number]

/** What is saved. Every field is the user's own choice, Pro or not. */
export interface StoredAppearance {
  look: Look
  /** The theme used when `followSystem` is off (the palette looks). */
  theme: ThemeName
  /** Switch between `lightTheme` and `darkTheme` with the phone's setting. */
  followSystem: boolean
  lightTheme: ThemeName
  darkTheme: ThemeName
  /** `default` keeps the reader's current typeface. */
  readingFont: ReadingFont
  /** Folio's light/dark. Its own field, so it never disturbs a palette look's themes. */
  folioMode: FolioMode
}

export const DEFAULT_APPEARANCE: StoredAppearance = {
  look: 'folio',
  theme: 'Midnight',
  followSystem: true,
  lightTheme: 'Daylight',
  darkTheme: 'Midnight',
  readingFont: 'default',
  folioMode: 'system',
}

/** What to draw with. Classic carries no theme: it keeps its own colours. */
export type ResolvedAppearance =
  | { look: 'classic' }
  | { look: 'folio'; dark: boolean }
  | { look: Exclude<Look, 'classic' | 'folio'>; theme: ThemeName }

/** One shared object, so React sees the same value every time Classic resolves. */
export const CLASSIC: ResolvedAppearance = Object.freeze({ look: 'classic' as const })
/** Folio's two resolutions, shared for the same reason. */
export const FOLIO_LIGHT: ResolvedAppearance = Object.freeze({ look: 'folio' as const, dark: false })
export const FOLIO_DARK: ResolvedAppearance = Object.freeze({ look: 'folio' as const, dark: true })

/** Whether Folio draws dark: its pinned mode, or the phone's. */
export function folioIsDark(mode: FolioMode, systemDark: boolean): boolean {
  return mode === 'system' ? systemDark : mode === 'dark'
}

/**
 * Folio and Classic draw for everyone. A Pro look draws only with Pro, and
 * otherwise falls back to the default — Folio — rather than to Classic, so
 * the fallback is the app as it ships.
 */
export function resolveAppearance(stored: StoredAppearance, isPro: boolean, systemDark: boolean): ResolvedAppearance {
  if (stored.look === 'classic') return CLASSIC
  if (stored.look === 'folio' || !isPro) return folioIsDark(stored.folioMode, systemDark) ? FOLIO_DARK : FOLIO_LIGHT
  const theme = stored.followSystem ? (systemDark ? stored.darkTheme : stored.lightTheme) : stored.theme
  return { look: stored.look, theme }
}

/**
 * The colour theme a look's tile on the Appearance screen previews, or null
 * for Classic and Folio (which draw with their own light/dark colours).
 *
 * The look in use previews exactly what it would draw — the stored theme, or
 * the light/dark pair following the phone. Any other look previews what
 * choosing it would give: its pair if it follows the phone (Modern), else its
 * home theme. So every tile is a true picture of the board you would get.
 */
export function previewTheme(
  look: Look,
  stored: StoredAppearance,
  systemDark: boolean,
  choice: { home?: ThemeName; follow?: readonly [ThemeName, ThemeName] },
): ThemeName | null {
  if (look === 'classic' || look === 'folio') return null
  if (look === stored.look) {
    return stored.followSystem ? (systemDark ? stored.darkTheme : stored.lightTheme) : stored.theme
  }
  if (choice.follow) return systemDark ? choice.follow[1] : choice.follow[0]
  return choice.home ?? stored.theme
}

/** Whether a look is behind the paywall for this user. Folio and Classic never are. */
export function isLookLocked(look: Look, isPro: boolean): boolean {
  return !FREE_LOOKS.includes(look) && !isPro
}

/**
 * Reads whatever was saved and keeps only valid values, field by field.
 *
 * Storage outlives code: a value written by a newer build, or a look that was
 * later renamed, must fall back to the default for that field rather than throw
 * on launch or leave a hole the UI cannot render.
 *
 * Before Folio was a look it was a switch (`folio: true`) over the stored look.
 * A saved switch that was on means the user chose Folio, so it loads as the
 * look; one that was off leaves their look as it was.
 */
export function sanitizeAppearance(raw: unknown): StoredAppearance {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T =>
    typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback
  return {
    look: r.folio === true ? 'folio' : pick(r.look, LOOKS, DEFAULT_APPEARANCE.look),
    theme: pick(r.theme, THEME_NAMES, DEFAULT_APPEARANCE.theme),
    followSystem: typeof r.followSystem === 'boolean' ? r.followSystem : DEFAULT_APPEARANCE.followSystem,
    lightTheme: pick(r.lightTheme, THEME_NAMES, DEFAULT_APPEARANCE.lightTheme),
    darkTheme: pick(r.darkTheme, THEME_NAMES, DEFAULT_APPEARANCE.darkTheme),
    readingFont: pick(r.readingFont, READING_FONTS, DEFAULT_APPEARANCE.readingFont),
    folioMode: pick(r.folioMode, FOLIO_MODES, DEFAULT_APPEARANCE.folioMode),
  }
}

// ------------------------------------------------------------------- theme

/** The extra roles a non-Classic look needs, on top of today's `Theme`. */
export interface LookExtras {
  name: ThemeName | 'Folio' | 'Folio Dark'
  onAccent: string
  rule: string
  margin: string
  groups: Palette['groups']
}
export type LookTheme = Theme & { ext: LookExtras }

const rgb = (hex: string): [number, number, number] => {
  const h = hex.replace('#', '')
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}
const rgba = (hex: string, a: number) => `rgba(${rgb(hex).join(',')},${a})`
/** Relative luminance, WCAG definition. */
export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
/** Moves a colour toward black by `amount` (0..1). */
const shade = (hex: string, amount: number) =>
  '#' + rgb(hex).map((c) => Math.round(c * (1 - amount)).toString(16).padStart(2, '0')).join('')

/**
 * A full `Theme` from a palette, so today's components can draw with it
 * unchanged. The derived roles follow the same rules theme.ts uses for Classic:
 * the nav scrim is a ramp of `bg` at the same alphas, the overlay is black, and
 * the gutter is a darker step that still reads as separate from the page.
 */
function buildTheme(name: LookExtras['name'], p: Palette): LookTheme {
  const dark = luminance(p.bg) < 0.2
  const alphas = dark ? [0.2, 0.5, 0.78, 0.94] : [0.25, 0.55, 0.8, 0.94]
  return {
    dark,
    bg: p.bg,
    surface: p.surface,
    surfaceAlt: p.raised,
    border: p.line,
    fg: p.ink,
    fgDim: p.ink2,
    fgFaint: p.ink3,
    accent: p.accent,
    danger: p.danger,
    overlay: dark ? 'rgba(0,0,0,0.6)' : 'rgba(0,0,0,0.45)',
    gutter: dark ? shade(p.bg, 0.55) : shade(p.line, 0.15),
    navScrim: [rgba(p.bg, alphas[0]), rgba(p.bg, alphas[1]), rgba(p.bg, alphas[2]), rgba(p.bg, alphas[3])],
    navScrimEdge: dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.05)',
    ext: { name, onAccent: p.onAccent, rule: p.rule, margin: p.margin, groups: p.groups },
  }
}

// Built once per theme: a component that compares themes by reference must see
// the same object for the same theme, or every consumer re-renders on each read.
const built = new Map<ThemeName, LookTheme>()
export function paletteTheme(name: ThemeName): LookTheme {
  let t = built.get(name)
  if (!t) {
    t = buildTheme(name, PALETTES[name])
    built.set(name, t)
  }
  return t
}

const folioBuilt: { light?: LookTheme; dark?: LookTheme } = {}
/** Folio's light or dark theme, built once each (same identity rule as above). */
export function folioTheme(dark: boolean): LookTheme {
  const k = dark ? 'dark' : 'light'
  return (folioBuilt[k] ??= buildTheme(dark ? 'Folio Dark' : 'Folio', FOLIO_PALETTES[k]))
}

// ------------------------------------------------------------- group colour

/**
 * Which of the five group colours a group gets, from its id.
 *
 * Derived rather than stored so it needs no schema change, no migration and no
 * entry in backups. FNV-1a, because it is tiny and spreads short ids well. A
 * user-chosen colour can later be stored and take precedence over this.
 */
export function groupColorIndex(groupId: string): 0 | 1 | 2 | 3 | 4 {
  let h = 0x811c9dc5
  for (let i = 0; i < groupId.length; i++) {
    h ^= groupId.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return ((h >>> 0) % 5) as 0 | 1 | 2 | 3 | 4
}
