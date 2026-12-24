import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { VIEWER_SCRIPT } from '../renderers/webview/viewer/viewerScript.generated.ts'

/*
 * A spreadsheet on a phone (AUDIT7 P22 to P26): columns fitted to the page
 * without breaking words, a Fit columns button only where there is something to
 * fit, and column letters that stay in sight.
 *
 * The sizing runs here as shipped. What needs a real layout was checked in
 * desktop Chrome; the parts of it a small edit could undo are held as text.
 */

interface Column {
  word: number
  cell: number
}
interface Plan {
  size: number
  widths: number[]
  total: number
}

const cut = (from: string, to: string) => VIEWER_SCRIPT.slice(VIEWER_SCRIPT.indexOf(from), VIEWER_SCRIPT.indexOf(to, VIEWER_SCRIPT.indexOf(from)))
const columnWidths = new Function(`${cut('function columnWidths(', '/**')} return columnWidths`)() as (columns: Column[], page: number) => Plan

const PAGE = 383
/** What a column needs for `ems` of text: the cell's own space, and its line. */
const needs = (ems: number, size: number) => (ems + 1) * size + 1
const sum = (n: number[]) => n.reduce((a, b) => a + b, 0)

test('P22: no column is narrower than its longest word when they all fit', () => {
  // Row number, id, "Paper number 12", "Author 12", year, cited, "Journal 3", pages, "row 12 end".
  const columns = [1.8, 1.7, 3.8, 3.3, 2.2, 2.2, 3.5, 2.2, 1.8].map((word, i) => ({ word, cell: [1.8, 1.7, 8, 5, 2.2, 2.2, 4.5, 4, 5][i] }))
  const plan = columnWidths(columns, PAGE)
  assert.ok(plan.size >= 10 && plan.size <= 12, `${plan.size}`)
  columns.forEach((c, i) => assert.ok(plan.widths[i] >= needs(c.word, plan.size), `column ${i} breaks a word`))
  assert.ok(Math.abs(sum(plan.widths) - PAGE) < 1, 'and together they fill the page')
})

test('P22: room to spare goes to short cells first, so they stay on one line', () => {
  const plan = columnWidths([{ word: 2, cell: 2 }, { word: 3, cell: 6 }, { word: 5, cell: 90 }], PAGE)
  assert.equal(plan.size, 12)
  assert.ok(plan.widths[1] >= needs(6, 12), 'the short one is whole')
  assert.ok(Math.abs(sum(plan.widths) - PAGE) < 1)
})

test('P22: one word too long for the page breaks, and no other', () => {
  const columns = [{ word: 1.5, cell: 1.5 }, { word: 6, cell: 6 }, { word: 40, cell: 40 }, { word: 2.2, cell: 2.2 }]
  const plan = columnWidths(columns, PAGE)
  assert.equal(plan.size, 10, 'smaller type is tried first, and stops at 10')
  assert.ok(plan.widths[2] < needs(40, 10))
  for (const i of [0, 1, 3]) assert.ok(plan.widths[i] >= needs(columns[i].word, 10), `column ${i}`)
  assert.ok(Math.abs(sum(plan.widths) - PAGE) < 1)
})

test('P22: too many columns to fit keep whole words, and scroll', () => {
  const columns = Array.from({ length: 30 }, () => ({ word: 4, cell: 4 }))
  const plan = columnWidths(columns, PAGE)
  assert.ok(plan.total > PAGE)
  for (const w of plan.widths) assert.ok(w >= needs(4, plan.size))
})

test('P22: a merged cell is not taken for the column under it', () => {
  const cell = (text: string, colSpan = 1, rowSpan = 1) => ({ textContent: text, colSpan, rowSpan })
  const row = (...children: unknown[]) => ({ children })
  const rows = [
    row(cell('1'), cell('a title over both', 2), cell('c')),
    row(cell('2'), cell('tall', 1, 2), cell('bb'), cell('c')),
    row(cell('3'), cell('two-part words'), cell('c')),
  ]
  const box = { querySelectorAll: (s: string) => (s === 'tbody tr' ? rows : ['', 'A', 'B', 'C'].map((t) => cell(t))) }
  const columnText = new Function('window', 'document', `${cut('function columnText(', '/**')} return columnText`)(
    { getComputedStyle: () => ({ fontFamily: 'x' }) },
    // Every letter is 1 em wide.
    { createElement: () => ({ getContext: () => ({ measureText: () => ({ width: 100 }) }) }) },
  ) as (box: unknown) => Column[]
  const [, a, b, c] = columnText(box)
  assert.deepEqual([a.word, a.cell], [4, 4], 'the title spans two columns, and asks neither for its width')
  assert.deepEqual([b.word, b.cell], [5, 14], 'the row under a tall cell starts a column later; a line may turn at a hyphen')
  assert.ok(c.word < 2)
})

test('P23: the button shows only for a sheet too wide for the page', () => {
  assert.ok(VIEWER_SCRIPT.includes('if (fitButton) fitButton.hidden = !wideSheet;'))
  assert.ok(VIEWER_SCRIPT.includes('if (box.clientWidth && box.querySelector('), 'and a sheet behind another is not asked')
})

test('P24: the pinned letters are not text, so Find and saved places never count them', () => {
  const strip = cut('function placeLetters(', 'function markTableEnd(')
  assert.ok(strip.includes("cell.setAttribute('data-letter'"))
  assert.ok(!/cell\.(textContent|innerHTML|innerText)|createTextNode/.test(strip))
  const css = readFileSync(new URL('../renderers/webview/viewerHtml.ts', import.meta.url), 'utf8')
  assert.match(css, /\.sr-letters \{\s*position: sticky;[^}]*height: 0;/, 'and take no room')
  assert.match(css, /\.sr-letters span::before \{ content: attr\(data-letter\); \}/)
  assert.ok(cut('function markTableEnd(', 'function decodeText(').includes('letters.firstChild.scrollLeft = box.scrollLeft'), 'they follow the table sideways')
})

test('P25: the button keeps clear of the phone’s own buttons', () => {
  const css = readFileSync(new URL('../renderers/webview/viewerHtml.ts', import.meta.url), 'utf8')
  assert.ok(css.includes('right: calc(14px + var(--sr-side))'))
  assert.ok(VIEWER_SCRIPT.includes("root.setProperty('--sr-side', (b.side || 0) + 'px')"))
})

test('P26: Find brings the column of a match into sight', () => {
  assert.match(cut('var mark = marks[next - paintedFrom][0];', 'postSearch();'), /window\.scrollTo\([\s\S]*showColumn\(mark\);/)
})
