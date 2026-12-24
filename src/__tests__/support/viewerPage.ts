import assert from 'node:assert/strict'

import { VIEWER_SCRIPT } from '../../renderers/webview/viewer/viewerScript.generated.ts'
import { parseViewerMessage, type ViewerMessage } from '../../renderers/webview/viewerMessage.ts'

/**
 * The whole viewer script on a page small enough to reason about, with the
 * host's saving rules on the other end.
 *
 * The page is a stack of paragraphs. Each is as many 100px lines as its text
 * needs at `charsPerLine`, which is one line until a test says otherwise, in a
 * 400px window. Paragraphs hold real text nodes that can be split, wrapped in
 * marks and joined again, because finding a word does all three.
 */

export const LINE = 100
export const WINDOW = 400

export interface Saved {
  scroll: number
  percent: number
  anchor: number
}

export const NEW: Saved = { scroll: 0, percent: 0, anchor: 0 }

class Text {
  readonly nodeType = 3
  parentNode!: Element
  nodeValue: string
  constructor(text: string) {
    this.nodeValue = text
  }
}

class Element {
  readonly nodeType = 1
  children: (Element | Text)[] = []
  parentNode: Element | null = null
  className = ''
  id: string | null = null
  /** The workbook sheet it is on, when the page has sheets. */
  sheet: string | null = null
  style: Record<string, unknown> = {}
  readonly tag: string
  constructor(tag: string) {
    this.tag = tag
  }
  get firstChild() {
    return this.children[0]
  }
  /** Only ever asked for the sheet something is on. */
  closest(): unknown {
    return this.sheet === null ? (this.parentNode?.closest() ?? null) : { classList: { contains: () => this.shown() } }
  }
  shown = () => true
  insertBefore(node: Element | Text, before: Element | Text | null) {
    node.parentNode?.remove(node)
    const at = before ? this.children.indexOf(before) : this.children.length
    this.children.splice(at, 0, node)
    node.parentNode = this
  }
  appendChild(node: Element | Text) {
    this.insertBefore(node, null)
  }
  remove(node: Element | Text) {
    this.children.splice(this.children.indexOf(node), 1)
  }
  removeChild(node: Element | Text) {
    this.remove(node)
  }
  normalize() {
    for (let i = this.children.length - 1; i > 0; i--) {
      const [a, b] = [this.children[i - 1], this.children[i]]
      if (!(a instanceof Text) || !(b instanceof Text)) continue
      a.nodeValue += b.nodeValue
      this.children.splice(i, 1)
    }
  }
  texts(): Text[] {
    return this.children.flatMap((c) => (c instanceof Text ? [c] : c.texts()))
  }
  all(): Element[] {
    return this.children.flatMap((c) => (c instanceof Text ? [] : [c, ...c.all()]))
  }
  get text(): string {
    return this.texts().map((t) => t.nodeValue).join('')
  }
  set textContent(text: string) {
    this.children = []
    if (text) this.appendChild(new Text(text))
  }
  /** Filled in by the page it is on, which knows the layout. */
  getBoundingClientRect = (): { top: number; bottom: number } => ({ top: 0, bottom: 0 })
}

/** One mount of the page. */
export function open(saved: Saved = NEW) {
  const store: Saved = { ...saved }
  const types: string[] = []
  const messages: ViewerMessage[] = []
  let scrollY = 0
  let charsPerLine = Infinity
  let width = WINDOW
  const listeners: Record<string, ((e?: unknown) => void)[]> = {}
  let timers: (() => void)[] = []
  let failing = false

  const paper = new Element('paper')
  let sheet: string | null = null
  const hidden = (p: Element) => p.sheet !== null && p.sheet !== sheet
  const lines = (p: Element | Text) =>
    p instanceof Text || hidden(p) ? 0 : Math.max(1, Math.ceil(p.text.length / charsPerLine))
  const height = () => Math.max(WINDOW, paper.children.reduce((h, p) => h + lines(p) * LINE, 0))

  /** Top of a character on the page, or null for the breaks between paragraphs. */
  const topOf = (node: Text, at: number): number | null => {
    let p: Element | Text = node
    while (p.parentNode !== paper) p = p.parentNode as Element
    if (p === node || hidden(p as Element)) return null
    let before = 0
    for (const t of (p as Element).texts()) {
      if (t === node) break
      before += t.nodeValue.length
    }
    let top = 0
    for (const q of paper.children) {
      if (q === p) break
      top += lines(q) * LINE
    }
    return top + Math.floor((before + at) / charsPerLine) * LINE - scrollY
  }
  const boxOf = (node: Text, from: number, to: number) => {
    const top = topOf(node, from)
    if (top === null) return { top: 0, bottom: 0 }
    return { top, bottom: (topOf(node, Math.max(from, to - 1)) as number) + LINE }
  }
  const element = (tag: string) => {
    const made = new Element(tag)
    made.getBoundingClientRect = () => {
      const first = made.texts()[0]
      return first ? boxOf(first, 0, first.nodeValue.length) : { top: 0, bottom: 0 }
    }
    return made
  }

  /** `<p>`, with an optional id or sheet and `<b>` inside; anything between is a text node. */
  const add = (html: string) => {
    for (const m of html.matchAll(/<p(?: id="(\w+)")?(?: data-sheet="(\w+)")?>([\s\S]*?)<\/p>|([^<]+)/g)) {
      if (m[4] !== undefined) {
        paper.appendChild(new Text(m[4]))
        continue
      }
      const p = element('p')
      p.id = m[1] ?? null
      p.sheet = m[2] ?? null
      p.shown = () => !hidden(p)
      sheet ??= p.sheet
      for (const piece of m[3].matchAll(/<b>([^<]*)<\/b>|([^<]+)/g)) {
        if (piece[2] !== undefined) p.appendChild(new Text(piece[2]))
        else {
          const b = element('b')
          b.appendChild(new Text(piece[1]))
          p.appendChild(b)
        }
      }
      paper.appendChild(p)
    }
  }
  const scrollTo = (_x: number, y: number) => {
    const next = Math.min(Math.max(0, y), height() - WINDOW)
    if (next === scrollY) return
    scrollY = next
    for (const fn of listeners.scroll ?? []) timers.push(fn)
  }

  const classList = { add() {}, remove() {}, contains: () => false, toggle() {} }
  const sheetNames = () => [...new Set(paper.children.flatMap((c) => (c instanceof Element && c.sheet !== null ? [c.sheet] : [])))]
  /** A sheet and its tab, which the script shows and asks in the same way. */
  const tabOf = (name: string) => ({
    getAttribute: () => name,
    classList: {
      contains: (c: string) => c === 'sr-tab' || (c === 'active' && sheet === name),
      add: () => void (sheet = name),
      remove() {},
    },
  })
  Object.defineProperty(paper, 'innerHTML', {
    set(html: string) {
      paper.children = []
      add(html)
    },
  })
  Object.assign(paper, {
    classList,
    insertAdjacentHTML: (_where: string, html: string) => add(html),
    querySelectorAll: (selector: string) =>
      selector === '.sr-tab, .sr-sheet' ? sheetNames().map(tabOf) : selector === 'mark.sr-hit' ? paper.all().filter((e) => e.className.startsWith('sr-hit')) : [],
    querySelector(selector: string) {
      if (selector === '.sr-sheet.active') return sheet === null ? null : tabOf(sheet)
      const id = /\[id="(\w+)"\]/.exec(selector)?.[1]
      return (id && paper.all().find((e) => e.id === id)) || null
    },
  })

  const document = {
    getElementById: (id: string) => (id === 'paper' ? paper : null),
    querySelector: () => null,
    documentElement: {
      style: { setProperty() {} },
      classList,
      get clientWidth() {
        return width
      },
    },
    body: {
      get scrollHeight() {
        return height()
      },
      appendChild() {},
      classList,
    },
    // The script listens for more than one kind of click; only the tabs' matters here.
    addEventListener: (type: string, fn: (e?: unknown) => void) => void (listeners[`page ${type}`] ??= []).push(fn),
    createElement: element,
    createTreeWalker() {
      if (failing) throw new Error('no walker')
      const nodes = paper.texts()
      let i = -1
      return { nextNode: () => nodes[++i] ?? null }
    },
    createRange() {
      let node: Text
      let from = 0
      let to = 0
      return {
        selectNodeContents: (n: Text) => void ([node, from, to] = [n, 0, n.nodeValue.length]),
        setStart: (n: Text, at: number) => void ([node, from] = [n, at]),
        setEnd(n: Text, at: number) {
          assert.equal(n, node, 'a range here stays inside one text node')
          assert.ok(at <= n.nodeValue.length, 'IndexSizeError')
          to = at
        },
        getBoundingClientRect: () => boxOf(node, from, to),
        surroundContents(mark: Element) {
          const parent = node.parentNode
          const rest = new Text(node.nodeValue.slice(to))
          const after = parent.children[parent.children.indexOf(node) + 1] ?? null
          mark.appendChild(new Text(node.nodeValue.slice(from, to)))
          node.nodeValue = node.nodeValue.slice(0, from)
          parent.insertBefore(mark, after)
          parent.insertBefore(rest, after)
        },
      }
    },
  }

  const window: Record<string, unknown> = {
    innerHeight: WINDOW,
    get innerWidth() {
      return width
    },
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
        messages.push(msg)
        if (msg.type === 'pos' && !msg.held) {
          store.scroll = msg.scrollY ?? store.scroll
          store.percent = msg.percent ?? store.percent
        }
        if (msg.type === 'anchor') store.anchor = msg.offset ?? store.anchor
        if (!failing) assert.ok(msg.type !== 'error' && msg.type !== 'warn', String(msg.message))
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
  const post = (msg: unknown) => {
    for (const fn of listeners.message ?? []) fn({ data: JSON.stringify(msg) })
  }
  const send = (msg: unknown) => {
    post(msg)
    settle()
  }

  return {
    store,
    types,
    messages,
    settle,
    /** Sends without letting anything run after it, as two messages in a row do. */
    post,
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
    /** Lays the text out again: a new text size, or with `turned` a new width. */
    reflow: (perLine: number, turned = false) => {
      charsPerLine = perLine
      if (!turned) return
      width = width === WINDOW ? 800 : WINDOW
      for (const fn of listeners.resize ?? []) fn()
      settle()
    },
    /** Taps the tab of a sheet. */
    tab: (name: string) => {
      const event = { target: tabOf(name), preventDefault() {} }
      for (const fn of listeners['page click'] ?? []) fn(event)
      settle()
    },
    /** Every document walk throws from now on. */
    breakPage: () => {
      failing = true
    },
    scrollY: () => scrollY,
    /** The text of the page, one string per paragraph. */
    paragraphs: () => paper.children.filter((c) => c instanceof Element).map((p) => (p as Element).text),
    pieces: () => paper.texts().length,
    marks: () => paper.all().filter((e) => e.className.startsWith('sr-hit')),
    /** What is a little below the top of the window, where the eye is. */
    reading: () => {
      const y = scrollY + WINDOW * 0.15
      let top = 0
      for (const p of paper.children) {
        const bottom = top + lines(p) * LINE
        if (y < bottom && p instanceof Element) {
          const line = Math.floor((y - top) / LINE)
          return p.text.slice(line === 0 ? 0 : line * charsPerLine, (line === 0 ? 0 : line * charsPerLine) + 26)
        }
        top = bottom
      }
      return undefined
    },
    /** The last thing the find bar was told. */
    found: () => messages.findLast((m) => m.type === 'search'),
  }
}
