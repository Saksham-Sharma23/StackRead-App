import { strict as assert } from 'node:assert'
import { test } from 'node:test'

import {
  CLASSIC_DARK,
  CLASSIC_LIGHT,
  DEFAULT_APPEARANCE,
  FOLIO_DARK,
  FOLIO_LIGHT,
  FREE_LOOKS,
  LOOKS,
  groupColorIndex,
  luminance,
  paletteTheme,
  resolveAppearance,
  previewTheme,
  sanitizeAppearance,
  switchLook,
  type StoredAppearance,
} from '../looks/appearance.ts'
import { ON_GROUP, PALETTES, READING_PALETTES, READING_THEME_NAMES, THEME_NAMES } from '../looks/palettes.ts'

/**
 * TASKS3 L0: the Pro looks and colour themes are optional. Folio (the default)
 * and Classic are free; a Pro look without Pro draws the default instead. The
 * guard is one function, `resolveAppearance`; these pin its rules, and that
 * the stored choice survives losing Pro so buying again restores it.
 */

const chose = (over: Partial<StoredAppearance>): StoredAppearance => ({ ...DEFAULT_APPEARANCE, ...over })

test('the default is Folio, Pro or not', () => {
  assert.equal(DEFAULT_APPEARANCE.look, 'folio')
  assert.equal(resolveAppearance(DEFAULT_APPEARANCE, false, true), FOLIO_DARK)
  assert.equal(resolveAppearance(DEFAULT_APPEARANCE, true, true), FOLIO_DARK)
})

test('Classic, once chosen, is drawn for everyone', () => {
  assert.equal(resolveAppearance(chose({ look: 'classic' }), false, false), CLASSIC_LIGHT)
  assert.equal(resolveAppearance(chose({ look: 'classic' }), true, true), CLASSIC_DARK)
})

test('Classic can be pinned light or dark, like Folio (AUDIT7 U5)', () => {
  assert.equal(resolveAppearance(chose({ look: 'classic', classicMode: 'dark' }), false, false), CLASSIC_DARK)
  assert.equal(resolveAppearance(chose({ look: 'classic', classicMode: 'light' }), false, true), CLASSIC_LIGHT)
  // Its own choice: Folio's does not change it, nor it Folio's.
  assert.equal(resolveAppearance(chose({ look: 'classic', folioMode: 'dark' }), false, false), CLASSIC_LIGHT)
  assert.equal(resolveAppearance(chose({ look: 'folio', classicMode: 'dark' }), false, false), FOLIO_LIGHT)
})

/*
 * Trying another look and coming back lost the colours the user had chosen
 * (AUDIT7 U6): every look wrote the same four fields.
 */
test('each look keeps its own colours while others are tried', () => {
  const mine = { theme: 'OLED', followSystem: false, lightTheme: 'Paper', darkTheme: 'OLED' } as const
  let s = chose({ look: 'terminal', ...mine })

  s = switchLook(s, 'notebook', { home: 'Paper' })
  assert.deepEqual(resolveAppearance(s, true, true), { look: 'notebook', theme: 'Paper' }, 'first time: its own theme')
  s = { ...s, followSystem: true, darkTheme: 'Midnight' }
  s = switchLook(s, 'folio', {})

  // A tile shows what choosing it gives.
  assert.equal(previewTheme('terminal', s, true, { home: 'Terminal' }), 'OLED')
  assert.equal(previewTheme('notebook', s, true, { home: 'Paper' }), 'Midnight')
  assert.equal(previewTheme('folio', s, true, {}), null)

  // And survives being saved and read back.
  s = sanitizeAppearance(JSON.parse(JSON.stringify(s)))
  const back = switchLook(s, 'terminal', { home: 'Terminal' })
  assert.deepEqual(resolveAppearance(back, true, false), { look: 'terminal', theme: 'OLED' })
  assert.equal(back.lightTheme, 'Paper')
  assert.equal(switchLook(back, 'terminal', { home: 'Terminal' }), back, 'choosing the look in use changes nothing')
})

/*
 * Modern and Shelf, and three colour themes, were removed in December 2026.
 * They are still in people's settings and backups.
 */
test('a saved look that was removed loads as Folio, and its colours are forgotten', () => {
  for (const look of ['modern', 'shelf']) {
    const s = sanitizeAppearance({ look, readingFont: 'literata', remembered: { [look]: { theme: 'Midnight' } } })
    assert.equal(s.look, 'folio')
    assert.equal(s.readingFont, 'literata', 'the rest of the choice stands')
    assert.deepEqual(s.remembered, {})
  }
})

test('a saved colour theme that was removed becomes the nearest one kept', () => {
  const s = sanitizeAppearance({
    look: 'notebook', theme: 'Sepia', lightTheme: 'Sepia', darkTheme: 'Forest', remembered: { terminal: { theme: 'Ember' } },
  })
  assert.equal(s.theme, 'Paper', 'a light board stays light')
  assert.equal(s.lightTheme, 'Paper')
  assert.equal(s.darkTheme, 'Midnight')
  assert.equal(s.remembered.terminal?.theme, 'Midnight')
  // A name that only looks like one, from the object's own prototype.
  assert.equal(sanitizeAppearance({ theme: 'constructor' }).theme, DEFAULT_APPEARANCE.theme)
})

test('a damaged memory of a look’s colours is dropped, not trusted', () => {
  const s = sanitizeAppearance({ remembered: { terminal: { theme: 'nope' }, notebook: 7, folio: { theme: 'Paper' } } })
  assert.equal(s.remembered.terminal?.theme, DEFAULT_APPEARANCE.theme)
  assert.equal(s.remembered.notebook, undefined)
  assert.ok(!('folio' in s.remembered))
  assert.deepEqual(sanitizeAppearance({ remembered: 'x' }).remembered, {})
})

test('without Pro every Pro look resolves to the default, Folio', () => {
  for (const look of LOOKS) {
    if (FREE_LOOKS.includes(look)) continue
    assert.equal(resolveAppearance(chose({ look, followSystem: false, theme: 'Paper' }), false, false), FOLIO_LIGHT, look)
  }
})

test('losing Pro does not change what was stored', () => {
  // Resolution is read-only: the same stored object resolves to the choice again
  // as soon as Pro is back.
  const stored = chose({ look: 'notebook', followSystem: false, theme: 'Paper' })
  const snapshot = JSON.stringify(stored)
  assert.equal(resolveAppearance(stored, false, false), FOLIO_LIGHT)
  assert.equal(JSON.stringify(stored), snapshot)
  assert.deepEqual(resolveAppearance(stored, true, false), { look: 'notebook', theme: 'Paper' })
})

test('with Pro, follow-system picks the light or dark theme', () => {
  const stored = chose({ look: 'notebook', followSystem: true, lightTheme: 'Paper', darkTheme: 'OLED' })
  assert.deepEqual(resolveAppearance(stored, true, false), { look: 'notebook', theme: 'Paper' })
  assert.deepEqual(resolveAppearance(stored, true, true), { look: 'notebook', theme: 'OLED' })
})

test('with Pro and follow-system off, the fixed theme wins', () => {
  const stored = chose({ look: 'terminal', followSystem: false, theme: 'Terminal', darkTheme: 'Midnight' })
  assert.deepEqual(resolveAppearance(stored, true, true), { look: 'terminal', theme: 'Terminal' })
})

test('sanitize keeps valid fields and replaces only the invalid ones', () => {
  assert.deepEqual(sanitizeAppearance(null), DEFAULT_APPEARANCE)
  assert.deepEqual(sanitizeAppearance('nonsense'), DEFAULT_APPEARANCE)
  const s = sanitizeAppearance({ look: 'gothic', theme: 'Paper', followSystem: 'yes', darkTheme: 'OLED', readingFont: 'comic' })
  assert.equal(s.look, 'folio')
  assert.equal(s.theme, 'Paper')
  assert.equal(s.followSystem, DEFAULT_APPEARANCE.followSystem)
  assert.equal(s.darkTheme, 'OLED')
  assert.equal(s.readingFont, 'default')
})

const HEX = /^#[0-9a-f]{6}$/

test('every app palette defines every role as hex', () => {
  for (const name of THEME_NAMES) {
    const p = PALETTES[name]
    for (const [role, v] of Object.entries(p)) {
      if (role === 'groups') continue
      assert.match(v as string, HEX, `${name}.${role}`)
    }
    assert.equal(p.groups.length, 5, name)
    for (const g of p.groups) assert.match(g, HEX, `${name} group`)
    assert.match(ON_GROUP[name], HEX, `${name} onGroup`)
  }
})

test('every reading palette defines every role as hex', () => {
  for (const name of READING_THEME_NAMES) {
    for (const [role, v] of Object.entries(READING_PALETTES[name])) assert.match(v, HEX, `${name}.${role}`)
  }
})

test('text on each theme is readable: ink on bg is at least 7:1', () => {
  const ratio = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return (hi + 0.05) / (lo + 0.05)
  }
  for (const name of THEME_NAMES) {
    const p = PALETTES[name]
    assert.ok(ratio(p.ink, p.bg) >= 7, `${name} ink/bg ${ratio(p.ink, p.bg).toFixed(2)}`)
    assert.ok(ratio(p.ink2, p.bg) >= 4.5, `${name} ink2/bg ${ratio(p.ink2, p.bg).toFixed(2)}`)
  }
})

test('palette themes are built once and keep the Theme shape', () => {
  for (const name of THEME_NAMES) {
    const t = paletteTheme(name)
    assert.equal(paletteTheme(name), t, 'same object on every call')
    assert.equal(t.bg, PALETTES[name].bg)
    assert.equal(t.surfaceAlt, PALETTES[name].raised)
    assert.equal(t.border, PALETTES[name].line)
    assert.equal(t.navScrim.length, 4)
    assert.equal(t.ext.name, name)
  }
  assert.equal(paletteTheme('Midnight').dark, true)
  assert.equal(paletteTheme('Daylight').dark, false)
  assert.equal(paletteTheme('Paper').dark, false)
  assert.equal(paletteTheme('OLED').dark, true)
})

test('group colour is stable, in range, and spreads across ids', () => {
  assert.equal(groupColorIndex('abc123'), groupColorIndex('abc123'))
  const seen = new Set<number>()
  for (let i = 0; i < 200; i++) {
    const c = groupColorIndex(`group-${i}`)
    assert.ok(c >= 0 && c <= 4)
    seen.add(c)
  }
  assert.equal(seen.size, 5)
})
