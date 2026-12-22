import { test } from 'node:test'
import assert from 'node:assert/strict'

import { VIEWER_SCRIPT } from '../renderers/webview/viewer/viewerScript.generated.ts'
import { parseViewerMessage } from '../renderers/webview/viewerMessage.ts'
import { createPictureFetcher, type PictureMessage } from '../renderers/webview/pictureFetcher.ts'

/*
 * The page's half of loading pictures around the reader (AUDIT7 R2, R5), and
 * where its links land (R3). The functions that ship run here, cut out of the
 * script together, over a page of boxes with known positions.
 */

const between = (from: string, to: string) => {
  const a = VIEWER_SCRIPT.indexOf(from)
  const b = VIEWER_SCRIPT.indexOf(to, a)
  assert.ok(a >= 0 && b > a, `not in the viewer: ${from}`)
  return VIEWER_SCRIPT.slice(a, b)
}

const PICTURES =
  between('  function isSvgImage', '  function attachImage') +
  between('  var HOLD_BYTES', '  var settleTimer') +
  '; return { resetPictures, collectPictures, planPictures, attachPicture, pictures: () => pictures, again: window.__srPictures, HOLD_BYTES }'

const PAGE = 1000

class Node {
  attrs: Record<string, string>
  style: Record<string, string> = {}
  tagName = 'IMG'
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  className = ''
  textContent = ''
  parentNode: { replaceChild(next: Node, old: Node): void } | null = null
  top = 0
  view: { y: number }
  constructor(view: { y: number }, attrs: Record<string, string>) {
    this.view = view
    this.attrs = attrs
  }
  getAttribute(k: string) {
    return this.attrs[k] ?? null
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = v
  }
  removeAttribute(k: string) {
    delete this.attrs[k]
  }
  hasAttribute(k: string) {
    return k in this.attrs
  }
  set src(v: string) {
    this.attrs.src = v
  }
  get src() {
    return this.attrs.src ?? ''
  }
  getBoundingClientRect() {
    return { top: this.top - this.view.y, bottom: this.top + PAGE - this.view.y }
  }
}

/** A comic of `count` pages of `bytes` each, one screen a page. */
function comic(count: number, bytes: number, token = (i: number) => `sr-img-${i}`) {
  const view = { y: 0 }
  const nodes: Node[] = []
  const live = new Set<string>()
  const asks: string[][] = []
  let urls = 0
  const add = (n: number) => {
    for (let i = 0; i < n; i++) {
      const node = new Node(view, {
        'data-sr-img': token(nodes.length),
        'data-sr-len': String(bytes),
        'data-sr-size': '800x1200',
      })
      node.top = nodes.length * PAGE
      node.parentNode = { replaceChild: (next, old) => void (nodes[nodes.indexOf(old)] = Object.assign(next, { top: old.top, view })) }
      nodes.push(node)
    }
  }
  add(count)
  const window: Record<string, unknown> = {}
  const page = new Function('el', 'window', 'document', 'URL', 'post', 'blobUrl', 'onImageSettled', 'setTimeout', PICTURES)(
    { querySelectorAll: () => nodes.filter((n) => 'data-sr-img' in n.attrs) },
    window,
    { createElement: () => new Node(view, {}) },
    { revokeObjectURL: (u: string) => assert.ok(live.delete(u), 'released once') },
    (msg: unknown) => {
      // Through the host's own check of what a page may say.
      const parsed = parseViewerMessage(JSON.stringify(msg))
      assert.equal(parsed?.type, 'wantImages')
      asks.push(parsed.tokens!)
    },
    () => {
      const url = `blob:${++urls}`
      live.add(url)
      return url
    },
    () => {},
    () => 1,
  ) as {
    resetPictures(lazy: boolean): void
    collectPictures(): void
    planPictures(): void
    attachPicture(p: unknown, mime: string, data: string | undefined): void
    pictures(): Record<string, { url: string | null }>
    again(): void
    HOLD_BYTES: number
  }
  page.resetPictures(true)
  page.collectPictures()

  return {
    page,
    nodes,
    asks,
    live,
    add,
    answer: (t: string, data: string | undefined = 'x') => page.attachPicture(page.pictures()[t], 'image/png', data),
    /** Answers until nothing more is asked for. Returns the order they came in. */
    drain() {
      const order: string[] = []
      for (let last = -1; last !== asks.length; ) {
        last = asks.length
        const next = asks.at(-1)?.find((t) => !page.pictures()[t].url)
        if (next) {
          order.push(next)
          this.answer(next)
        }
      }
      return order
    },
    at: (n: number) => {
      view.y = n * PAGE
      page.planPictures()
    },
    loaded: () => nodes.flatMap((n, i) => (n.src.startsWith('blob:') ? [i] : [])),
  }
}

test('pictures come nearest first, and all of them when they fit', () => {
  const c = comic(12, 1_000_000)
  c.at(5)
  assert.deepEqual(c.asks[0], ['sr-img-5', 'sr-img-6', 'sr-img-4', 'sr-img-7'], 'two ahead for one behind')
  assert.equal(c.drain().length, 12, 'each one once')
  assert.equal(c.loaded().length, 12)
})

test('a long comic holds what fits, and moves with the reader', () => {
  const c = comic(200, 4_000_000)
  c.at(0)
  c.drain()
  const fits = Math.floor(c.page.HOLD_BYTES / 4_000_000)
  assert.equal(c.loaded().length, fits)
  assert.equal(c.loaded()[0], 0)

  c.at(100)
  c.drain()
  const held = c.loaded()
  assert.ok(held.includes(100) && held.length <= fits)
  assert.ok(held[0] > 90 && held.at(-1)! < 112, 'the old ones went')
  assert.equal(c.live.size, held.length, 'and their memory with them')

  // What went still takes its space.
  assert.match(c.nodes[0].src, /^data:image\/svg\+xml,.*800.*1200/)
  assert.equal(c.nodes[0].style.aspectRatio, 'auto 800 / 1200')

  c.at(0)
  c.drain()
  assert.equal(c.loaded()[0], 0, 'and comes back')
})

test('the same request is not repeated, until the host says it is ready again', () => {
  const c = comic(12, 1_000_000)
  c.at(0)
  c.at(0)
  assert.equal(c.asks.length, 1)
  c.page.again()
  assert.equal(c.asks.length, 2, 'the first may have been made to a host that was not listening')
})

test('an answer that comes twice, or for nothing, changes nothing', () => {
  const c = comic(3, 1000)
  c.at(0)
  c.answer('sr-img-0')
  c.answer('sr-img-0')
  assert.equal(c.live.size, 1)
})

test('a picture that cannot be read says so and is not asked for again', () => {
  const c = comic(3, 1000)
  c.at(0)
  c.page.attachPicture(c.page.pictures()['sr-img-0'], 'image/png', undefined)
  assert.equal(c.nodes[0].className, 'sr-missing')
  assert.equal(c.nodes[0].textContent, 'This picture could not be shown')
  assert.deepEqual(c.asks.at(-1), ['sr-img-1', 'sr-img-2'])

  // Bytes that arrive but are no picture end the same way.
  c.answer('sr-img-1')
  c.nodes[1].onerror!()
  assert.equal(c.nodes[1].className, 'sr-missing')
  c.drain()
  assert.deepEqual(c.loaded(), [2])
  const asked = c.asks.length
  c.page.again()
  assert.equal(c.asks.length, asked)
})

test('a picture used in many places is fetched once and shown in each', () => {
  const c = comic(6, 1000, (i) => (i % 2 ? 'sr-img-9' : `sr-img-${i}`))
  c.at(0)
  assert.equal(c.drain().filter((t) => t === 'sr-img-9').length, 1)
  assert.equal(c.loaded().length, 6)
  // One in a chapter that arrives after it was loaded.
  c.add(2)
  c.page.collectPictures()
  assert.ok(c.nodes[7].src.startsWith('blob:'))
})

test('the width lent to a blank is taken back', () => {
  const c = comic(2, 1000)
  assert.equal(c.nodes[0].attrs.width, '800')
  c.nodes[0].onload!()
  assert.equal(c.nodes[0].attrs.width, undefined)
  c.at(0)
  c.answer('sr-img-1')
  assert.equal(c.nodes[1].attrs.width, undefined, 'a stylesheet’s height alone must not stretch it')
})

test('the host accepts only tokens it could have written', () => {
  const ask = (tokens: unknown) => parseViewerMessage(JSON.stringify({ type: 'wantImages', tokens }))?.tokens
  assert.deepEqual(ask(['sr-img-0', '../../etc', 5, 'sr-img-12']), ['sr-img-0', 'sr-img-12'])
  assert.ok((ask(Array.from({ length: 50 }, (_, i) => `sr-img-${i}`)) ?? []).length <= 8)
  assert.equal(ask('sr-img-0'), undefined)
})

/* ---------------------------------------------------------- the host's half */

const breath = () => new Promise((r) => setTimeout(r, 0))

/** A host whose reads finish when told to. */
function host() {
  const reading: { token: string; done: (ok?: boolean) => void }[] = []
  const sent: PictureMessage[] = []
  const fetchImages = ([token]: string[]) =>
    new Promise<{ token: string; mime: string; bytes: Uint8Array }[]>((ok, fail) =>
      reading.push({
        token,
        done: (good = true) => (good ? ok([{ token, mime: 'image/png', bytes: new Uint8Array([1]) }]) : fail(new Error('no'))),
      }),
    )
  const doc = { now: fetchImages as typeof fetchImages | undefined }
  const fetcher = createPictureFetcher(() => doc.now, async () => 'AQ==', (m) => void sent.push(m))
  return { reading, sent, doc, fetcher, fetchImages }
}

test('the host reads one at a time, and a newer list replaces the older', async () => {
  const h = host()
  h.fetcher.want(['a'])
  assert.equal(h.reading.length, 0, 'not while its page is off screen')
  h.fetcher.resume()
  h.fetcher.want(['a', 'b', 'c'])
  assert.deepEqual(h.reading.map((r) => r.token), ['a'])
  // The reader jumped. `a` is on its way, so listing it again must not read it twice.
  h.fetcher.want(['a', 'x', 'y'])
  h.reading[0].done()
  await breath()
  assert.deepEqual(h.reading.map((r) => r.token), ['a', 'x'])
  assert.deepEqual(h.sent, [{ type: 'image', token: 'a', mime: 'image/png', data: 'AQ==' }])
})

test('a picture that cannot be read is answered without its bytes, and the next follows', async () => {
  const h = host()
  h.fetcher.resume()
  h.fetcher.want(['a', 'b'])
  h.reading[0].done(false)
  await breath()
  assert.deepEqual(h.sent, [{ type: 'image', token: 'a' }])
  assert.equal(h.reading[1].token, 'b')
})

test('swiping away stops the reading; coming back starts it again', async () => {
  const h = host()
  h.fetcher.resume()
  h.fetcher.want(['a', 'b'])
  h.fetcher.pause()
  h.reading[0].done()
  await breath()
  assert.equal(h.sent.length, 0)
  assert.equal(h.reading.length, 1)
  h.fetcher.resume()
  h.fetcher.want(['a'])
  h.reading[1].done()
  await breath()
  assert.equal(h.sent.length, 1)
})

test('an answer for a document that was replaced is dropped', async () => {
  const h = host()
  h.fetcher.resume()
  h.fetcher.want(['a'])
  h.doc.now = undefined
  h.reading[0].done()
  await breath()
  assert.equal(h.sent.length, 0)
})

/* ------------------------------------------------------------- R3: links */

const LINKS = between('  function samePath', '  function seekToHref') + '; return findHrefTarget'

/** Chapters by path, with the ids in each. */
function book(chapters: Record<string, string[]>): (href: string) => string | null {
  const find = (ids: [string, string][]) => (selector: string) => {
    const id = /\[id="(.*)"\]/.exec(selector)?.[1]
    const hit = ids.find(([, own]) => own === id)
    return hit ? { name: `${hit[0]}#${hit[1]}` } : null
  }
  const all = Object.entries(chapters)
  const el = {
    querySelector: find(all.flatMap(([path, ids]) => ids.map((id): [string, string] => [path, id]))),
    querySelectorAll: () =>
      all.map(([path, ids]) => ({
        name: path,
        getAttribute: () => path,
        querySelector: find(ids.map((id) => [path, id])),
      })),
  }
  const target = new Function('el', 'cssEscape', LINKS)(el, (s: string) => s) as (href: string) => { name: string } | null
  return (href) => target(href)?.name ?? null
}

test('a link opens the file it names, and the id inside that file', () => {
  const go = book({
    'OEBPS/endnotes.xhtml': ['fn1'],
    'OEBPS/ch1.xhtml': ['fn1', 'fn2'],
    'OEBPS/notes.xhtml': ['fn1'],
    'OEBPS/Part 1.xhtml': ['a b'],
  })
  assert.equal(go('OEBPS/notes.xhtml#fn1'), 'OEBPS/notes.xhtml#fn1', 'not the first fn1 in the book')
  assert.equal(go('OEBPS/notes.xhtml'), 'OEBPS/notes.xhtml', 'not endnotes.xhtml')
  assert.equal(go('OEBPS/notes.xhtml#gone'), 'OEBPS/notes.xhtml', 'the named chapter, not a guess')
  assert.equal(go('OEBPS/Part%201.xhtml#a%20b'), 'OEBPS/Part 1.xhtml#a b')
  assert.equal(go('OEBPS/later.xhtml#fn1'), null, 'a chapter still on its way is waited for')
  assert.equal(go('#fn2'), 'OEBPS/ch1.xhtml#fn2')
  assert.equal(go('100%.xhtml'), null, 'a bad escape is not an error')
})
