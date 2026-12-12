import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { strToU8, unzipSync, unzlibSync, zipSync } from 'fflate'

import { fb2ToHtml } from '../renderers/webview/fb2.ts'
import { isTar, listTar, readTarEntry } from '../renderers/webview/tar.ts'
import { rtfCodePages, rtfToHtml } from '../renderers/webview/rtf.ts'
import { notebookToHtml } from '../renderers/webview/notebook.ts'
import { odpToHtml, odtToHtml } from '../renderers/webview/odf.ts'
import { pptxToHtml } from '../renderers/webview/pptx.ts'
import { charsetsIn, mimeToHtml } from '../renderers/webview/mime.ts'
import { openTiff } from '../renderers/webview/tiff.ts'
import { encodePng } from '../renderers/webview/png.ts'
import { bodyClassOf, parseViewport, svgSizeOf, viewportOf } from '../renderers/webview/fixedLayout.ts'
import { normalizeBookCss } from '../renderers/webview/bookCss.ts'
import { sanitizeHtml } from '../renderers/webview/sanitize.ts'
import { findFb2Cover } from '../storage/coverSelect.ts'
import { formatOf, extensionForMime, MAX_PREPARE_BYTES } from '../storage/formats.ts'
import type { ZipSource } from '../renderers/webview/docZip.ts'
import type { FileFormat } from '../types.ts'

/*
 * AUDIT5 X3: FB2, CBT, ODT, PPTX/ODP, RTF, SVG, Jupyter notebooks,
 * MHTML/EML, multi-page TIFF and fixed-layout EPUB.
 *
 * The fixtures are real files made by the tools that write them in the wild:
 * python-pptx, odfpy, Python's email and tarfile packages, and Pillow (an LZW
 * colour page and a CCITT G4 fax page). The FB2 and RTF are Windows-1251, as
 * Russian-language books and documents very often are.
 */

function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)))
}

function source(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
}

/** A zip fixture as the converters see it; prepare.ts backs this with the worker archive. */
function zipSource(name: string): ZipSource {
  const all = unzipSync(fixture(name))
  return {
    names: Object.keys(all),
    sizeOf: (n) => all[n]?.length,
    read: async (names) => Object.fromEntries(names.filter((n) => all[n]).map((n) => [n, all[n]])),
  }
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47]
const isPng = (b: Uint8Array) => PNG_MAGIC.every((v, i) => b[i] === v)

/* ---------------------------------------------------------------- FB2 */

test('FB2: a Windows-1251 book becomes chapters, notes and pictures', () => {
  const text = new TextDecoder('windows-1251').decode(fixture('sample.fb2'))
  const doc = fb2ToHtml(text)
  assert.equal(doc.title, 'Пробная книга')
  assert.match(doc.html, /<h2>Глава первая<\/h2>/)
  assert.match(doc.html, /<em>курсивом<\/em>/)
  // The footnote links to the notes body, under an id no viewer id can share.
  assert.match(doc.html, /<a href="#fb2-n1"><sup>\[1\]<\/sup><\/a>/)
  assert.match(doc.html, /<section id="fb2-n1">/)
  // The <binary> picture is delivered as bytes, referenced by token.
  assert.equal(doc.images.length, 1)
  assert.ok(isPng(doc.images[0].bytes))
  assert.match(doc.html, new RegExp(`data-sr-img="${doc.images[0].token}"`))
})

test('FB2: titled sections of the main body form the chapter list, notes do not', () => {
  const doc = fb2ToHtml(
    '<FictionBook><body><section><title><p>One</p></title><section><title><p>One &amp; a half</p></title></section></section>' +
      '<section id="b"><title><p>Two</p></title></section></body><body name="notes"><section id="n1"><title><p>1</p></title></section></body></FictionBook>',
  )
  assert.deepEqual(doc.toc, [
    { title: 'One', href: '#fb2-sec-1', depth: 0 },
    { title: 'One & a half', href: '#fb2-sec-2', depth: 1 },
    { title: 'Two', href: '#fb2-b', depth: 0 },
  ])
})

test('FB2: text is escaped and survives the sanitiser with its ids and tokens', () => {
  const doc = fb2ToHtml('<FictionBook><body><section><p>&lt;script&gt;alert(1)&lt;/script&gt; a</p></section></body></FictionBook>')
  assert.ok(!doc.html.includes('<script'), 'markup in the text stays text')
  const kept = sanitizeHtml('<section id="fb2-x"><img data-sr-img="sr-img-0" alt=""></section>')
  assert.match(kept, /id="fb2-x"/)
  assert.match(kept, /data-sr-img="sr-img-0"/)
})

test('FB2: the declared cover is found for the board', () => {
  const cover = findFb2Cover(
    '<FictionBook><description><title-info><coverpage><image l:href="#c.png"/></coverpage></title-info></description>' +
      '<binary id="c.png" content-type="image/png">iVBORw0KGgo=</binary></FictionBook>',
  )
  assert.ok(cover)
  assert.equal(cover.ext, 'png')
  assert.ok(isPng(cover.bytes))
  assert.equal(findFb2Cover('<FictionBook><body/></FictionBook>'), null)
})

/* ---------------------------------------------------------------- CBT */

test('CBT: a tar of pages lists in natural order, long names included', () => {
  const bytes = fixture('sample.cbt')
  assert.ok(isTar(bytes))
  const names = listTar(bytes).map((e) => e.name)
  assert.ok(names.includes('page1.png') && names.includes('page10.png') && names.includes('ComicInfo.xml'))
  assert.ok(names.includes(`${'x'.repeat(120)}/page3.png`), 'GNU long names are read')
  const page = listTar(bytes).find((e) => e.name === 'page2.png')
  assert.ok(page && isPng(readTarEntry(bytes, page)))
})

test('CBT: a zip is not mistaken for a tar, and a tar runs through the comic path', () => {
  assert.equal(isTar(zipSync({ 'a.png': strToU8('x') })), false)
  assert.equal(isTar(new Uint8Array(100)), false)
  const prepare = source('renderers/webview/prepare.ts')
  assert.match(prepare, /if \(isTar\(held\)\) return comicFromArchive\(tarArchive\(held\)\)/)
  // Copied out: a view would carry the whole tar across each worklet crossing.
  assert.match(prepare, /readTarEntry\(bytes, entry\)\.slice\(\)/)
})

test('CBT: a header whose size runs past the end ends the listing', () => {
  const bytes = fixture('sample.cbt').slice(0, 1024)
  // The first entry's data is cut short: listed entries must fit in the data.
  for (const e of listTar(bytes)) assert.ok(e.offset + e.size <= bytes.length)
})

/* ---------------------------------------------------------------- RTF */

test('RTF: code pages, Unicode escapes, formatting and alignment', () => {
  const src = new TextDecoder('latin1').decode(fixture('sample.rtf'))
  assert.deepEqual(rtfCodePages(src), [1251])
  const html = rtfToHtml(src, { decodeBytes: (b, cp) => new TextDecoder(`windows-${cp}`).decode(Uint8Array.from(b)) })
  assert.match(html, /<p style="text-align:center"><strong>Заголовок<\/strong><\/p>/)
  assert.match(html, /Привет, <em>мир<\/em>/)
  assert.ok(html.includes('€'), '\\u8364 is the euro sign')
  assert.ok(!html.includes('Times'), 'the font table is not text')
  assert.ok(!html.includes('Test'), 'nor is a \\* destination')
})

test('RTF: a font can switch the code page mid-document', () => {
  const src = String.raw`{\rtf1\ansi\ansicpg1252{\fonttbl{\f0\fcharset0 Arial;}{\f1\fcharset204 Arial CYR;}}\f0 caf\'e9 \f1 \'cf\'f0\par}`
  assert.deepEqual(rtfCodePages(src), [1252, 1251])
  const html = rtfToHtml(src, { decodeBytes: (b, cp) => new TextDecoder(`windows-${cp}`).decode(Uint8Array.from(b)) })
  assert.match(html, /café Пр/)
})

test('RTF: pictures, fields’ instructions and markup in text never reach the page', () => {
  const html = rtfToHtml(String.raw`{\rtf1 {\pict\pngblip 89504e47}{\field{\*\fldinst HYPERLINK "x"}{\fldrslt shown}} <b>\par}`)
  assert.ok(!html.includes('89504e47'))
  assert.ok(!html.includes('HYPERLINK'))
  assert.match(html, /shown &lt;b&gt;/)
  assert.throws(() => rtfToHtml('not rtf'), /not an RTF/)
})

/* ----------------------------------------------------------- notebooks */

test('notebook: Markdown, code with its prompt, results and figures', () => {
  const doc = notebookToHtml(new TextDecoder().decode(fixture('sample.ipynb')))
  assert.equal(doc.title, 'Notebook title')
  assert.match(doc.html, /<strong>bold<\/strong>/)
  assert.match(doc.html, /In \[1\]/)
  assert.match(doc.html, /x = 1 &lt; 2/)
  assert.match(doc.html, /<pre class="sr-nb-result">True<\/pre>/)
  assert.equal(doc.images.length, 1)
  assert.ok(isPng(doc.images[0].bytes))
})

test('notebook: HTML and script outputs are never rendered as markup', () => {
  const nb = {
    cells: [
      { cell_type: 'code', source: '', outputs: [{ output_type: 'display_data', data: { 'text/html': '<img src=x onerror=alert(1)>' } }] },
      { cell_type: 'code', source: '', outputs: [{ output_type: 'display_data', data: { 'application/javascript': 'alert(1)' } }] },
      { cell_type: 'code', source: '', outputs: [{ output_type: 'error', traceback: ['\u001b[31mBoom\u001b[0m'] }] },
    ],
  }
  const doc = notebookToHtml(JSON.stringify(nb))
  assert.ok(!doc.html.includes('onerror'))
  assert.ok(!doc.html.includes('alert'))
  assert.match(doc.html, /<pre class="sr-nb-error">Boom<\/pre>/, 'ANSI colour codes are stripped')
  assert.throws(() => notebookToHtml('{'), /not valid JSON/)
})

/* ------------------------------------------------------------ ODT, ODP */

test('ODT: headings, styled spans, lists, tables, images, links and footnotes', async () => {
  const doc = await odtToHtml(zipSource('sample.odt'))
  assert.match(doc.html, /<h1 id="odf-h-1">Chapter One<\/h1>/)
  assert.match(doc.html, /<strong>bold<\/strong>/)
  assert.match(doc.html, /<em>italic &lt;tag&gt;<\/em>/)
  assert.match(doc.html, /<p style="text-align:center">Centred line<\/p>/)
  assert.match(doc.html, /<ol><li>First<\/li><li>Second<\/li><\/ol>/, 'a numbered list style is an ordered list')
  assert.match(doc.html, /<table><tr><td><p>A<\/p><\/td>/)
  assert.match(doc.html, /<a href="https:\/\/example.com">a link<\/a>/)
  assert.match(doc.html, /<a href="#odf-note-1" id="odf-ref-1"><sup>1<\/sup><\/a>/)
  assert.match(doc.html, /<li id="odf-note-1"><p>A footnote.<\/p>/)
  assert.equal(doc.images.length, 1)
  assert.ok(isPng(doc.images[0].bytes))
  assert.deepEqual(doc.toc, [{ title: 'Chapter One', href: '#odf-h-1', depth: 0 }])
})

test('ODP: one reading page per slide, title first, notes after', async () => {
  const deck = await odpToHtml(zipSource('sample.odp'))
  assert.equal(deck.slides, 2)
  assert.equal((deck.html.match(/class="sr-page sr-slide"/g) ?? []).length, 2)
  assert.match(deck.html, /Slide 1<\/div><h2>Opening<\/h2><p>Welcome everyone<\/p>/)
  assert.match(deck.html, /<div class="sr-slide-notes-label">Notes<\/div><p>Smile.<\/p>/)
})

/* ---------------------------------------------------------------- PPTX */

test('PPTX: slides in order, bullets by level, pictures, tables and notes', async () => {
  const deck = await pptxToHtml(zipSource('sample.pptx'))
  assert.equal(deck.slides, 3)
  assert.equal(deck.title, 'Deck title')
  assert.match(deck.html, /<h2>Quarterly review<\/h2><p>Prepared for the board<\/p>/)
  assert.match(deck.html, /<h2>Results &amp; &lt;next&gt; steps<\/h2>/, 'slide text is escaped')
  assert.match(deck.html, /<ul><li>Revenue up<ul><li>Mostly in Europe<\/li><\/ul><\/li><li><strong>Bold point<\/strong><\/li><\/ul>/)
  assert.match(deck.html, /Mention the hiring plan\./)
  assert.match(deck.html, /<img data-sr-img="sr-img-0" alt=""><div class="sr-scroll-x"><table>/, 'picture above table, by position')
  assert.equal(deck.images.length, 1)
  assert.ok(isPng(deck.images[0].bytes))
})

test('slides are counted as pages by the viewer, and a protected deck unlocks like Word', () => {
  const viewer = source('renderers/webview/viewer/viewer.js')
  assert.ok(viewer.includes(".sr-comic > img, .sr-comic > .sr-missing, .sr-page"))
  const prepare = source('renderers/webview/prepare.ts')
  const zipDoc = prepare.slice(prepare.indexOf('async function prepareZipDocument'), prepare.indexOf('async function prepareRtf'))
  assert.ok(zipDoc.includes('await unlockIfProtected(raw, entry)'))
  assert.ok(zipDoc.includes("mode: 'items'") && zipDoc.includes('totalPages: deck.slides'))
  assert.ok(zipDoc.includes('content: sanitizeHtml(deck.html)'))
  assert.ok(zipDoc.includes('encryption-data'), 'protected OpenDocument says so')
})

/* ------------------------------------------------------------ MIME */

test('EML: headers decoded, HTML body with its inline image, attachments listed', () => {
  const bytes = fixture('sample.eml')
  const doc = mimeToHtml(bytes, { email: true })
  assert.equal(doc.title, 'Résumé attached ✓')
  assert.match(doc.html, /<span class="sr-mail-key">From<\/span> Zoë Example &lt;zoe@example.com&gt;/)
  assert.match(doc.html, /Hello <b>there<\/b> <img data-sr-img="sr-img-0">/, 'cid: image resolved to a token')
  assert.match(doc.html, /<li>résumé.pdf <span class="sr-mail-size">13 B<\/span><\/li>/, 'RFC 2231 filename')
  assert.equal(doc.images.length, 1)
  // The body is the e-mail's own HTML: the sanitiser is what removes its script.
  assert.ok(!sanitizeHtml(doc.html).includes('<script'))
})

test('MHTML: the saved page with images from the archive, nothing pointing outside', () => {
  const doc = mimeToHtml(fixture('sample.mhtml'), { email: false })
  assert.equal(doc.title, 'Saved page')
  assert.match(doc.html, /<p>Café text<\/p>/, 'quoted-printable UTF-8 decoded')
  assert.match(doc.html, /<img data-sr-img="sr-img-0">/)
  assert.ok(!doc.html.includes('https://example.com'), 'the resolved src is removed')

  const page =
    'MIME-Version: 1.0\r\nContent-Type: multipart/related; boundary="b"\r\n\r\n--b\r\nContent-Type: text/html\r\n\r\n' +
    '<p><img src="https://tracker.example/p.gif" srcset="https://x/1.png 2x">hi</p>\r\n--b--\r\n'
  const remote = mimeToHtml(strToU8(page), { email: false })
  assert.ok(!/src|srcset/.test(remote.html), 'an image not in the archive keeps no URL')
})

test('MIME: charsets beyond the built-in ones are reported, for the decoder', () => {
  const msg = strToU8('Subject: =?koi8-r?B?8NLJ18XU?=\r\nContent-Type: text/plain; charset="windows-1251"\r\n\r\n\xcf')
  assert.deepEqual(charsetsIn(msg).sort(), ['koi8-r', 'windows-1251'])
  const doc = mimeToHtml(msg, {
    email: true,
    decode: (b, cs) => new TextDecoder(cs).decode(b),
  })
  assert.equal(doc.title, 'Привет')
})

/* ---------------------------------------------------------------- TIFF */

/** Decodes the first row of a PNG this encoder wrote: [colour type, row bytes]. */
function pngRow(png: Uint8Array, row: number): { type: number; width: number; pixels: Uint8Array } {
  const view = new DataView(png.buffer, png.byteOffset)
  const width = view.getUint32(16)
  const type = png[25]
  let at = 8
  const idat: Uint8Array[] = []
  while (at < png.length) {
    const len = view.getUint32(at)
    const kind = String.fromCharCode(...png.subarray(at + 4, at + 8))
    if (kind === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + len))
    at += 12 + len
  }
  const raw = unzlibSync(idat[0])
  const channels = type === 0 ? 1 : type === 2 ? 3 : 4
  const stride = width * channels + 1
  return { type, width, pixels: raw.subarray(row * stride, (row + 1) * stride) }
}

test('TIFF: every page is listed, and each decodes to a PNG of the right pixels', () => {
  const doc = openTiff(fixture('sample.tiff'))
  assert.deepEqual(
    doc.pages.map((p) => [p.width, p.height]),
    [[30, 20], [64, 32]],
  )
  const colour = doc.render(doc.pages[0])
  assert.ok(colour && isPng(colour))
  const first = pngRow(colour, 0)
  assert.equal(first.type, 2, 'an opaque colour page is RGB')
  assert.deepEqual([...first.pixels.subarray(1, 4)], [255, 0, 0])

  const fax = openTiff(fixture('fax.tiff'))
  const g4 = fax.render(fax.pages[0])
  assert.ok(g4)
  const row = pngRow(g4, 10)
  assert.equal(row.type, 0, 'a fax page is greyscale')
  assert.equal(row.pixels[1 + 15], 0, 'the black square, decoded from CCITT G4')
  assert.equal(row.pixels[1 + 40], 255)
})

test('TIFF: pages are decoded one at a time as they are delivered', () => {
  const prepare = source('renderers/webview/prepare.ts')
  const tiff = prepare.slice(prepare.indexOf('async function prepareTiff'), prepare.indexOf('export async function prepareFile'))
  assert.ok(tiff.includes('streamImages'))
  assert.ok(!/images:/.test(tiff), 'no eager page list')
  assert.ok(tiff.includes('doc.render(page)'))
  assert.throws(() => openTiff(new Uint8Array(16)), /could not be read|no pages/)
})

test('PNG encoder: RGBA when there is transparency, valid zlib either way', () => {
  const rgba = new Uint8Array([10, 20, 30, 128, 40, 50, 60, 255])
  const png = encodePng(2, 1, rgba)
  const row = pngRow(png, 0)
  assert.equal(row.type, 6)
  // Sub filter: the second pixel is stored as its difference from the first.
  assert.deepEqual([...row.pixels], [1, 10, 20, 30, 128, 30, 30, 30, 127])
})

/* -------------------------------------------------- fixed-layout EPUB */

test('fixed layout: page sizes from the viewport, the book, or the SVG', () => {
  assert.deepEqual(viewportOf('<head><meta name="viewport" content="width=1200, height=1600"/></head>'), { w: 1200, h: 1600 })
  assert.deepEqual(parseViewport('width=768,height=1024'), { w: 768, h: 1024 })
  assert.equal(parseViewport('width=device-width'), null)
  assert.equal(parseViewport('width=1, height=99999'), null, 'absurd sizes are refused')
  assert.deepEqual(svgSizeOf('<svg viewBox="0 0 600 800"><image/></svg>'), { w: 600, h: 800 })
  assert.equal(bodyClassOf('<body class="page left x&quot;y" id="b">'), 'page left')
})

test('fixed layout: the book’s CSS keeps its design, scoped, never fixed', () => {
  const css = '.box{position:fixed;top:120px;left:40px;width:300px;font-size:24px;color:#c00;line-height:1}body.page{background:#fff}'
  const fxl = normalizeBookCss(css, { fixedLayout: true, overrideColours: false, scope: '#paper .sr-fxl-inner' })
  assert.match(fxl, /#paper \.sr-fxl-inner \.box\{position:absolute;top:120px;left:40px;width:300px;font-size:24px;color:#c00;line-height:1\}/)
  assert.match(fxl, /#paper \.sr-fxl-inner\.page\{background:#fff\}/, 'body.class rides on the page box')

  // A reflowable book is unchanged: positions and sizes still go.
  const flow = normalizeBookCss(css)
  assert.doesNotMatch(flow, /position|top:|width:/)
  assert.match(flow, /font-size:1\.500em/)
})

test('fixed layout: pages are wrapped at their size, counted exactly, scaled by the viewer', () => {
  const epub = source('renderers/webview/epub.ts')
  assert.ok(epub.includes("metaText('rendition:layout') === 'pre-paginated'"))
  assert.ok(epub.includes('rendition:layout-pre-paginated'), 'per-page overrides')
  assert.match(epub, /class="sr-chapter sr-page sr-fxl" data-src=/)
  assert.ok(epub.includes('totalPages: fixedLayout ? spine.length'))
  assert.match(source('renderers/webview/prepare.ts'), /mode: book\.fixedLayout \? 'items' : 'paper'/)
  const viewer = source('renderers/webview/viewer/viewer.js')
  assert.ok(viewer.includes('inner.style.zoom = String(width / w)'))
  assert.ok(viewer.indexOf('sizeFixedPages(incremental);') > viewer.indexOf('function measureImpl'))
})

/* ---------------------------------------------------------------- wiring */

test('every new extension maps to its format, with a ceiling and a renderer', () => {
  const expected: Record<string, FileFormat> = {
    fb2: 'fb2', fbz: 'fb2', cbt: 'comic', odt: 'odt', pptx: 'slides', odp: 'slides', rtf: 'rtf',
    svg: 'image', ipynb: 'notebook', mhtml: 'mime', mht: 'mime', eml: 'mime', tif: 'tiff', tiff: 'tiff',
  }
  for (const [ext, format] of Object.entries(expected)) assert.equal(formatOf(`x.${ext}`), format, ext)
  for (const format of ['fb2', 'odt', 'slides', 'rtf', 'notebook', 'mime', 'tiff'] as FileFormat[]) {
    assert.ok(MAX_PREPARE_BYTES[format], `${format} has a ceiling`)
  }
  assert.equal(extensionForMime('text/rtf'), 'rtf')
  assert.equal(extensionForMime('image/tiff'), 'tiff', 'TIFF is renderable now')

  const renderer = source('renderers/FileRenderer.tsx')
  const webview = source('renderers/types.ts')
  const validate = source('storage/validateLibrary.ts')
  for (const format of ['fb2', 'odt', 'slides', 'rtf', 'notebook', 'mime', 'tiff']) {
    assert.ok(renderer.includes(`case '${format}':`), `${format} is routed`)
    assert.ok(webview.includes(`'${format}',`), `${format} is a WebView format`)
    assert.ok(validate.includes(`'${format}'`), `a backup may hold ${format}`)
  }
})

test('every converted document is sanitised, and its converter loaded lazily', () => {
  const prepare = source('renderers/webview/prepare.ts')
  const helper = prepare.slice(prepare.indexOf('function documentPrepared'), prepare.indexOf('/** Bytes as Latin-1 text'))
  assert.ok(helper.includes('const content = sanitizeHtml(doc.html)'))
  for (const mod of ['fb2', 'odf', 'pptx', 'rtf', 'notebook', 'mime', 'tiff']) {
    assert.match(prepare, new RegExp(`import\\('\\./${mod}'\\)`), `${mod} is imported on demand`)
    assert.doesNotMatch(prepare, new RegExp(`^import [^\\n]* from '\\./${mod}'`, 'm'), `${mod} is not a static import`)
  }
})

test('a TIFF imported before it had a reader opens as one now', () => {
  const db = source('storage/db.ts')
  assert.match(db, /if \(row\.format === 'image' && \/\\\.tiff\?\$\/i\.test\(row\.storedName\)\) return 'tiff'/)
  assert.ok(db.includes('format: currentFormat(row),'))
})

test('e-mail is never in the share sheet, where apps use it to pick a mail app', () => {
  const config = source('../app.config.js')
  assert.ok(config.includes("type !== 'message/rfc822'"))
})
