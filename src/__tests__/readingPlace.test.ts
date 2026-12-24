import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { LINE, NEW, open, type Saved } from './support/viewerPage.ts'

/*
 * Reopening a long book returns to where it was left (AUDIT7 R1).
 *
 * The whole viewer script runs here, not functions cut out of it, because the
 * fault was between the pieces: the restore, the arriving batches and the saving
 * each did what their own tests asked, and together they moved a reader from
 * character 140,200 to 5,800 and saved that. So these tests follow the journey
 * — read, close, reopen, wait — and check what the host would have saved.
 *
 * The page is a stack of 100px paragraphs in a 400px window.
 */

const chapter = (n: number, paragraphs = 30) =>
  Array.from({ length: paragraphs }, (_, i) => `<p>Chapter ${n}, paragraph ${i}. ${'word '.repeat(30)}</p>`).join('')

const BOOK = Array.from({ length: 12 }, (_, i) => chapter(i + 1))
const FIRST = BOOK.slice(0, 3).join('')
const REST = [BOOK.slice(3, 6).join(''), BOOK.slice(6, 9).join(''), BOOK.slice(9).join('')]

/** Opens the book for the first time and reads to chapter 9, about 70% in. */
function readDeep(): Saved {
  const v = open(NEW)
  v.render(FIRST, true)
  REST.forEach((batch, i) => v.append(batch, i === REST.length - 1))
  v.scrollTo(8 * 30 * LINE + 700)
  assert.match(v.reading() ?? '', /^Chapter 9, paragraph 7/)
  assert.ok(v.store.anchor > 0 && v.store.percent > 65)
  return v.store
}

test('a long book reopens where it was left', () => {
  const saved = readDeep()
  const v = open(saved)
  v.render(FIRST, true)
  assert.ok(v.types.includes('ready'), 'the host must hear ready, or the rest is never sent')
  REST.forEach((batch, i) => v.append(batch, i === REST.length - 1))

  assert.match(v.reading() ?? '', /^Chapter 9, paragraph 7/)
  assert.equal(v.store.anchor, saved.anchor)
  assert.ok(Math.abs(v.store.scroll - saved.scroll) < LINE)
})

test('closing it at any moment before it gets there keeps the saved place', () => {
  const saved = readDeep()
  const v = open(saved)
  v.render(FIRST, true)
  assert.deepEqual(v.store, saved, 'with only the first sections loaded')
  v.scrollTo(1200)
  assert.deepEqual(v.store, saved, 'after a drag through them')
  v.append(REST[0], false)
  assert.deepEqual(v.store, saved, 'one batch in')
  v.append(REST[1], false)
  assert.match(v.reading() ?? '', /^Chapter 9, paragraph 7/, 'reached as soon as its chapter is in')

  // And from there it is an ordinary book: reading on is saved.
  v.scrollTo(8 * 30 * LINE + 1500)
  assert.ok(v.store.anchor > saved.anchor)
  const further = { ...v.store }
  v.append(REST[2], true)
  assert.equal(v.store.anchor, further.anchor, 'the last batch does not pull the reader back')
})

test('reopening five times does not drift', () => {
  let saved = readDeep()
  const first = saved.anchor
  for (let i = 0; i < 5; i++) {
    const v = open(saved)
    v.render(FIRST, true)
    REST.forEach((batch, n) => v.append(batch, n === REST.length - 1))
    saved = v.store
  }
  assert.equal(saved.anchor, first)
})

test('choosing a page, a chapter or a match while it loads wins over the old place', () => {
  const saved = readDeep()

  const page = open(saved)
  page.render(FIRST, true)
  page.send({ type: 'seek', page: 1 })
  assert.equal(page.store.scroll, 0, 'where they asked to be is saved')
  REST.forEach((batch, i) => page.append(batch, i === REST.length - 1))
  assert.match(page.reading() ?? '', /^Chapter 1, paragraph 0/)

  // A chapter that has not arrived: still nothing to save until it does.
  const toc = open(saved)
  toc.render(FIRST, true)
  toc.send({ type: 'seekHref', href: 'c.xhtml#target' })
  assert.deepEqual(toc.store, saved)
  toc.append(REST[0], false)
  toc.append('<p id="target">The chapter they chose.</p>' + REST[1], false)
  toc.append(REST[2], true)
  assert.notEqual(toc.store.scroll, saved.scroll)
  toc.scrollTo(0)
  assert.equal(toc.store.scroll, 0)
})

test('the wait always ends: a missing chapter, a shorter book, an empty rest', () => {
  const saved = readDeep()

  const gone = open(saved)
  gone.render(FIRST, true)
  gone.send({ type: 'seekHref', href: 'nowhere.xhtml#none' })
  gone.append(REST[0], true)
  gone.scrollTo(500)
  assert.equal(gone.store.scroll, 500, 'a chapter that never came must not stop saving')
  gone.send({ type: 'seekHref', href: 'nowhere.xhtml#none' })
  gone.scrollTo(900)
  assert.equal(gone.store.scroll, 900)

  const shorter = open(saved)
  shorter.render(FIRST, true)
  shorter.append(REST[0], true)
  assert.match(shorter.reading() ?? '', /^Chapter 6/, 'the nearest there is')
  shorter.scrollTo(300)
  assert.equal(shorter.store.scroll, 300)

  const empty = open(saved)
  empty.render(FIRST, true)
  empty.end()
  empty.scrollTo(700)
  assert.equal(empty.store.scroll, 700)
})

test('a place kept only in pixels waits for its content too', () => {
  const saved: Saved = { scroll: 24_700, percent: 70, anchor: 0 }
  const v = open(saved)
  v.render(FIRST, true)
  assert.deepEqual(v.store, saved)
  REST.forEach((batch, i) => v.append(batch, i === REST.length - 1))
  assert.equal(v.store.scroll, 24_700)
})

test('a short document restores at once and saves from the start', () => {
  const v = open({ scroll: 900, percent: 30, anchor: 0 })
  v.render(FIRST, false)
  assert.equal(v.store.scroll, 900)
  v.scrollTo(1300)
  assert.equal(v.store.scroll, 1300)

  // Shorter than it was: still ends, still saves.
  const cut = open({ scroll: 90_000, percent: 99, anchor: 0 })
  cut.render(FIRST, false)
  cut.scrollTo(200)
  assert.equal(cut.store.scroll, 200)
})

test('the host saves no held position, and rebuilds a page at the place saved now', () => {
  const host = readFileSync(new URL('../renderers/WebViewRenderer.tsx', import.meta.url), 'utf8')
  assert.ok(host.includes('if (activeRef.current && !msg.held) {'))
  // Both ways a payload is built say whether more is coming; the cached one did not.
  assert.equal(host.match(/streaming: hasMoreText\(/g)?.length, 2)
  // Swiping away and back builds the page again. The place from when the book
  // was first opened, or the last jump, would undo everything read since.
  const apply = host.slice(host.indexOf('const apply = '), host.indexOf('setToc(file.id, prepared.toc ?? [])\n    }'))
  assert.ok(apply.includes('scroll: getScroll(file.id)') && apply.includes('anchor: getAnchor(file.id)'))
  assert.ok(host.includes('hrefJump === sentHrefJump.current') && host.includes('jump === sentJump.current'))
})

/*
 * The same sentence after a change of layout (AUDIT7 R8). Lines here hold 25
 * characters, then 40, so every line break moves.
 */
const LONG = Array.from({ length: 40 }, (_, p) =>
  `<p>${Array.from({ length: 60 }, (_, i) => `p${p}w${String(i).padStart(2, '0')}`).join(' ')}</p>`,
).join('\n')

function readingLong() {
  const v = open()
  v.reflow(25)
  v.render(LONG, false)
  v.scrollTo(16 * 1000 + 740)
  return v
}
/** Characters of the document before what is being read. */
const at = (v: ReturnType<typeof open>) => v.paragraphs().join('\n').indexOf(v.reading()!)

test('a new text size keeps the sentence, however many steps it takes', () => {
  const v = readingLong()
  const before = at(v)
  assert.ok(before > 0)
  for (let size = 1; size <= 10; size++) {
    v.post({ type: 'settings', settings: { fontSize: 14 + size } })
    v.reflow(25 + size * 2)
    v.settle()
  }
  assert.ok(Math.abs(at(v) - before) <= 45, `moved ${at(v) - before} characters`)
  // And back again, to the very line.
  v.post({ type: 'settings', settings: { fontSize: 14 } })
  v.reflow(25)
  v.settle()
  assert.equal(at(v), before)
})

test('two changes before the page is laid out again count as one', () => {
  const v = readingLong()
  const before = at(v)
  v.post({ type: 'settings', settings: { fontSize: 20 } })
  v.reflow(40)
  v.post({ type: 'settings', settings: { fontSize: 22 } })
  v.reflow(30)
  v.settle()
  assert.ok(Math.abs(at(v) - before) <= 30, `moved ${at(v) - before} characters`)
})

test('turning the phone keeps the sentence, and turning it back too', () => {
  const v = readingLong()
  const before = at(v)
  const saved = { ...v.store }
  v.reflow(60, true)
  assert.ok(Math.abs(at(v) - before) <= 60, `moved ${at(v) - before} characters`)
  v.reflow(25, true)
  assert.equal(at(v), before)
  assert.equal(v.store.anchor, saved.anchor)
})

test('the start of a document stays its start', () => {
  const v = open()
  v.reflow(25)
  v.render(LONG, false)
  v.post({ type: 'settings', settings: { fontSize: 24 } })
  v.reflow(10)
  v.settle()
  assert.equal(v.scrollY(), 0)
})

test('a plain text file has a place of its own', () => {
  const text = Array.from({ length: 900 }, (_, i) => `Line ${i} of a long file of plain text.`).join('\n') + '\n'
  const v = open()
  v.reflow(39)
  v.send({ format: 'text', content: text, scroll: 0, anchor: 0 })
  assert.ok(v.paragraphs().length > 5, 'in blocks')
  assert.equal(v.paragraphs().join(''), text, 'with not a character changed')
  assert.ok(v.paragraphs().every((block) => block.endsWith('\n')), 'each of whole lines')
  v.scrollTo(500 * LINE)
  assert.ok(v.store.anchor > 15_000, `it was always 0, got ${v.store.anchor}`)

  const again = open(v.store)
  again.reflow(39)
  again.send({ format: 'text', content: text, scroll: v.store.scroll, anchor: v.store.anchor })
  assert.equal(at(again), at(v))
})

/** A workbook of two sheets, each row a line of its own. */
const rows = (name: string, count: number) =>
  Array.from({ length: count }, (_, i) => `<p data-sheet="${name}">${name} row ${i + 1}</p>`).join('')

function workbook() {
  const v = open(NEW)
  v.send({ format: 'spreadsheet', mode: 'flow', content: rows('Long', 300) + rows('Second', 40), scroll: 0, anchor: 0 })
  assert.equal(v.reading(), 'Long row 1')
  return v
}

test('a sheet is where it was left when its tab is tapped again', () => {
  const v = workbook()
  v.scrollTo(149 * LINE)
  assert.equal(v.reading(), 'Long row 150')

  v.tab('Second')
  assert.equal(v.reading(), 'Second row 1', 'a sheet not opened before starts at its top')
  v.scrollTo(19 * LINE)
  v.tab('Long')
  assert.equal(v.reading(), 'Long row 150')
  v.tab('Second')
  assert.equal(v.reading(), 'Second row 20')
})

test('the tab of the sheet on show goes to its top', () => {
  const v = workbook()
  v.scrollTo(149 * LINE)
  v.tab('Long')
  assert.equal(v.reading(), 'Long row 1')
})

test('a sheet is where it was left even if the phone was turned in between', () => {
  const v = workbook()
  v.scrollTo(149 * LINE)
  v.tab('Second')
  v.reflow(5, true)
  v.tab('Long')
  assert.match(v.paragraphs()[149], /row 150/)
  const top = v.paragraphs().slice(0, 149).reduce((h, p) => h + Math.ceil(p.length / 5) * LINE, 0)
  assert.ok(Math.abs(v.scrollY() - top) <= LINE, `${v.scrollY()} is not near ${top}`)
})
