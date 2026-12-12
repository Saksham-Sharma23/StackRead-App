import { strict as assert } from 'node:assert'
import { test } from 'node:test'

import {
  DEFAULT_APPEARANCE,
  FOLIO_DARK,
  FOLIO_LIGHT,
  folioTheme,
  luminance,
  resolveAppearance,
  sanitizeAppearance,
  type StoredAppearance,
} from '../looks/appearance.ts'
import { FOLIO_PALETTES, THEME_NAMES } from '../looks/palettes.ts'

/**
 * The Folio look is a trial behind its own switch (Library ⋯ → Folio look).
 * The promise to the user is that it can be turned off and everything is as it
 * was — so the switch must never touch the stored look or its colours, and it
 * must work for everyone, Pro or not. These pin that.
 */

const chose = (over: Partial<StoredAppearance>): StoredAppearance => ({ ...DEFAULT_APPEARANCE, ...over })

test('Folio is off by default', () => {
  assert.equal(DEFAULT_APPEARANCE.folio, false)
  assert.equal(sanitizeAppearance(null).folio, false)
})

test('a stored appearance from before Folio existed loads with Folio off', () => {
  const old = { look: 'notebook', theme: 'Paper', followSystem: false, lightTheme: 'Daylight', darkTheme: 'Midnight', readingFont: 'literata' }
  const s = sanitizeAppearance(old)
  assert.equal(s.folio, false)
  assert.equal(s.look, 'notebook')
  assert.equal(s.readingFont, 'literata')
})

test('sanitize keeps a boolean and rejects anything else', () => {
  assert.equal(sanitizeAppearance({ folio: true }).folio, true)
  assert.equal(sanitizeAppearance({ folio: 'yes' }).folio, false)
  assert.equal(sanitizeAppearance({ folio: 1 }).folio, false)
})

test('Folio on wins over any stored look, with or without Pro', () => {
  for (const isPro of [false, true]) {
    for (const look of ['classic', 'modern', 'notebook', 'shelf', 'terminal'] as const) {
      assert.equal(resolveAppearance(chose({ look, folio: true }), isPro, false), FOLIO_LIGHT, `${look} pro=${isPro}`)
      assert.equal(resolveAppearance(chose({ look, folio: true }), isPro, true), FOLIO_DARK, `${look} pro=${isPro}`)
    }
  }
})

test('turning Folio off restores exactly the previous look and colours', () => {
  const before = chose({ look: 'shelf', followSystem: false, theme: 'Ember' })
  const on = { ...before, folio: true }
  const off = { ...on, folio: false }
  assert.deepEqual(resolveAppearance(off, true, false), resolveAppearance(before, true, false))
  // Only the flag differs between on and off.
  assert.deepEqual({ ...on, folio: false }, before)
})

test('Folio follows the phone: one shared object per mode', () => {
  assert.equal(resolveAppearance(chose({ folio: true }), false, false), resolveAppearance(chose({ folio: true }), true, false))
  assert.notEqual(FOLIO_LIGHT, FOLIO_DARK)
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
