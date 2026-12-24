import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import vm from 'node:vm'

import { runOnFakeDevice } from './support/device.ts'

/*
 * What a real phone found on 2026-12-23 (v3.3.0, Android 16), pinned. Behaviour
 * where the code runs in Node, structure where it needs a device.
 */

const pdfText = { pages: [''] as string[], reads: 0 }
runOnFakeDevice({
  'react-native': {
    StyleSheet: { hairlineWidth: 0.5, create: (s: unknown) => s },
    useColorScheme: () => 'light',
    Platform: { OS: 'android' },
  },
  'store/appearance': { useResolvedAppearance: () => ({ look: 'classic', dark: false }) },
  'storage/paths': { fileUri: (name: string) => name },
  'store/pageNav': { usePageNav: {} },
  'store/pdfPasswords': { getPdfPassword: () => undefined },
  'ui/crashLog': { noteError: () => {} },
  '../../modules/pdf-text/src': {
    isAvailable: () => true,
    search: async () => ({ hits: [], truncated: false }),
    pageText: async (_uri: string, page: number) => pdfText.pages[page - 1] ?? '',
    extractText: async () => {
      pdfText.reads += 1
      return { text: pdfText.pages.join('\n'), pageCount: pdfText.pages.length, pageStarts: [] }
    },
  },
})

const { useReaderTap } = await import('../store/readerTap.ts')
const { pageParts } = await import('../looks/readingFonts.ts')
const { folioTheme, luminance, paletteTheme } = await import('../looks/appearance.ts')
const { THEME_NAMES } = await import('../looks/palettes.ts')
const { light, dark } = await import('../ui/theme.ts')
const { firstPageBand } = await import('../renderers/pdfPosition.ts')
const { coverTitleSize } = await import('../looks/text.ts')
const { searchLabel } = await import('../store/search.ts')

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/* ------------------------------------------------ the page's own colours */

test('every page can be read in every theme: words, tables, code, links and faint text', () => {
  // A Paper page in a dark app drew its table cells near-black, under near-black words.
  const apps = [
    { name: 'Classic light', classic: true, theme: light },
    { name: 'Classic dark', classic: true, theme: dark },
    { name: 'Folio light', classic: false, theme: folioTheme(false) },
    { name: 'Folio dark', classic: false, theme: folioTheme(true) },
    ...THEME_NAMES.map((name) => ({ name: name as string, classic: false, theme: paletteTheme(name) })),
  ]
  const pages = ['system', 'light', 'sepia', 'mist', 'dusk', 'dark', 'black'] as const
  for (const { name, classic, theme } of apps) {
    for (const page of pages) {
      const p = pageParts(page, classic, theme)
      const on = `${page} page in ${name}`
      assert.ok(contrast(p.fg, p.surface) >= 4.5, `${on}: words`)
      assert.ok(contrast(p.fg, p.surfaceAlt) >= 4.5, `${on}: words in a table header or code`)
      assert.ok(contrast(p.fgDim, p.surface) >= 4.5, `${on}: faint text ${contrast(p.fgDim, p.surface).toFixed(2)}`)
      assert.ok(contrast(p.accent, p.surface) >= 4.5, `${on}: links ${contrast(p.accent, p.surface).toFixed(2)}`)
    }
  }
})

test('nothing is painted across the words, and showing the bars moves none of them', () => {
  const viewer = source('renderers/webview/viewer/viewer.js')
  assert.ok(!viewer.includes('repeating-linear-gradient'), 'the page line ran through a line of text')
  const host = source('renderers/WebViewRenderer.tsx')
  // The page fills the window whatever the bars do; it is only told what they cover.
  assert.ok(!host.includes('marginTop') && !host.includes('useAnimatedStyle'))
  assert.ok(host.includes("JSON.stringify({ type: 'bars', top: barTop, bottom: barBottom, side: barSide })"))
  const cover = viewer.slice(viewer.indexOf('function applyBars('), viewer.indexOf('function applyTheme('))
  assert.ok(!cover.includes('scrollTo') && !cover.includes('--sr-top') && !cover.includes('--sr-bottom'))
})

/* ------------------------------------------------------------ PDF taps */

const tapState = () => useReaderTap.getState()
const freshTaps = () =>
  useReaderTap.setState({ n: 0, x: -1, y: -1, answerer: null, pending: null, last: null })

test('a double tap leaves the bars as they were, and two page turns are two', () => {
  freshTaps()
  let bars = false
  const toggle = () => {
    bars = !bars
  }
  // A picture: the first tap showed the bars, then it became a zoom.
  tapState().tap(10, 10, toggle)
  assert.equal(bars, true)
  tapState().doubled()
  assert.equal(bars, false)
  tapState().doubled()
  assert.equal(bars, false, 'once')

  let page = 1
  tapState().tap(10, 10, () => page++, true)
  tapState().doubled()
  assert.equal(page, 2, 'a page turn is never taken back, nor done twice')
})

test('a PDF is told where the tap was, and follows a link or zooms', () => {
  const pdf = source('renderers/PdfRenderer.tsx')
  // Only the page on screen, only once it is open, and never a tap from before.
  assert.match(pdf, /if \(!active \|\| !ready\) return\s*\n\s*useReaderTap\.getState\(\)\.setAnswerer\(file\.id\)/)
  assert.ok(pdf.includes('if (now.n !== before.n) setTap('))
  assert.ok(pdf.includes('tap={tap}') && pdf.includes('onTapped={handleTapped}'))

  const patch = source('../patches/react-native-pdf+7.0.5.patch')
  assert.ok(patch.includes('+    public void setTap(String tap) {'))
  assert.ok(patch.includes('+        pdfView.setTap(tap);'))
  assert.ok(patch.includes('+public final class PageTaps {'))
  assert.ok(patch.includes('+   tap: ?string,'))
  assert.ok(patch.includes("+            } else if (message[0] === 'tapped') {"))
  // The same four parts, in the same order, on both sides.
  assert.ok(pdf.includes('`${now.n}|${now.x}|${now.y}|${now.last?.turns ? 0 : 1}`'))
  assert.ok(patch.includes('parts.length != 4') && patch.includes('parts[3].equals("1")'))
})

/* --------------------------------------------------------- PDF covers */

test('a cover is cut from where the page is, not from the top of the screen', () => {
  const frame = { width: 400, height: 900 }
  // One short page: centred by the view, gutter above and below.
  const bill = firstPageBand(frame, { width: 100, height: 141 }, 1)
  assert.ok(Math.abs(bill.height - 564 / 900) < 1e-9)
  assert.ok(Math.abs(bill.top - (900 - 564) / 2 / 900) < 1e-9)
  assert.ok(Math.abs(bill.top * 2 + bill.height - 1) < 1e-9, 'as much gutter above as below')
  // Two of them are taller than the screen, so page 1 is at the top.
  assert.equal(firstPageBand(frame, { width: 100, height: 141 }, 2).top, 0)
  // A page taller than the screen is all of it.
  assert.deepEqual(firstPageBand(frame, { width: 100, height: 400 }, 1), { top: 0, height: 1 })
  // Nothing measured yet: the whole frame.
  assert.deepEqual(firstPageBand({ width: 0, height: 0 }, { width: 100, height: 141 }, 1), { top: 0, height: 1 })
})

test('a title on a cover is set small enough for its longest word', () => {
  const width = 108
  assert.equal(coverTitleSize('Notes on heat', width).fontSize, 17)
  const long = coverTitleSize('Thermodynamics', width)
  assert.ok(long.fontSize < 17 && long.fontSize >= 12)
  assert.ok('Thermodynamics'.length * long.fontSize * 0.61 <= width, 'on one line')
  assert.ok(coverTitleSize('A'.repeat(80), width).fontSize >= 12, 'never too small to read')
  assert.ok(coverTitleSize('', width).lineHeight > 0)
})

/* ------------------------------------------------ searching a scan */

test('a search of a scanned PDF says there is no text, not that the word is missing', async () => {
  const { pdfHasText } = await import('../renderers/usePdfSearch.ts')
  pdfText.pages = ['Hello', '']
  assert.equal(await pdfHasText('a.pdf'), true)
  assert.equal(pdfText.reads, 0, 'page 1 is enough')
  pdfText.pages = ['', '  ', 'An index at the back']
  assert.equal(await pdfHasText('a.pdf'), true, 'pictures first, words later')
  pdfText.pages = ['', ' \n', '']
  assert.equal(await pdfHasText('a.pdf'), false)

  const none = { query: 'cat', total: 0, current: 0 }
  assert.equal(searchLabel({ ...none, textless: true }), 'no text')
  assert.equal(searchLabel(none), 'none')
})

/* ------------------------------------------ the clock and the battery */

test('whatever covers the top of the screen gives the clock its colour back', () => {
  // A phone that recolours the icons looks again only when asked for a change.
  for (const path of ['App.tsx', 'src/looks/folio.tsx', 'src/looks/layout.tsx', 'src/looks/classicReader.tsx']) {
    const text = source(`../${path}`)
    assert.ok(text.includes('<StatusIcons '), path)
    assert.ok(!text.includes('<StatusBar '), `${path}: a bare StatusBar asks only once`)
  }
  assert.ok(source('ui/StatusIcons.tsx').includes("light !== turned ? 'light' : 'dark'"))
})

/* ------------------------------------------- the reader that vanished */

/*
 * The worst one: opening the ⋯ menu could leave an empty screen. Reanimated
 * 4.5.1 hands settled values back to React on a timer that runs while it has
 * animated views. It counted a view inside a GestureDetector once when it came
 * and twice when it went, so leaving the board stopped the timer with the
 * reader still up; the next view to arrive started it again, and the native side
 * dropped the reader's opacity before React had been given it.
 *
 * This runs the installed collector itself through that journey.
 */
test('the installed Reanimated still hands values back after a board of cards goes', () => {
  const dir = new URL('../../node_modules/react-native-reanimated/lib/module/', import.meta.url)
  const code = readFileSync(new URL('PropsRegistryGarbageCollector.js', dir), 'utf8')
    .replace(/^import .*$/gm, '')
    .replace('export const', 'const')
    .replace(/^\/\/# sourceMappingURL.*$/gm, '')
  let running = false
  const collector = vm.runInNewContext(`${code}\n;PropsRegistryGarbageCollector`, {
    ReanimatedModule: { getSettledUpdates: () => [], collectSettledUpdates: () => [] },
    unprocessColor: (x: unknown) => x,
    unprocessColorsInProps: () => {},
    setInterval: () => {
      running = true
      return 1
    },
    clearInterval: () => {
      running = false
    },
  }) as { registerView(tag: number, view: object): void; unregisterView(tag: number): void }

  for (const cards of [5, 11, 13, 15, 40]) {
    const board = Array.from({ length: cards }, (_, i) => 1000 * cards + i)
    // A card is two nested animated views with one tag: the card, and its gesture.
    for (const tag of board) {
      collector.registerView(tag, {})
      collector.registerView(tag, {})
    }
    const reader = Array.from({ length: 12 }, (_, i) => 1000 * cards + 500 + i)
    for (const tag of reader) collector.registerView(tag, {})
    for (const tag of board) {
      collector.unregisterView(tag)
      collector.unregisterView(tag)
    }
    assert.equal(running, true, `${cards} cards left, the reader is still up`)
    for (const tag of reader) collector.unregisterView(tag)
    assert.equal(running, false, 'and it stops when nothing is left')
  }
})

test('the version with that fix is the one a build gets', () => {
  const pkg = JSON.parse(source('../package.json')) as { dependencies: Record<string, string>; expo: Record<string, unknown> }
  const [major, minor, patch] = pkg.dependencies['react-native-reanimated'].split('.').map(Number)
  assert.ok(major > 4 || minor > 5 || patch >= 5, 'exact, and 4.5.5 or later')
  // `expo install --fix` would put back the version Expo SDK 57 names, which is 4.5.1.
  const install = pkg.expo.install as { exclude?: string[] } | undefined
  assert.ok(install?.exclude?.includes('react-native-reanimated'))
  assert.ok(readdirSync(new URL('../../patches/', import.meta.url)).every((name) => !name.includes('reanimated')))
})
