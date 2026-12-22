import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { strToU8, zipSync, type Zippable } from 'fflate'

import { runOnFakeDevice } from './support/device.ts'
import { libraryStubs, reads, resetReads, store } from './support/libraryOnDisk.ts'
import type { FileEntry, FileFormat } from '../types.ts'

/*
 * Books, comics and CSVs opened by the code that ships, from real files
 * (AUDIT7 R2–R5). The parts were each tested alone before, and the faults were
 * in how much was read, what was left out without a word, and how a link in one
 * file named a chapter in another.
 */

runOnFakeDevice(libraryStubs)
const { prepareFile } = await import('../renderers/webview/prepare.ts')
const { extractCover } = await import('../storage/covers.ts')

type Prepared = Awaited<ReturnType<typeof prepareFile>>

beforeEach(resetReads)
afterEach(() => assert.equal(reads.open, 0, 'no file is left open'))

const open = (storedName: string, format: FileFormat): Promise<Prepared> =>
  prepareFile({ id: storedName, name: storedName, storedName, format } as FileEntry)

const MB = 1_000_000

/** A picture by its header, padded to a size. `seed` tells one from another. */
function png(width: number, height: number, bytes: number, seed = 0): Uint8Array {
  const out = new Uint8Array(bytes)
  // Not compressible, like a real picture; the same every run.
  for (let i = 0, x = seed + 1; i < out.length; i++) out[i] = x = (x * 1103515245 + 12345) & 0x7fffffff
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  new DataView(out.buffer).setUint32(16, width)
  new DataView(out.buffer).setUint32(20, height)
  return out
}

/** Every picture place in some markup, by its attributes. */
const places = (html: string) =>
  [...html.matchAll(/data-sr-img="(sr-img-\d+)" data-sr-len="(\d+)"(?: data-sr-size="(\d+x\d+)")?/g)].map((m) => ({
    token: m[1],
    bytes: Number(m[2]),
    size: m[3],
  }))

/* ------------------------------------------------------------ R5: comics */

test('a comic far over the old 40 MB limit opens from its index', async () => {
  const pages: Zippable = {}
  for (let i = 1; i <= 30; i++) pages[`page${i}.png`] = [png(1000 + i, 1500, 2 * MB, i), { level: 0 }]
  store('big.cbz', zipSync(pages))

  const doc = await open('big.cbz', 'comic')
  assert.equal(reads.whole, 0, 'never read whole')
  assert.ok(reads.ranged < MB, `opening read ${reads.ranged} bytes`)
  assert.equal(doc.totalPages, 30)

  const shown = places(doc.content)
  assert.equal(shown.length, 30)
  // page2 before page10, each with its own shape.
  assert.deepEqual(shown.map((p) => p.size), Array.from({ length: 30 }, (_, i) => `${1001 + i}x1500`))

  resetReads()
  const [last] = await doc.fetchImages!([shown[29].token])
  assert.deepEqual(last.bytes, png(1030, 1500, 2 * MB, 30))
  assert.equal(last.mime, 'image/png')
  assert.ok(reads.ranged < 2.1 * MB, 'one page costs one page')

  // Any order, any number of times, and a token that is not one is left out.
  const again = await doc.fetchImages!(['sr-img-0', 'nonsense', 'sr-img-0'])
  assert.deepEqual(again.map((i) => i.token), ['sr-img-0', 'sr-img-0'])
})

test('compressed pages come out the same', async () => {
  const page = png(800, 1200, 300_000)
  page.fill(7, 1000)
  store('packed.cbz', zipSync({ '1.png': [page, { level: 9 }], '2.png': [png(5, 6, 9000), { level: 9 }] }))
  const doc = await open('packed.cbz', 'comic')
  assert.deepEqual(places(doc.content).map((p) => p.size), ['800x1200', '5x6'])
  assert.deepEqual((await doc.fetchImages!(['sr-img-0']))[0].bytes, page)
  assert.equal(reads.whole, 0)
})

test('a CBT is stepped through, not read', async () => {
  const bytes = readFileSync(new URL('./fixtures/sample.cbt', import.meta.url))
  store('sample.cbt', bytes)
  const doc = await open('sample.cbt', 'comic')
  const shown = places(doc.content)
  assert.equal(doc.totalPages, shown.length)
  const [page] = await doc.fetchImages!([shown[1].token])
  assert.deepEqual([...page.bytes.slice(1, 4)], [...strToU8('PNG')])
  assert.equal(reads.whole, 0)
})

test('a page too large to show keeps its number and says so', async () => {
  store('huge.cbz', zipSync({ '1.png': [png(9, 9, 11 * MB), { level: 0 }], '2.png': [png(9, 9, 5000), { level: 0 }] }))
  const doc = await open('huge.cbz', 'comic')
  assert.equal(doc.totalPages, 2)
  assert.match(doc.content, /class="sr-missing">Page 1 is too large to show/)
  assert.equal(places(doc.content).length, 1)
})

test('a protected comic or ZIP is refused in words, before a page is read', async () => {
  const zip = zipSync({ '1.png': [png(9, 9, 5000), { level: 0 }] })
  for (let i = 0; i + 4 < zip.length; i++) {
    if (zip[i] === 0x50 && zip[i + 1] === 0x4b && zip[i + 2] === 1 && zip[i + 3] === 2) zip[i + 8] |= 1
  }
  store('locked.cbz', zip)
  await assert.rejects(open('locked.cbz', 'comic'), /comic is password-protected/)
  await assert.rejects(open('locked.cbz', 'archive'), /ZIP is password-protected/)
  assert.equal(reads.whole, 0)
})

test('a file that is not an archive fails; it does not hang or open blank', async () => {
  store('broken.cbz', new Uint8Array(50_000).fill(65))
  await assert.rejects(open('broken.cbz', 'comic'))
})

test('covers read one picture, not the comic', async () => {
  const pages: Zippable = {}
  for (let i = 1; i <= 25; i++) pages[`${i}.png`] = [png(10, 15, 2 * MB, i), { level: 0 }]
  store('cover.cbz', zipSync(pages))
  const cover = await extractCover('cover.cbz', 'comic')
  assert.deepEqual(cover?.bytes, png(10, 15, 2 * MB, 1))
  assert.equal(reads.whole, 0)
  assert.ok(reads.ranged < 2.2 * MB)
})

/* ------------------------------------------------------------- R2: books */

interface Book {
  chapters: { path: string; body: string }[]
  files?: Zippable
  nav?: { path: string; html: string }
}

/** An EPUB with its manifest in `OEBPS/`, chapter paths written percent-encoded. */
function epub({ chapters, files = {}, nav }: Book): Uint8Array {
  const href = (path: string) => encodeURI(path.replace(/^OEBPS\//, ''))
  const zip: Zippable = {
    'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="OEBPS/book.opf"/></rootfiles></container>'),
    'OEBPS/book.opf': strToU8(
      '<package><metadata><title>T</title></metadata><manifest>' +
        chapters.map((c, i) => `<item id="c${i}" href="${href(c.path)}" media-type="application/xhtml+xml"/>`).join('') +
        Object.keys(files).map((f, i) => `<item id="p${i}" href="${href(f)}" media-type="image/png"/>`).join('') +
        (nav ? `<item id="nav" href="${href(nav.path)}" properties="nav" media-type="application/xhtml+xml"/>` : '') +
        `</manifest><spine>${chapters.map((_, i) => `<itemref idref="c${i}"/>`).join('')}</spine></package>`,
    ),
    ...files,
  }
  for (const c of chapters) zip[c.path] = strToU8(`<html><body>${c.body}</body></html>`)
  if (nav) zip[nav.path] = strToU8(nav.html)
  return zipSync(zip)
}

test('every picture of a heavily illustrated book has its place, and can be had', async () => {
  const files: Zippable = {}
  // 60 MB of pictures; the old limit for a whole book was 24.
  for (let i = 0; i < 40; i++) files[`OEBPS/img/p${i}.png`] = [png(600 + i, 400, 1.5 * MB, i), { level: 0 }]
  store(
    'art.epub',
    epub({
      files,
      chapters: Array.from({ length: 40 }, (_, i) => ({
        path: `OEBPS/text/c${i}.xhtml`,
        body: `<p>Chapter ${i}</p><img alt="x" src="../img/p${i}.png"/>`,
      })),
    }),
  )

  const doc = await open('art.epub', 'epub')
  const rest = (await doc.loadRest!()).rest.join('')
  assert.equal(reads.whole, 0)
  assert.ok(reads.ranged < MB, `the text cost ${reads.ranged} bytes`)

  const shown = places(doc.content + rest)
  assert.deepEqual(shown.map((p) => p.size), Array.from({ length: 40 }, (_, i) => `${600 + i}x400`))
  assert.doesNotMatch(doc.content + rest, /sr-missing/)

  // After the text is done, as well as before: the reader gets there later.
  const [picture] = await doc.fetchImages!([shown[39].token])
  assert.deepEqual(picture.bytes, png(639, 400, 1.5 * MB, 39))
})

test('a picture that cannot be shown says so; one the book lacks is not a broken icon', async () => {
  store(
    'odd.epub',
    epub({
      files: { 'OEBPS/big.png': [png(9, 9, 11 * MB), { level: 0 }], 'OEBPS/a & b.png': [png(3, 4, 900), { level: 0 }] },
      chapters: [
        {
          path: 'OEBPS/c.xhtml',
          body:
            '<p>one<img src="big.png"/></p><p>two<img src="gone.png"/></p><p>three<img src="a%20&amp;%20b.png"/></p>' +
            '<svg viewBox="0 0 1 1"><image xlink:href="big.png"/></svg>',
        },
      ],
    }),
  )
  const { content } = await open('odd.epub', 'epub')
  assert.match(content, /one<span class="sr-missing">This picture is too large to show<\/span>/)
  assert.match(content, /<p>two<\/p>/)
  assert.deepEqual(places(content).map((p) => p.size), ['3x4'], 'found though its address is written as a URL')
  assert.equal(content.match(/sr-missing/g)?.length, 2, 'the drawing says so too')
  assert.doesNotMatch(content, /<image/)
})

/* ------------------------------------------------------------- R3: links */

test('the chapter list names each chapter by the path the page knows it by', async () => {
  store(
    'links.epub',
    epub({
      chapters: ['endnotes', 'notes', 'Part 1'].map((n) => ({ path: `OEBPS/text/${n}.xhtml`, body: `<p>${n}</p>` })),
      nav: {
        // Its own folder: its links are written from there.
        path: 'OEBPS/nav/toc.xhtml',
        html:
          '<html><body><nav epub:type="toc"><ol>' +
          '<li><a href="../text/notes.xhtml#fn1">Notes</a></li>' +
          '<li><a href="../text/Part%201.xhtml">Part 1</a></li>' +
          '</ol></nav></body></html>',
      },
    }),
  )
  const doc = await open('links.epub', 'epub')
  assert.deepEqual(doc.toc?.map((t) => t.href), ['OEBPS/text/notes.xhtml#fn1', 'OEBPS/text/Part 1.xhtml'])
  const known = [...doc.content.matchAll(/data-src="([^"]+)"/g)].map((m) => m[1])
  for (const { href } of doc.toc ?? []) assert.ok(known.includes(href.split('#')[0]), href)
})

/* --------------------------------------------------------------- R4: CSV */

const cells = (html: string) => [...html.matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map((m) => m[1])

test('accents in a CSV survive, whatever it was saved as', async () => {
  const text = 'name,city\nJosé,Zürich\n'
  const utf16 = Buffer.from(`\ufeff${text}`, 'utf16le')
  // Accents only after more plain text than the detector looks at (64 KB).
  const late = `${`plain,${'x'.repeat(200)}\n`.repeat(500)}José,Zürich\n`

  const files: [string, Uint8Array | string][] = [
    ['utf8.csv', text],
    ['bom.csv', `\ufeff${text}`],
    ['utf16.csv', utf16],
    ['ansi.csv', Buffer.from(text, 'latin1')],
    ['late.csv', Buffer.from(late, 'latin1')],
    ['tabs.tsv', text.replaceAll(',', '\t')],
  ]
  for (const [name, bytes] of files) {
    store(name, bytes)
    const { content } = await open(name, 'csv')
    assert.ok(cells(content).includes('José') && cells(content).includes('Zürich'), name)
    assert.doesNotMatch(content, /Ã|\ufffd/, name)
  }
})

test('numbers and dates in a CSV read as they did, and an empty one opens empty', async () => {
  store('n.csv', 'a,b\n1.50,2024-01-15\n"x, y",007\n')
  const { content } = await open('n.csv', 'csv')
  assert.ok(cells(content).includes('x, y'))
  assert.ok(content.includes('1.5'))
  store('empty.csv', '')
  assert.deepEqual(cells((await open('empty.csv', 'csv')).content).filter(Boolean), [])
})

test('a workbook named .csv opens as the workbook it is', async () => {
  const XLSX = await import('xlsx')
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['José']]), 'S')
  store('really.csv', new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' })))
  assert.ok(cells((await open('really.csv', 'csv')).content).includes('José'))
})

/* -------------------------------------------------------------- S2: Word */

const docx = (extra: Zippable = {}): Uint8Array =>
  zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
    ),
    '_rels/.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ),
    'word/document.xml': strToU8(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p></w:body></w:document>',
    ),
    ...extra,
  })

test('a style map inside a Word file is not read, so a crafted one cannot hang the app', async () => {
  // It works, and is ignored: read, it would make this paragraph a heading.
  store('mapped.docx', docx({ 'mammoth/style-map': strToU8('p => h1') }))
  assert.match((await open('mapped.docx', 'docx')).content, /<p>Hello<\/p>/)

  // mammoth 1.12.2 took 2 seconds over 24 of these, and twice as long for each more.
  store('hostile.docx', docx({ 'mammoth/style-map': strToU8(`p[style-name='${'\\a'.repeat(200_000)}`) }))
  const started = Date.now()
  assert.match((await open('hostile.docx', 'docx')).content, /Hello/)
  assert.ok(Date.now() - started < 2000)
})
