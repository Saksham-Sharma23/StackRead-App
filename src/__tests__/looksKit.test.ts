import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, relative } from 'node:path'

import { runOnFakeDevice } from './support/device.ts'
import type { LookKit } from '../looks/skin.ts'

/*
 * One app in every look (AUDIT7 A2, U1–U4, U8, U9). A look supplies its type,
 * corners and colours; one set of parts draws every sheet, prompt, toast and
 * menu from them. The kits here are the real ones.
 */

runOnFakeDevice({
  'react-native': {
    StyleSheet: { hairlineWidth: 0.5, create: (s: unknown) => s },
    useColorScheme: () => 'light',
    Platform: { OS: 'android' },
  },
  'store/appearance': { useResolvedAppearance: () => ({ look: 'classic', dark: false }) },
})

const { makeKit, CLASSIC_KIT, CLASSIC_FONTS } = await import('../looks/makeKit.ts')
const { FOLIO_KIT } = await import('../looks/folioKit.ts')
const { folioTheme, luminance, paletteTheme } = await import('../looks/appearance.ts')
const { THEME_NAMES } = await import('../looks/palettes.ts')
const { light, dark } = await import('../ui/theme.ts')

const SRC = fileURLToPath(new URL('../', import.meta.url))
const source = (path: string) => readFileSync(join(SRC, path), 'utf8')
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : files(path)
    return /\.tsx?$/.test(name) ? [path] : []
  })
const code = files(SRC).map((path) => ({ path: relative(SRC, path).replace(/\\/g, '/'), text: readFileSync(path, 'utf8') }))

const rounded = makeKit({ fonts: CLASSIC_FONTS, corner: 12 })
const square = makeKit({ fonts: CLASSIC_FONTS, corner: 0 })
const palettes = THEME_NAMES.map((name) => ({ name: name as string, theme: paletteTheme(name) }))
const cases: { name: string; kit: LookKit; theme: typeof light }[] = [
  ...[
    { name: 'Classic light', theme: light },
    { name: 'Classic dark', theme: dark },
  ].map((c) => ({ ...c, kit: CLASSIC_KIT })),
  ...[false, true].map((d) => ({ name: `Folio ${d ? 'dark' : 'light'}`, theme: folioTheme(d), kit: FOLIO_KIT })),
  ...palettes.map((c) => ({ ...c, kit: rounded })),
  ...palettes.map((c) => ({ ...c, name: `${c.name}, square`, kit: square })),
]

/** A colour over an opaque one, as the screen shows it. */
function over(colour: string, under: string): string {
  const m = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(colour)
  if (!m) return colour
  const base = [1, 3, 5].map((i) => parseInt(under.slice(i, i + 2), 16))
  const mixed = [m[1], m[2], m[3]].map((v, i) => Math.round(Number(v) * Number(m[4]) + base[i] * (1 - Number(m[4]))))
  return `#${mixed.map((v) => v.toString(16).padStart(2, '0')).join('')}`
}
const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

test('every look has a kit, with every part in it', () => {
  // `LookKit` has no optional fields, and a skin cannot leave the kit out.
  const skin = source('looks/skin.ts')
  const kit = skin.slice(skin.indexOf('export interface LookKit'), skin.indexOf('export interface Skin'))
  assert.doesNotMatch(kit, /^  \w+\?:/m)
  assert.match(skin, /^  kit: LookKit$/m)
  assert.deepEqual(Object.keys(FOLIO_KIT).sort(), Object.keys(CLASSIC_KIT).sort())
})

for (const { name, kit, theme } of cases) {
  test(`${name}: buttons, rows and prompts are readable`, () => {
    const sheet = kit.sheet(theme).fill
    const read = (what: string, ink: string, fill: string, on = sheet) => {
      const c = contrast(ink, over(fill, on))
      assert.ok(c >= 4.5, `${what} is ${c.toFixed(2)}`)
    }
    for (const part of ['primary', 'secondary'] as const) {
      const { ink, fill } = kit[part](theme)
      read(`${part} button`, ink, fill)
    }
    const surfaces = {
      sheet,
      panel: kit.panel(theme).backgroundColor as string,
      menu: kit.menu(theme).fill,
      float: kit.float(theme).backgroundColor as string,
      field: kit.field(theme).backgroundColor as string,
    }
    for (const [where, fill] of Object.entries(surfaces)) {
      for (const ink of ['fg', 'fgDim', 'fgFaint', 'danger', 'accent'] as const) read(`${ink} on ${where}`, theme[ink], fill)
    }
  })
}

/*
 * Glass shows what is behind it, so its text is checked over the worst that can
 * be: a black cover or page, and a white one. `fgDim`, `fgFaint` and coloured
 * text are only ever on a panel; straight on the glass there are two inks.
 */
for (const isDark of [false, true]) {
  test(`Folio ${isDark ? 'dark' : 'light'}: text on glass is readable whatever is behind it`, () => {
    const theme = folioTheme(isDark)
    for (const behind of ['#000000', '#ffffff']) {
      const sheet = over(FOLIO_KIT.sheet(theme).glass!, behind)
      const menu = over(FOLIO_KIT.menu(theme).glass!, behind)
      const panel = over(FOLIO_KIT.panel(theme).backgroundColor as string, sheet)
      const field = over(FOLIO_KIT.field(theme).backgroundColor as string, sheet)
      const read = (what: string, ink: string, on: string) => {
        const c = contrast(ink, on)
        assert.ok(c >= 4.5, `${what} over ${behind} is ${c.toFixed(2)}`)
      }
      read('fg on the sheet', theme.fg, sheet)
      read('onSheet', FOLIO_KIT.onSheet(theme), sheet)
      read('fg on the menu', theme.fg, menu)
      const { ink, fill } = FOLIO_KIT.secondary(theme)
      read('secondary button', ink, over(fill, sheet))
      for (const k of ['fg', 'fgDim', 'fgFaint', 'danger', 'accent'] as const) {
        read(`${k} on a panel`, theme[k], panel)
        read(`${k} on a field`, theme[k], field)
      }
    }
  })
}

test('the glass is thin enough to be glass', () => {
  // It was 0.80 to 0.86 under a second white layer of the blur library's own:
  // a twelfth of the board came through, and it looked like fog.
  for (const isDark of [false, true]) {
    for (const surface of [FOLIO_KIT.sheet, FOLIO_KIT.menu]) {
      const alpha = Number(/([\d.]+)\)$/.exec(surface(folioTheme(isDark)).glass!)?.[1])
      assert.ok(alpha <= 0.75, `tint ${alpha}`)
    }
  }
  const intensity = Number(/const INTENSITY = (\d+)/.exec(source('ui/Glass.tsx'))?.[1])
  assert.ok(intensity <= 5, 'expo-blur’s own overlay grows with its intensity')
})

test('nothing but the two inks is drawn straight on a sheet', () => {
  // Coloured and quiet text goes on a panel, or takes `onSheet`.
  for (const path of ['components/ActionSheet.tsx', 'components/MoveSheet.tsx', 'components/TocSheet.tsx', 'components/PdfTextSheet.tsx', 'looks/sheets.tsx']) {
    const text = source(path)
    for (const style of ['subtitle', 'sheetSub', 'count', 'note', 'section', 'groupName']) {
      for (const [, ink] of text.matchAll(new RegExp(`styles\\.${style}, \\{ color: ([^}]+?) \\}`, 'g'))) {
        assert.equal(ink, 'kit.onSheet(theme)', `${path} ${style}`)
      }
    }
  }
})

test('no shared part asks which look it is in', () => {
  for (const { path, text } of code) {
    if (!path.startsWith('components/')) continue
    assert.doesNotMatch(text, /\buseLook\(\)|look === 'folio'|\bkit \?|\bkit\?\.|\bfonts\?\./, path)
  }
})

test('nothing is drawn plain white on the accent (AUDIT7 U8)', () => {
  for (const { path, text } of code) {
    assert.doesNotMatch(text, /backgroundColor: theme\.accent[^\n]*color: '(#fff|white|#ffffff)'/i, path)
  }
  assert.match(source('components/DraggableCard.tsx'), /styles\.selectCheck, \{ color: theme\.onAccent \}/)
})

test('one switch, one stepper, one of each sheet', () => {
  for (const { path, text } of code) {
    assert.doesNotMatch(text, /^import \{[^}]*\bSwitch\b[^}]*\} from 'react-native'/m, `${path} draws Android's own switch`)
  }
})

/**
 * Labels were 9.5 to 11 pt (AUDIT7 U9). The three left are captions in the
 * reader's bars, put back to their old size when the user asked for the reader's
 * old look: the name each one labels is drawn larger beside it.
 */
const SMALL_CAPTIONS = ['looks/folio.tsx pickLabel 10', 'looks/folio.tsx nextLabel 11', 'looks/layout.tsx caption 11']
test('no text in the app is smaller than 12, but for the reader bars’ captions', () => {
  for (const { path, text } of code) {
    for (const [, line, size] of text.matchAll(/^(.*?)fontSize: (\d+(?:\.\d+)?)\b/gm)) {
      if (SMALL_CAPTIONS.includes(`${path} ${line.trim().split(':')[0]} ${size}`)) continue
      assert.ok(Number(size) >= 12, `${path} has text at ${size}`)
    }
  }
})

test('the small buttons are 48 across, or reach it', () => {
  assert.match(source('components/StepButton.tsx'), /export const TOUCH = 48/)
  // Drawn small, caught large: the dot sits inside a 48 dp target.
  for (const path of ['components/FileCard.tsx', 'looks/folio.tsx']) {
    const text = source(path)
    assert.match(text, /menuDot:/, path)
    const target = /\n  menu(?:Btn|Hit): \{([^}]*)\}/.exec(text)?.[1] ?? ''
    assert.match(target, /width: (48|TOUCH), height: (48|TOUCH)/, `${path} card menu`)
  }
})
