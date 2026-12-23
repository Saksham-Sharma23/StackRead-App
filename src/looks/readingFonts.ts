import { luminance, type ReadingFont } from './appearance.ts'
import { READING_PALETTES, type ReadingPalette, type ReadingThemeName } from './palettes.ts'

/**
 * Reading type and page colours for the optional looks (TASKS3 L5). Pure, so
 * the tests run it directly; the loader that reads the font files is
 * readingFontLoader.ts.
 *
 * ## How a font reaches the viewer
 *
 * The viewer is deliberately inert — no file access, and a CSP whose only font
 * source is `data:` (viewerHtml.ts). So the font travels *in* the page: its two
 * faces are read from the APK's assets once, base64-encoded, and sent as one
 * `@font-face` block. Nothing about the WebView's settings or its CSP changes.
 *
 * Two faces per family — regular, and a bold for headings. Italic is left to
 * the browser to slant: a third face would be a third of the payload again for
 * the one style a reader can do without.
 */

type FontKey = Exclude<ReadingFont, 'default'>

export interface ReadingFontSpec {
  label: string
  /** Asset file names, without extension; also the React Native family names. */
  regular: string
  bold: string
  /** CSS generic family used until the face arrives, and if it never does. */
  fallback: 'serif' | 'sans-serif' | 'monospace'
}

export const READING_FONT_SPECS: Record<FontKey, ReadingFontSpec> = {
  literata: { label: 'Literata', regular: 'Literata-Regular', bold: 'Literata-SemiBold', fallback: 'serif' },
  sourceSerif: { label: 'Source Serif', regular: 'SourceSerif4-Regular', bold: 'SourceSerif4-SemiBold', fallback: 'serif' },
  atkinson: { label: 'Atkinson', regular: 'AtkinsonHyperlegible-Regular', bold: 'AtkinsonHyperlegible-Bold', fallback: 'sans-serif' },
  geist: { label: 'Geist', regular: 'Geist-Regular', bold: 'Geist-SemiBold', fallback: 'sans-serif' },
  mono: { label: 'Mono', regular: 'JetBrainsMono-Regular', bold: 'JetBrainsMono-Bold', fallback: 'monospace' },
}

/** The choices the Display sheet offers, in order. `default` is the viewer's own font. */
export const READING_FONT_CHOICES: { font: ReadingFont; label: string; preview?: string }[] = [
  { font: 'default', label: 'Original' },
  ...(Object.keys(READING_FONT_SPECS) as FontKey[]).map((font) => ({
    font,
    label: READING_FONT_SPECS[font].label,
    preview: READING_FONT_SPECS[font].regular,
  })),
]

/** The CSS family name inside the viewer, or '' for the viewer's own font. */
export function readingFontFamily(font: ReadingFont): string {
  if (font === 'default') return ''
  const s = READING_FONT_SPECS[font]
  return `"SR ${s.label}", ${s.fallback}`
}

/**
 * One `@font-face` block for both faces.
 *
 * Weight *ranges*, so every weight the viewer asks for maps to one of the two
 * real faces: body text (400) to regular, headings (the viewer uses 650) to
 * bold. A single declared weight would leave the browser synthesising the rest.
 */
export function fontFaceCss(font: FontKey, regularBase64: string, boldBase64: string): string {
  const family = `SR ${READING_FONT_SPECS[font].label}`
  const face = (b64: string, weights: string) =>
    `@font-face{font-family:"${family}";src:url(data:font/ttf;base64,${b64}) format("truetype");font-weight:${weights};font-style:normal;font-display:swap}`
  return face(regularBase64, '100 549') + face(boldBase64, '550 900')
}

// ----------------------------------------------------------- page colours

export type PageThemeKey = 'system' | 'light' | 'sepia' | 'mist' | 'dusk' | 'dark' | 'black'

/**
 * The reader's stored theme keys, drawn with the redesign's reading palettes.
 * The keys stay the ones Classic already stores, so a reader who switches look
 * keeps their page choice.
 */
export const LOOK_PAGE: Record<Exclude<PageThemeKey, 'system'>, ReadingThemeName> = {
  light: 'Paper',
  sepia: 'Sepia',
  mist: 'Mist',
  dusk: 'Dusk',
  dark: 'Night',
  black: 'OLED',
}

/** Page colours for a look; `system` follows the app's light or dark theme. */
export function lookPageColors(key: PageThemeKey, appIsDark: boolean): ReadingPalette {
  const name = key === 'system' ? (appIsDark ? 'Night' : 'Paper') : LOOK_PAGE[key]
  return READING_PALETTES[name]
}

/**
 * Classic's own pages: plain white and near-black, where the other looks have
 * cream paper. Restored by request after AUDIT7 U5 gave every look one set. An
 * empty `link` or `code` leaves the viewer's own. Mist and Dusk were never
 * Classic's, so a reader who picks one gets the palette's.
 */
const CLASSIC_PAGE: Partial<Record<PageThemeKey, PageColors>> = {
  light: { page: '#ffffff', ink: '#14141a', link: '', code: '' },
  sepia: { page: '#f4ecd8', ink: '#4a3f2f', link: '', code: '' },
  dark: { page: '#17171b', ink: '#e8e8ee', link: '', code: '' },
  black: { page: '#000000', ink: '#e8e8ee', link: '', code: '' },
}

export type PageColors = Pick<ReadingPalette, 'page' | 'ink' | 'link' | 'code'>

/** What a page is drawn with, in the look in use. Classic's Auto is the app's own surface. */
export function pageColors(key: PageThemeKey, classic: boolean, app: { dark: boolean; surface: string; fg: string }): PageColors {
  if (classic) {
    if (key === 'system') return { page: app.surface, ink: app.fg, link: '', code: '' }
    const own = CLASSIC_PAGE[key]
    if (own) return own
  }
  return lookPageColors(key, app.dark)
}

/** Everything else a page draws besides its paper and ink. */
export interface PageParts {
  bg: string
  fg: string
  fgDim: string
  accent: string
  border: string
  surfaceAlt: string
  surface: string
  gutter: string
}

const channels = (hex: string) => {
  const h = hex.length === 4 ? hex.replace(/[0-9a-f]/gi, '$&$&') : hex
  return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
}

/** `a` moved toward `b` by `t`, 0..1. */
function mix(a: string, b: string, t: number): string {
  const to = channels(b)
  return `#${channels(a)
    .map((c, i) => Math.round(c + (to[i] - c) * t).toString(16).padStart(2, '0'))
    .join('')}`
}

/** The ink, as pale as it can be on this page and still be read. */
function faint(ink: string, page: string): string {
  for (let t = 0.35; t > 0; t -= 0.05) {
    const c = mix(ink, page, t)
    if (contrast(c, page) >= 4.5) return c
  }
  return ink
}

/**
 * A page's table cells, rules, code blocks and faint text, made from the page's
 * own two colours.
 *
 * They used to be the app theme's. A Paper page in a dark app then drew its
 * tables with the app's near-black cells and the page's near-black ink: a
 * spreadsheet that could not be read at all, found on a phone. Only Classic's
 * Auto page is the app's own surface, so only it takes the app's colours.
 */
export function pageParts(key: PageThemeKey, classic: boolean, app: PageParts & { dark: boolean }): PageParts {
  if (classic && key === 'system') {
    const { bg, fg, fgDim, accent, border, surfaceAlt, surface, gutter } = app
    return { bg, fg, fgDim, accent, border, surfaceAlt, surface, gutter }
  }
  const p = pageColors(key, classic, app)
  const dark = luminance(p.page) < 0.2
  return {
    bg: p.page,
    surface: p.page,
    fg: p.ink,
    fgDim: 'ink2' in p && contrast(p.ink2 as string, p.page) >= 4.5 ? (p.ink2 as string) : faint(p.ink, p.page),
    // Classic's pages name no link colour; the app's will do where it can be read.
    accent: p.link || (contrast(app.accent, p.page) >= 4.5 ? app.accent : p.ink),
    border: mix(p.page, p.ink, 0.2),
    surfaceAlt: p.code || mix(p.page, p.ink, 0.07),
    gutter: dark ? mix(p.page, '#000000', 0.45) : mix(p.page, p.ink, 0.1),
  }
}

/** WCAG contrast of two hex colours. */
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** The order the Display sheet shows page themes in, with their names. */
export const PAGE_CHOICES: { key: PageThemeKey; label: string }[] = [
  { key: 'system', label: 'Auto' },
  { key: 'light', label: 'Paper' },
  { key: 'sepia', label: 'Sepia' },
  { key: 'mist', label: 'Mist' },
  { key: 'dusk', label: 'Dusk' },
  { key: 'dark', label: 'Night' },
  { key: 'black', label: 'OLED' },
]
