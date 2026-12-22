import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { VIEWER_SCRIPT } from '../renderers/webview/viewer/viewerScript.generated.ts'
import { parseViewerMessage } from '../renderers/webview/viewerMessage.ts'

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

const LINE = 100
const WINDOW = 400

const chapter = (n: number, paragraphs = 30) =>
  Array.from({ length: paragraphs }, (_, i) => `<p>Chapter ${n}, paragraph ${i}. ${'word '.repeat(30)}</p>`).join('')

interface Saved {
  scroll: number
  percent: number
  anchor: number
}

/** One mount of the page, with the host's saving rules on the other end. */
function open(saved: Saved) {
  const store: Saved = { ...saved }
  const types: string[] = []
  let texts: string[] = []
  let ids: (string | null)[] = []
  let scrollY = 0
  const listeners: Record<string, (() => void)[]> = {}
  let timers: (() => void)[] = []

  const height = () => Math.max(WINDOW, texts.length * LINE)
  const add = (html: string) => {
    for (const m of html.matchAll(/<p(?: id="(\w+)")?>([^<]*)<\/p>/g)) {
      ids.push(m[1] ?? null)
      texts.push(m[2])
    }
  }
  const scrollTo = (_x: number, y: number) => {
    const next = Math.min(Math.max(0, y), height() - WINDOW)
    if (next === scrollY) return
    scrollY = next
    for (const fn of listeners.scroll ?? []) timers.push(fn)
  }

  const classList = { add() {}, remove() {}, contains: () => false, toggle() {} }
  const paper = {
    style: {},
    classList,
    className: '',
    set innerHTML(html: string) {
      texts = []
      ids = []
      add(html)
    },
    insertAdjacentHTML: (_where: string, html: string) => add(html),
    querySelectorAll: () => [],
    querySelector(selector: string) {
      const id = /\[id="(\w+)"\]/.exec(selector)?.[1]
      const at = id ? ids.indexOf(id) : -1
      return at < 0 ? null : { getBoundingClientRect: () => ({ top: at * LINE - scrollY }) }
    },
  }

  const document = {
    getElementById: (id: string) => (id === 'paper' ? paper : null),
    querySelector: () => null,
    documentElement: { style: { setProperty() {} }, classList },
    body: { get scrollHeight() { return height() }, appendChild() {}, classList },
    addEventListener() {},
    createTreeWalker() {
      let i = -1
      return { nextNode: () => (++i < texts.length ? { nodeValue: texts[i], line: i } : null) }
    },
    createRange() {
      let line = 0
      return {
        selectNodeContents: (node: { line: number }) => void (line = node.line),
        getBoundingClientRect: () => ({ top: line * LINE - scrollY, bottom: (line + 1) * LINE - scrollY }),
      }
    },
  }

  const window: Record<string, unknown> = {
    innerWidth: 400,
    innerHeight: WINDOW,
    get scrollY() {
      return scrollY
    },
    scrollTo,
    addEventListener: (type: string, fn: () => void) => void (listeners[type] ??= []).push(fn),
    ReactNativeWebView: {
      // The host's half: WebViewRenderer's handleMessage, for an active file.
      postMessage(raw: string) {
        const msg = parseViewerMessage(raw)
        assert.ok(msg)
        types.push(msg.type)
        if (msg.type === 'pos' && !msg.held) {
          store.scroll = msg.scrollY ?? store.scroll
          store.percent = msg.percent ?? store.percent
        }
        if (msg.type === 'anchor') store.anchor = msg.offset ?? store.anchor
        assert.notEqual(msg.type, 'error', String(msg.message))
      },
    },
  }

  class DOMParser {
    parseFromString(html: string) {
      return { querySelectorAll: () => [], body: { innerHTML: html, querySelectorAll: () => [] } }
    }
  }
  const later = (fn: () => void) => timers.push(fn)
  new Function(
    'window', 'document', 'DOMParser', 'NodeFilter', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'SR_CONFIG',
    VIEWER_SCRIPT,
  )(
    window, document, DOMParser, { SHOW_TEXT: 4 }, later,
    (id: number) => void (timers[id - 1] = () => {}), later,
    { debug: false, initialScroll: 0, border: '#333' },
  )

  /** Lets every timer and frame run, including the ones those start. */
  const settle = () => {
    for (let round = 0; timers.length && round < 100; round++) {
      const due = timers
      timers = []
      for (const fn of due) fn()
    }
  }
  const send = (msg: unknown) => {
    for (const fn of listeners.message ?? []) (fn as (e: unknown) => void)({ data: JSON.stringify(msg) })
    settle()
  }

  return {
    store,
    types,
    settle,
    send,
    render: (content: string, streaming: boolean) =>
      send({ format: 'epub', content, totalPages: 100, scroll: saved.scroll, anchor: saved.anchor, streaming }),
    append: (html: string, last: boolean) => {
      ;(window.__srAppend as (b64: string, last: boolean) => void)(Buffer.from(html).toString('base64'), last)
      settle()
    },
    end: () => {
      ;(window.__srEnd as () => void)()
      settle()
    },
    /** The reader scrolls by hand. */
    scrollTo: (y: number) => {
      scrollTo(0, y)
      settle()
    },
    /** What is a little below the top of the window, where the eye is. */
    reading: () => texts[Math.floor((scrollY + WINDOW * 0.15) / LINE)]?.slice(0, 26),
  }
}

const NEW: Saved = { scroll: 0, percent: 0, anchor: 0 }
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
