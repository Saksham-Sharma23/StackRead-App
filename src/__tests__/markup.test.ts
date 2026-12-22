import { test } from 'node:test'
import assert from 'node:assert/strict'

import { bodyOf, matchTag, removeComments, removeTags, replaceElements, startTags, stripTags } from '../renderers/webview/markup.ts'
import { sanitizeHtml } from '../renderers/webview/sanitize.ts'
import { parseNavPageList, parseNavToc, visibleTextLength } from '../renderers/webview/pagination.ts'
import { bodyClassOf, svgSizeOf, viewportOf } from '../renderers/webview/fixedLayout.ts'
import { mimeToHtml } from '../renderers/webview/mime.ts'

/*
 * A document cannot freeze the app by repeating an unclosed tag (AUDIT7 S1),
 * and the passes that replaced the regexes remove exactly what those removed.
 */

/* ==================== the same answer as before ==================== */

const NAMES = ['script', 'iframe', 'object', 'embed', 'applet', 'frame', 'frameset', 'noscript']
const old = {
  comments: (s: string) => s.replace(/<!--[\s\S]*?-->/g, ''),
  elements: (s: string) =>
    s.replace(/<(script|iframe|object|embed|applet|frame|frameset|noscript)\b[\s\S]*?<\/\1\s*>/gi, ''),
  tags: (s: string) => s.replace(/<\/?(script|iframe|object|embed|applet|frame|frameset|noscript|base|meta|link)\b[^>]*>/gi, ''),
  strip: (s: string) => s.replace(/<[^>]+>/g, ' '),
}

/** Pieces chosen to land on every edge: unclosed, nested, mis-cased, cut short. */
const PIECES = [
  '<script>', '</script>', '</SCRIPT >', '<Script src=x', '<iframe ', '</iframe\n>', '<frame>', '<frameset>', '</frame>', '</frameset>',
  '<scripty>', '<noscript>', '</noscript>', '<!--', '-->', '--', '<!-->', '<', '>', '<>', '</', '<meta x>', '<base', '<link/>', '<p>', '</p>',
  'text', ' ', '<object data="a>b">', '</object>',
]

test('random markup comes out exactly as the regexes left it', () => {
  let seed = 7
  const pick = () => PIECES[(seed = (seed * 48271) % 2147483647) % PIECES.length]
  for (let round = 0; round < 20_000; round++) {
    const html = Array.from({ length: 1 + (round % 14) }, pick).join('')
    assert.equal(removeComments(html), old.comments(html), html)
    assert.equal(replaceElements(html, NAMES, () => ''), old.elements(html), html)
    assert.equal(removeTags(html, [...NAMES, 'base', 'meta', 'link']), old.tags(html), html)
    assert.equal(stripTags(html, ' '), old.strip(html), html)
  }
})

/* ==================== in a time that grows with the length ==================== */

/** 6 MB is the limit for HTML; the finding took 23 s at a twentieth of that. */
const MB = 1_000_000
const LIMIT_MS = 2_000

const HOSTILE = [
  '<script>', '<script ', '<!--', '<iframe ', '<style>', '<style ', '<body>', '<body ', '<meta ', '<meta name="viewport" ', '<svg ',
  '<nav epub:type="toc">', '<nav epub:type="toc"><a href="x">', '<a href="x">', '<', '<a ', '</script', '<noscript><script>', '<p id="',
]

const PASSES: Record<string, (html: string) => unknown> = {
  sanitizeHtml,
  visibleTextLength,
  bodyOf,
  bodyOfLast: (html) => bodyOf(html, 'last'),
  viewportOf,
  svgSizeOf,
  bodyClassOf,
  parseNavToc,
  parseNavPageList,
  // The anchors and page list of a nav that *is* closed.
  closedNav: (html) => parseNavToc(`<nav epub:type="toc">${html}</nav>`),
}

for (const [name, pass] of Object.entries(PASSES)) {
  test(`${name} takes no longer than it should on repeated unclosed tags`, () => {
    for (const piece of HOSTILE) {
      const html = piece.repeat(Math.ceil((2 * MB) / piece.length))
      const started = performance.now()
      pass(html)
      const took = performance.now() - started
      assert.ok(took < LIMIT_MS, `${JSON.stringify(piece)} took ${Math.round(took)} ms`)
    }
  })
}

test('a hostile e-mail body does not freeze either', () => {
  const mail = `Subject: x\r\nContent-Type: text/html\r\n\r\n${'<body>'.repeat(300_000)}`
  const started = performance.now()
  mimeToHtml(new TextEncoder().encode(mail), { email: true, decode: (b: Uint8Array) => new TextDecoder().decode(b) } as never)
  assert.ok(performance.now() - started < LIMIT_MS)
})

/* ==================== the small helpers ==================== */

test('bodyOf reads the page, and says when there is none', () => {
  assert.equal(bodyOf('<html><BODY class="a">x</body></html>'), 'x')
  assert.equal(bodyOf('<p>no body</p>'), null)
  assert.equal(bodyOf('<body>never closed'), null)
  assert.equal(bodyOf('<body>a</body><body>b</body>'), 'a')
  assert.equal(bodyOf('<body>a</body><body>b</body>', 'last'), 'a</body><body>b')
})

test('a tag is found by its own attributes, not by a later one’s', () => {
  const html = '<meta charset="utf-8"><meta content="width=100, height=200" name="viewport">'
  assert.deepEqual(viewportOf(html), { w: 100, h: 200 })
  assert.equal(matchTag('<img alt="x"><img src="y">', 'img', /\bsrc="([^"]+)"/)?.[1], 'y')
  assert.deepEqual(startTags('a<p>b<p class="x">', 'p').map((t) => t.at), [1, 5])
})

test('the chapter list still nests, and skips an entry with no title', () => {
  const nav =
    '<nav epub:type="landmarks"><ol><li><a href="no.xhtml">No</a></li></ol></nav>' +
    '<nav id="t" epub:type="toc"><h1>Contents</h1><ol><li><a href="a.xhtml">One <i>&amp;</i> two</a>' +
    '<ol><li><a class="s" href="a.xhtml#s1">Part</a></li></ol></li><li><a href="b.xhtml"> </a></li><li><a href="c.xhtml">Three</a></li></ol></nav>'
  assert.deepEqual(parseNavToc(nav), [
    { title: 'One & two', href: 'a.xhtml', depth: 0 },
    { title: 'Part', href: 'a.xhtml#s1', depth: 1 },
    { title: 'Three', href: 'c.xhtml', depth: 0 },
  ])
})
