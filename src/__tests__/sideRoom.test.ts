import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

/*
 * Sideways, the phone's navigation buttons sit at a side of the screen and take
 * every touch there. The reader's ⋯ button was under them (AUDIT7 P20).
 */

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

test('P20: both reader bars of every look keep clear of the sides', () => {
  for (const look of ['looks/classicReader.tsx', 'looks/folio.tsx', 'looks/layout.tsx']) {
    const text = source(look)
    assert.equal(text.match(/= useSideRoom\(\d+\)/g)?.length, 2, `${look}: the top bar and the bottom one`)
    assert.match(text, /(topBar|rTop), sides, /, look)
    assert.match(text, /(bottomBar|rBottom), sides, /, look)
  }
})

test('P20: so does everything else held to a side', () => {
  assert.match(source('components/SearchBar.tsx'), /left: 8 \+ insets\.left, right: 8 \+ insets\.right/)
  assert.match(source('components/SheetShell.tsx'), /paddingLeft: insets\.left, paddingRight: insets\.right/)
  assert.match(source('components/UndoToast.tsx'), /left: insets\.left, right: insets\.right/)
  assert.match(source('screens/AppearanceScreen.tsx'), /paddingLeft: insets\.left, paddingRight: insets\.right/)
  const reader = source('screens/ReaderScreen.tsx')
  assert.match(reader, /rightInset=\{immersive \? 0 : insets\.right\}/)
  assert.match(reader, /right=\{10 \+ insets\.right\}/)
})
