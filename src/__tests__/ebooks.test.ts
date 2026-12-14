import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { isMobiOrPalmDoc, mobiCover, mobiToHtml, palmDocDecompress } from '../renderers/webview/mobi.ts'
import { formatOf, MAX_PREPARE_BYTES } from '../storage/formats.ts'

/*
 * Kindle and Palm e-books (MOBI, PRC, AZW, AZW3, PalmDOC .pdb), and the image
 * zoom fix that shipped with them.
 *
 * The fixtures are written by a script to the published record layouts
 * (PalmDOC header, MOBI header, EXTH, FDST, KF8 skeleton + fragments), with
 * real PalmDOC compression and trailing record entries. Amazon's own tools
 * were not available to make them, so a book from a real store is still worth
 * a check on a device.
 */

function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)))
}

function source(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
}

test('MOBI 6: text across compressed records, trailing entries stripped', () => {
  const book = mobiToHtml(fixture('sample.mobi'))
  assert.equal(book.kind, 'mobi')
  assert.equal(book.title, 'Mobi Book Ü', 'EXTH 503 wins over the header name')
  assert.match(book.html, /<p>A <a href="#filepos\d+">link<\/a> and café &amp; more\.<\/p>/)
  // The filler spans records; no trailing-entry bytes leak into the text.
  assert.ok(!/xy\u0083|\u0000/.test(book.html))
  assert.equal((book.html.match(/The quick brown fox/g) ?? []).length, 120)
  assert.match(book.html, /<p>The end\.<\/p>$/)
})

test('MOBI 6: filepos links land on an anchor; recindex images become tokens', () => {
  const book = mobiToHtml(fixture('sample.mobi'))
  const target = /href="#(filepos\d+)"/.exec(book.html)?.[1]
  assert.ok(target && book.html.includes(`<a id="${target}"></a><h2`), 'the link points at Chapter Two')
  assert.match(book.html, /<div class="sr-mobi-break"><\/div>/)
  assert.equal(book.images.length, 1)
  assert.equal(book.images[0].mime, 'image/png')
  assert.match(book.html, /<img data-sr-img="sr-img-0" alt="">/)
  assert.deepEqual((book.toc ?? []).map((t) => [t.title, t.depth]), [['Chapter One', 0], ['Chapter Two', 1]])
})

test('AZW3 (KF8): files reassembled in order, stylesheet and images resolved', () => {
  const book = mobiToHtml(fixture('sample.azw3'))
  assert.equal(book.kind, 'kf8')
  assert.equal((book.html.match(/class="sr-chapter"/g) ?? []).length, 2)
  // The fragment is placed inside the skeleton, before its closing tags.
  assert.match(book.html, /<div aid="1"><h1 id="mobi-h-1">KF8 Chapter<\/h1>/)
  assert.ok(book.html.indexOf('KF8 Chapter') < book.html.indexOf('Second file'))
  assert.match(book.css, /text-indent: 1em/)
  assert.match(book.html, /<img data-sr-img="sr-img-0"/)
  assert.ok(!book.html.includes('kindle:'), 'no kindle: URL survives')
})

test('PalmDOC .pdb: plain text in paragraphs', () => {
  const book = mobiToHtml(fixture('sample.pdb'))
  assert.equal(book.kind, 'palmdoc')
  assert.equal(book.html, '<p>Hello reader.</p>\n<p>Second paragraph, café.</p>')
})

test('PalmDOC decompression: literals, escapes, space pairs and back-references', () => {
  // "ab" + 3 literal escape bytes + " c" (0xE3 = space + 'c') + copy "ab" from 7 back.
  const out = palmDocDecompress(new Uint8Array([0x61, 0x62, 0x03, 0xe9, 0x80, 0x81, 0xe3, 0x80, 0x38]))
  assert.deepEqual([...out], [0x61, 0x62, 0xe9, 0x80, 0x81, 0x20, 0x63, 0x61, 0x62, 0xe9])
  // A reference before the start is skipped, never read out of range.
  assert.deepEqual([...palmDocDecompress(new Uint8Array([0x80, 0xff]))], [])
})

test('DRM and Amazon-only compression are refused with a reason', () => {
  const drm = fixture('sample.mobi').slice()
  const rec0 = (drm[78] << 24) | (drm[79] << 16) | (drm[80] << 8) | drm[81]
  drm[rec0 + 13] = 2 // encryption type
  assert.throws(() => mobiToHtml(drm), /DRM-protected/)

  const huff = fixture('sample.mobi').slice()
  huff[rec0] = 0x44
  huff[rec0 + 1] = 0x48 // 17480
  assert.throws(() => mobiToHtml(huff), /HUFF\/CDIC/)

  assert.equal(isMobiOrPalmDoc(new Uint8Array(100)), false)
  assert.throws(() => mobiToHtml(new Uint8Array(100)), /not a Kindle or Palm e-book/)
})

test('the declared cover is found for the board', () => {
  const cover = mobiCover(fixture('sample.mobi'))
  assert.ok(cover)
  assert.equal(cover.ext, 'png')
  assert.equal(mobiCover(fixture('sample.pdb')), null)
})

test('Kindle extensions route to the e-book reader, sanitised, CSS normalised', () => {
  for (const ext of ['mobi', 'prc', 'azw', 'azw3', 'pdb']) assert.equal(formatOf(`book.${ext}`), 'mobi', ext)
  assert.ok(MAX_PREPARE_BYTES.mobi)
  const prepare = source('renderers/webview/prepare.ts')
  const branch = prepare.slice(prepare.indexOf("case 'mobi': {"))
  assert.ok(branch.includes("await import('./mobi')"), 'loaded on demand')
  assert.ok(branch.includes('documentPrepared(book, CHARS_PER_PAGE)'), 'through sanitizeHtml')
  assert.ok(branch.includes('normalizeBookCss(book.css)'))
  assert.ok(source('renderers/FileRenderer.tsx').includes("case 'mobi':"))
  assert.ok(source('storage/validateLibrary.ts').includes("'mobi'"))
})

test('a zoomed image pans: a drag fails the double-tap instead of waiting it out', () => {
  const image = source('renderers/ImageRenderer.tsx')
  assert.match(image, /Gesture\.Tap\(\)\s*\.numberOfTaps\(2\)\s*\.maxDistance\(DOUBLE_TAP_SLOP\)/)
  assert.match(image, /Gesture\.Exclusive\(doubleTap, pan\)/)
})
