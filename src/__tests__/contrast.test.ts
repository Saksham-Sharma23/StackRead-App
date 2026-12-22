import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { FOLIO_PALETTES, PALETTES } from '../looks/palettes.ts'
import { luminance } from '../looks/appearance.ts'

/*
 * Small text stays readable in every theme (AUDIT7 U8). Faint text was between
 * 2.5 and 4.3 to 1 in all twelve; accessibility guidance asks for 4.5.
 */

const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

/** Classic's colours, read from the source: theme.ts needs React Native to load. */
function classic(name: string) {
  const source = readFileSync(new URL('../ui/theme.ts', import.meta.url), 'utf8')
  const block = source.slice(source.indexOf(`const ${name}: Theme = {`))
  const pick = (key: string) => {
    const hex = new RegExp(`^  ${key}: '(#[0-9a-f]{6})'`, 'm').exec(block)?.[1]
    assert.ok(hex, `${name} ${key}`)
    return hex
  }
  return {
    bg: pick('bg'), surface: pick('surface'), raised: pick('surfaceAlt'),
    ink: pick('fg'), ink2: pick('fgDim'), ink3: pick('fgFaint'),
    accent: pick('accent'), onAccent: pick('onAccent'), danger: pick('danger'),
  }
}

const themes = {
  ...PALETTES,
  'Folio light': FOLIO_PALETTES.light,
  'Folio dark': FOLIO_PALETTES.dark,
  'Classic light': classic('light'),
  'Classic dark': classic('dark'),
}

for (const [name, p] of Object.entries(themes)) {
  test(`${name}: text is readable on every surface, and on the accent`, () => {
    for (const ink of ['ink', 'ink2', 'ink3'] as const) {
      for (const on of ['bg', 'surface', 'raised'] as const) {
        const c = contrast(p[ink], p[on])
        assert.ok(c >= 4.5, `${ink} on ${on} is ${c.toFixed(2)}`)
      }
    }
    for (const on of ['bg', 'surface'] as const) assert.ok(contrast(p.danger, p[on]) >= 4.5, `danger on ${on}`)
    assert.ok(contrast(p.onAccent, p.accent) >= 4.5, 'onAccent')
  })
}
