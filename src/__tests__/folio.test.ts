import { strict as assert } from 'node:assert'
import { test } from 'node:test'

import {
  DEFAULT_APPEARANCE,
  FOLIO_DARK,
  FOLIO_LIGHT,
  folioTheme,
  isLookLocked,
  luminance,
  modeIsDark,
  resolveAppearance,
  sanitizeAppearance,
  type StoredAppearance,
} from '../looks/appearance.ts'
import { FOLIO_PALETTES, THEME_NAMES } from '../looks/palettes.ts'

/**
 * Folio is the default look (it began as a trial behind its own switch). It
 * is free, it follows the phone between light and dark unless the user pins
 * one, and a switch saved by an older build carries over as the choice it was.
 */

const chose = (over: Partial<StoredAppearance>): StoredAppearance => ({ ...DEFAULT_APPEARANCE, ...over })

test('Folio is the default look, following the phone', () => {
  assert.equal(DEFAULT_APPEARANCE.look, 'folio')
  assert.equal(DEFAULT_APPEARANCE.folioMode, 'system')
  assert.equal(sanitizeAppearance(null).look, 'folio')
  assert.equal(resolveAppearance(DEFAULT_APPEARANCE, false, false), FOLIO_LIGHT)
  assert.equal(resolveAppearance(DEFAULT_APPEARANCE, false, true), FOLIO_DARK)
})

test('Folio is free: drawn with or without Pro, never locked', () => {
  for (const isPro of [false, true]) {
    assert.equal(resolveAppearance(chose({ look: 'folio' }), isPro, false), FOLIO_LIGHT)
    assert.equal(isLookLocked('folio', isPro), false)
  }
})

test('a pinned mode wins over the phone; Automatic follows it', () => {
  for (const systemDark of [false, true]) {
    assert.equal(resolveAppearance(chose({ folioMode: 'light' }), false, systemDark), FOLIO_LIGHT)
    assert.equal(resolveAppearance(chose({ folioMode: 'dark' }), false, systemDark), FOLIO_DARK)
    assert.equal(resolveAppearance(chose({ folioMode: 'system' }), false, systemDark), systemDark ? FOLIO_DARK : FOLIO_LIGHT)
    assert.equal(modeIsDark('system', systemDark), systemDark)
  }
})

test('the mode is kept apart from the palette looks’ themes', () => {
  // Pinning Folio dark must not touch what Notebook or Terminal would draw.
  const stored = chose({ look: 'terminal', followSystem: false, theme: 'Midnight', folioMode: 'dark' })
  assert.deepEqual(resolveAppearance(stored, true, false), { look: 'terminal', theme: 'Midnight' })
})

test('an old Folio switch that was on loads as the Folio look', () => {
  assert.equal(sanitizeAppearance({ look: 'classic', folio: true }).look, 'folio')
  assert.equal(sanitizeAppearance({ look: 'notebook', folio: true }).look, 'folio')
  // Off, or not a boolean: the stored look stands.
  assert.equal(sanitizeAppearance({ look: 'notebook', folio: false }).look, 'notebook')
  assert.equal(sanitizeAppearance({ look: 'classic', folio: 'yes' }).look, 'classic')
  // And nothing of the old field is written back.
  assert.ok(!('folio' in sanitizeAppearance({ folio: true })))
})

test('sanitize keeps a valid mode and replaces anything else', () => {
  assert.equal(sanitizeAppearance({ folioMode: 'dark' }).folioMode, 'dark')
  assert.equal(sanitizeAppearance({ folioMode: 'dim' }).folioMode, 'system')
  assert.equal(sanitizeAppearance({ folioMode: 1 }).folioMode, 'system')
})

test('Folio resolves to one shared object per mode', () => {
  assert.equal(resolveAppearance(chose({}), false, false), resolveAppearance(chose({}), true, false))
  assert.notEqual(FOLIO_LIGHT, FOLIO_DARK)
})

test('the Library menu has no Folio switch any more', async () => {
  const { readFileSync } = await import('node:fs')
  const board = readFileSync('src/screens/LibraryScreen.tsx', 'utf8')
  assert.doesNotMatch(board, /key: 'folio'/)
  assert.doesNotMatch(board, /setFolio\(/)
})

test('Folio palettes are not offered as Appearance colour themes', () => {
  for (const name of THEME_NAMES) assert.ok(!String(name).toLowerCase().includes('folio'), name)
})

test('Folio themes are built once, light and dark, and readable', () => {
  const ratio = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return (hi + 0.05) / (lo + 0.05)
  }
  for (const dark of [false, true]) {
    const t = folioTheme(dark)
    assert.equal(folioTheme(dark), t, 'same object on every call')
    assert.equal(t.dark, dark)
    const p = FOLIO_PALETTES[dark ? 'dark' : 'light']
    assert.equal(t.bg, p.bg)
    assert.ok(ratio(p.ink, p.bg) >= 7, `ink/bg ${ratio(p.ink, p.bg).toFixed(2)}`)
    assert.ok(ratio(p.ink2, p.bg) >= 4.5, `ink2/bg ${ratio(p.ink2, p.bg).toFixed(2)}`)
    assert.ok(ratio(p.accent, p.surface) >= 4.5, `accent/surface ${ratio(p.accent, p.surface).toFixed(2)}`)
  }
})

test('expo-blur is reached only through the optional-module guard', async () => {
  // Its module calls requireNativeViewManager on import, and the blur target
  // wraps the whole app, so a static import would break launch on any dev
  // client built before expo-blur was added — in every look, not just Folio.
  const { readFileSync, readdirSync, statSync } = await import('node:fs')
  const { join } = await import('node:path')
  const glass = readFileSync('src/ui/Glass.tsx', 'utf8')
  assert.ok(glass.includes("requireOptionalNativeModule('ExpoBlur')"), 'Glass must check for the native module first')
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f)
      return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(f) ? [p] : []
    })
  for (const file of [...walk('src'), 'App.tsx']) {
    if (file.includes('__tests__')) continue
    const src = readFileSync(file, 'utf8')
    assert.ok(!/from ['"]expo-blur['"]/.test(src), `${file} imports expo-blur directly; use ui/Glass`)
  }
})

test('Android’s own dialogs take Folio’s accent, not AppCompat’s teal', async () => {
  const { readFileSync } = await import('node:fs')
  const plugin = readFileSync('plugins/withDialogAccent.js', 'utf8')
  const light = /const LIGHT = '(#[0-9A-Fa-f]{6})'/.exec(plugin)?.[1]
  const dark = /const DARK = '(#[0-9A-Fa-f]{6})'/.exec(plugin)?.[1]
  assert.equal(light?.toLowerCase(), FOLIO_PALETTES.light.accent)
  assert.equal(dark?.toLowerCase(), FOLIO_PALETTES.dark.accent)
  const app = JSON.parse(readFileSync('app.json', 'utf8'))
  assert.ok(app.expo.plugins.includes('./plugins/withDialogAccent'), 'the plugin is registered')
})

test('glass without blur is opaque, so page text cannot read through a sheet', async () => {
  const { readFileSync } = await import('node:fs')
  const glass = readFileSync('src/ui/Glass.tsx', 'utf8')
  assert.match(glass, /backgroundColor: solidTint\(tint\)/, 'with nothing to blur the tint is solid')
  // The helper, rebuilt from source: Glass.tsx imports react-native and cannot load here.
  const body = /export function solidTint[\s\S]*?\n\}/.exec(glass)?.[0]
  assert.ok(body)
  // The constant read from the source too: at 0.97 a page of text still read
  // through a dark sheet on a device, so what is pinned is "opaque".
  const alpha = Number(/export const SOLID_ALPHA = ([\d.]+)/.exec(glass)?.[1])
  assert.equal(alpha, 1, 'no ghost of the page through a sheet')
  const solidTint = new Function(`const SOLID_ALPHA = ${alpha}; ${body.replace('export ', '').replace(/: string/g, '')}; return solidTint`)()
  assert.equal(solidTint('rgba(28,28,30,0.80)'), 'rgba(28,28,30,1)')
  assert.equal(solidTint('rgba(246, 246, 248, 0.84)'), 'rgba(246,246,248,1)')
  assert.equal(solidTint('rgba(0,0,0,1)'), 'rgba(0,0,0,1)')
  assert.equal(solidTint('#ffffff'), '#ffffff')
})
