import { test } from 'node:test'
import assert from 'node:assert/strict'

import { heldBySearch, type SearchHold } from '../renderers/searchHold.ts'
import { searchLabel, useSearch } from '../store/search.ts'
import { LINE, open } from './support/viewerPage.ts'

/*
 * Find looks elsewhere without losing the reader's place (AUDIT7 R6, R7, R9).
 *
 * The whole viewer script, on the small page of support/viewerPage.ts, with the
 * host's saving rules on the other end.
 */

const page = (n: number) => `<p>Page ${n} of the book. ${n % 10 === 0 ? 'A whale.' : 'Water.'}</p>`
const BOOK = Array.from({ length: 100 }, (_, i) => page(i)).join('\n')
const find = (query: string) => ({ type: 'search', query })
const CLOSE = { type: 'search', query: '', closed: true }

/** Reading at page 45 of the hundred. */
function reading() {
  const v = open()
  v.render(BOOK, false)
  v.scrollTo(45 * LINE)
  assert.match(v.reading() ?? '', /^Page 45 /)
  return v
}

test('a search starts from where the reader is, not from page 1', () => {
  const v = reading()
  v.send(find('wh'))
  assert.match(v.found()?.query ?? '', /^wh$/)
  assert.equal(v.found()?.total, 10)
  assert.equal(v.found()?.current, 6, 'page 50, the first at or after page 45')
  // More letters: from where they were still, not from the match just shown.
  v.send(find('whale'))
  assert.equal(v.found()?.current, 6)

  // Nothing after them: the first there is.
  const late = open()
  late.render(BOOK, false)
  late.scrollTo(93 * LINE)
  late.send(find('whale'))
  assert.equal(late.found()?.current, 1)
})

test('nothing is saved while looking, nor after, until they read on from there', () => {
  const v = reading()
  const place = { ...v.store }
  v.send(find('whale'))
  v.send({ type: 'searchNext' })
  v.send({ type: 'searchNext' })
  assert.equal(v.found()?.current, 8)
  assert.notEqual(v.scrollY(), 45 * LINE)
  v.scrollTo(v.scrollY() + 50)
  v.send(CLOSE)
  assert.deepEqual(v.store, place, 'closing the book now reopens it at page 45')

  // A change of text size moves the page, not the reader.
  v.post({ type: 'settings', settings: { fontSize: 20 } })
  v.reflow(20)
  v.settle()
  assert.deepEqual(v.store, place)

  v.scrollTo(v.scrollY() + 3 * LINE)
  assert.ok(v.store.anchor > place.anchor, 'scrolling on is reading')
})

test('back to where you were', () => {
  const v = reading()
  const place = { ...v.store }
  const at = v.scrollY()
  assert.equal(v.found(), undefined)
  v.send(find('whale'))
  assert.equal(v.found()?.away, true)
  v.send(find(''))
  assert.equal(v.found()?.away, true, 'clearing the box does not take them back')
  v.send(find('page 9'))
  v.send({ type: 'searchBack' })
  assert.equal(v.scrollY(), at)
  assert.equal(v.found()?.away, false)
  v.send(CLOSE)
  assert.deepEqual(v.store, place)
  v.scrollTo(at + 200)
  assert.equal(v.store.scroll, at + 200, 'and it is an ordinary page again')
})

test('a search that finds nothing, or a chapter chosen after one, holds nothing', () => {
  const v = reading()
  v.send(find('octopus'))
  assert.equal(v.found()?.total, 0)
  v.scrollTo(60 * LINE)
  v.send(CLOSE)
  assert.equal(v.store.scroll, 60 * LINE, 'they scrolled there themselves')

  const chosen = reading()
  chosen.send(find('whale'))
  chosen.send(CLOSE)
  chosen.send({ type: 'seek', page: 1 })
  assert.equal(chosen.store.scroll, 0)
})

test('a book still arriving says so, and is counted in full once it is here', () => {
  const v = open()
  const third = (n: number) => Array.from({ length: 30 }, (_, i) => page(n * 30 + i)).join('')
  v.render(third(0), true)
  v.send(find('whale'))
  assert.deepEqual([v.found()?.total, v.found()?.current, v.found()?.pending], [3, 1, true])
  v.append(third(1), false)
  const at = v.scrollY()
  v.append(third(2), true)
  assert.deepEqual([v.found()?.total, v.found()?.current, v.found()?.pending], [9, 1, false])
  assert.equal(v.scrollY(), at, 'the count grows; the page stays')
  assert.equal(v.marks().length, 9)
})

test('with nothing found yet it waits, and goes to the match when it comes', () => {
  const v = open()
  v.render('<p>One.</p><p>Two.</p>', true)
  v.send(find('whale'))
  assert.deepEqual([v.found()?.total, v.found()?.current, v.found()?.pending], [0, 0, true])
  v.append(BOOK, true)
  assert.deepEqual([v.found()?.total, v.found()?.current], [10, 1])
})

test('searching a long book before it reaches the saved place keeps that place', () => {
  const place = { scroll: 45 * LINE, percent: 46, anchor: BOOK.replace(/<[^>]*>/g, '').indexOf('Page 45 ') }
  const v = open(place)
  v.render(BOOK.slice(0, BOOK.indexOf('<p>Page 20')), true)
  v.send(find('whale'))
  assert.equal(v.found()?.current, 0, 'the first from their place has not arrived')
  v.append(BOOK.slice(BOOK.indexOf('<p>Page 20')), true)
  assert.equal(v.found()?.current, 6)
  assert.deepEqual(v.store, place)
  v.send({ type: 'searchBack' })
  assert.match(v.reading() ?? '', /^Page 4[45] /)
})

test('every match is counted, and only those nearby are drawn', () => {
  const v = open()
  v.render(Array.from({ length: 1200 }, (_, i) => `<p>sea ${i} sea</p>`).join(''), false)
  v.send(find('sea'))
  assert.deepEqual([v.found()?.total, v.found()?.truncated], [2400, false])
  assert.equal(v.marks().length, 500)
  v.send({ type: 'searchPrev' })
  assert.equal(v.found()?.current, 2400, 'back from the first is the last')
  assert.equal(v.marks().length, 500)
  assert.ok(v.scrollY() > 1100 * LINE)
  assert.equal(v.marks().filter((m) => m.className.includes('current')).length, 1)
})

test('a match across a tag is found, drawn whole and put back', () => {
  const v = open()
  v.render('<p>Call me <b>Ish</b>mael. Some years ago</p>\n<p>me <b>Ishmael</b></p>', false)
  const pieces = v.pieces()
  v.send(find('me ishmael'))
  assert.equal(v.found()?.total, 2)
  assert.deepEqual(v.marks().map((m) => m.text), ['me ', 'Ish', 'mael', 'me ', 'Ishmael'])
  v.send(CLOSE)
  assert.equal(v.marks().length, 0)
  assert.deepEqual(v.paragraphs(), ['Call me Ishmael. Some years ago', 'me Ishmael'])
  assert.equal(v.pieces(), pieces)
})

test('a letter whose lower case is longer does not shift what follows', () => {
  const v = open()
  v.render('<p>\u0130\u0130\u0130stanbul then whale</p>', false)
  v.send(find('whale'))
  assert.deepEqual(v.marks().map((m) => m.text), ['whale'])
})

test('a search that fails says so, and the document stays', () => {
  const v = reading()
  v.breakPage()
  // Settings, a search and a jump, on a page that cannot be walked.
  v.append('<p>more</p>', false)
  v.send(find('whale'))
  assert.ok(!v.types.includes('error'), 'an error replaces the book with an error screen')
  assert.deepEqual([v.found()?.failed, v.found()?.total], [true, 0])
})

test('what the bar says', () => {
  const status = { query: 'x', total: 0, current: 0 }
  assert.equal(searchLabel(status), 'none')
  assert.equal(searchLabel({ ...status, pending: true }), 'Searching…')
  assert.equal(searchLabel({ ...status, failed: true }), 'failed')
  assert.equal(searchLabel({ query: 'x', total: 12, current: 3 }), '3/12')
  assert.equal(searchLabel({ query: 'x', total: 12, current: 3, pending: true }), '3/12+')
  assert.equal(searchLabel({ query: 'x', total: 500, current: 3, truncated: true }), '3/500+')
})

test('closing the bar tells every file searched, not only the one on screen', () => {
  // The bar stays open across a swipe. A file left thinking it is open would
  // never save its place again.
  const s = useSearch.getState()
  s.submit('a', 'whale')
  s.submit('b', 'whale')
  s.close('b')
  const { request } = useSearch.getState()
  assert.deepEqual([request.a.closed, request.a.query], [true, ''])
  assert.deepEqual([request.b.closed, request.b.query], [true, ''])
  useSearch.setState({ byFile: {}, request: {}, step: {} })
})

test('a PDF: Find moves the page without saving it', () => {
  const hold: SearchHold = { open: true, landed: null }
  // The jump: the page first, then exactly where on it.
  assert.equal(heldBySearch(hold, 80, null), true)
  assert.equal(heldBySearch(hold, 80, 0.25), true)
  hold.open = false
  assert.equal(heldBySearch(hold, 80, 0.2501), true, 'the same place, said again')
  assert.equal(heldBySearch(hold, 80, 0.4), false, 'they read on')

  // Closed before the jump had landed: its own events are still not the reader's.
  const quick: SearchHold = { open: false, landed: null }
  assert.equal(heldBySearch(quick, 80, null), true)
  assert.equal(heldBySearch(quick, 80, 0.25), true)
  assert.equal(heldBySearch(quick, 81, null), false)
})
