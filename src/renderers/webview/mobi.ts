import { strFromU8 } from 'fflate'

import { escapeText, type DocImage, type DocResult, type DocTocEntry } from './docXml.ts'
import { bodyOf, matchTag, replaceElements, stripTags } from './markup.ts'

/**
 * Kindle and Palm e-books → HTML: MOBI, PRC, AZW, AZW3 (KF8), and PalmDOC
 * `.pdb` text.
 *
 * All are Palm databases: a header, then records. Record 0 describes the
 * book; the next records are its text, compressed in 4 KB blocks (PalmDOC
 * LZ77); images are later records. A MOBI 6 book's text is one HTML stream
 * with `filepos` links and `recindex` images. A KF8 (AZW3) book's text is a
 * sequence of XHTML files, each stored as a skeleton followed by its
 * fragments, with stylesheets in separate flows (FDST) and `kindle:` links. A
 * joint file carries both; the KF8 half is used.
 *
 * ## How KF8 files are reassembled
 *
 * Exact reassembly puts each fragment at the offset its FRAG index entry
 * names. This reads the fragments in stored order and places them where the
 * skeleton's
 * closing tags start, which keeps the text in order and loses only the
 * wrapping elements a skeleton held them in (some styling). Reading the FRAG
 * and SKEL indexes would make it exact; worth doing if a real book shows the
 * difference.
 *
 * Refused with a reason: DRM (any encryption), and HUFF/CDIC compression,
 * which only Amazon's own older tools wrote.
 *
 * Pure: the caller sanitises the HTML (both passes) and normalises the CSS.
 */

export interface MobiResult extends DocResult {
  /** The book's stylesheets (KF8), raw: normalise before use. */
  css: string
  kind: 'mobi' | 'kf8' | 'palmdoc'
}

/** A Palm database: its type and creator, and its records. */
interface Pdb {
  typeCreator: string
  records: Uint8Array[]
}

const MAX_IMAGE_BYTES = 10_000_000
const MAX_TOTAL_IMAGE_BYTES = 24_000_000
/** Headings past this are not listed; a book is not a table of contents. */
const MAX_TOC = 300

function u16(b: Uint8Array, at: number): number {
  return at + 2 <= b.length ? (b[at] << 8) | b[at + 1] : 0
}
function u32(b: Uint8Array, at: number): number {
  return at + 4 <= b.length ? ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0 : 0
}
function ascii(b: Uint8Array, at: number, len: number): string {
  return String.fromCharCode(...b.subarray(at, at + len))
}

export function readPdb(bytes: Uint8Array): Pdb {
  if (bytes.length < 78) throw new Error('This is not a Kindle or Palm e-book')
  const count = u16(bytes, 76)
  const offsets: number[] = []
  for (let i = 0; i < count; i++) offsets.push(u32(bytes, 78 + i * 8))
  const records = offsets.map((start, i) => {
    const end = i + 1 < offsets.length ? offsets[i + 1] : bytes.length
    // A record that points outside the file is empty, never out of range.
    return start <= end && end <= bytes.length ? bytes.subarray(start, end) : new Uint8Array(0)
  })
  return { typeCreator: ascii(bytes, 60, 8), records }
}

/** Whether bytes are a book this module reads. */
export function isMobiOrPalmDoc(bytes: Uint8Array): boolean {
  if (bytes.length < 78) return false
  const tc = ascii(bytes, 60, 8)
  return tc === 'BOOKMOBI' || tc === 'TEXtREAd'
}

/** PalmDOC LZ77, one record. */
export function palmDocDecompress(input: Uint8Array): Uint8Array {
  const out = new Uint8Array(input.length * 8 + 16)
  let o = 0
  for (let i = 0; i < input.length; ) {
    const c = input[i++]
    if (c === 0 || (c >= 0x09 && c <= 0x7f)) {
      out[o++] = c
    } else if (c <= 0x08) {
      for (let k = 0; k < c && i < input.length; k++) out[o++] = input[i++]
    } else if (c >= 0xc0) {
      out[o++] = 0x20
      out[o++] = c ^ 0x80
    } else {
      if (i >= input.length) break
      const pair = ((c << 8) | input[i++]) & 0x3fff
      const dist = pair >> 3
      const len = (pair & 7) + 3
      if (dist === 0 || dist > o) continue // corrupt: skip rather than read before the start
      for (let k = 0; k < len; k++, o++) out[o] = out[o - dist]
    }
    if (o > out.length - 16) break
  }
  return out.subarray(0, o)
}

/** Bytes of trailing entries a text record carries after its text (`extraFlags`). */
function trailingSize(rec: Uint8Array, flags: number): number {
  let size = 0
  for (let bits = flags >> 1; bits; bits >>= 1) {
    if (!(bits & 1)) continue
    // A backward-encoded variable-width integer: its own length included.
    let value = 0
    let shift = 0
    for (let p = rec.length - size - 1; p >= 0; p--) {
      const v = rec[p]
      value |= (v & 0x7f) << shift
      shift += 7
      if (v & 0x80 || shift >= 28) break
    }
    size += value
  }
  if (flags & 1 && rec.length > size) size += (rec[rec.length - size - 1] & 3) + 1
  return Math.min(size, rec.length)
}

interface Header {
  compression: number
  textLength: number
  textRecords: number
  encryption: number
  codepage: number
  version: number
  firstImage: number
  extraFlags: number
  fdst: number
  title: string
  exth: Map<number, Uint8Array[]>
}

function readHeader(rec0: Uint8Array, mobi: boolean): Header {
  const h: Header = {
    compression: u16(rec0, 0),
    textLength: u32(rec0, 4),
    textRecords: u16(rec0, 8),
    encryption: u16(rec0, 12),
    codepage: 1252,
    version: 0,
    firstImage: 0xffffffff,
    extraFlags: 0,
    fdst: 0xffffffff,
    title: '',
    exth: new Map(),
  }
  if (!mobi || ascii(rec0, 16, 4) !== 'MOBI') return h
  const length = u32(rec0, 20)
  h.codepage = u32(rec0, 28)
  h.version = u32(rec0, 0x68)
  h.firstImage = u32(rec0, 0x6c)
  if (16 + length >= 0xf4) h.extraFlags = u16(rec0, 0xf2)
  if (h.version >= 8) h.fdst = u32(rec0, 0xc0)
  const nameAt = u32(rec0, 0x54)
  const nameLen = u32(rec0, 0x58)
  h.title = decodeText(rec0.subarray(nameAt, nameAt + Math.min(nameLen, 1024)), h.codepage)
  if (u32(rec0, 0x80) & 0x40) {
    const at = 16 + length
    if (ascii(rec0, at, 4) === 'EXTH') {
      let p = at + 12
      for (let n = u32(rec0, at + 8); n > 0 && p + 8 <= rec0.length; n--) {
        const type = u32(rec0, p)
        const len = u32(rec0, p + 4)
        if (len < 8) break
        const list = h.exth.get(type) ?? []
        list.push(rec0.subarray(p + 8, p + len))
        h.exth.set(type, list)
        p += len
      }
    }
  }
  return h
}

const WIN1252_HIGH =
  '€�‚ƒ„…†‡ˆ‰Š‹Œ�Ž�' +
  '�‘’“”•–—˜™š›œ�žŸ'

/** Text in the book's code page: UTF-8 (65001) or Windows-1252, the two MOBI uses. */
function decodeText(bytes: Uint8Array, codepage: number): string {
  if (codepage === 65001) {
    try {
      return strFromU8(bytes)
    } catch {
      /* invalid UTF-8: read as Windows-1252 below */
    }
  }
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x2000) {
    const chunk = bytes.subarray(i, i + 0x2000)
    let part = ''
    for (const b of chunk) part += b >= 0x80 && b < 0xa0 ? WIN1252_HIGH[b - 0x80] : String.fromCharCode(b)
    s += part
  }
  return s
}

/** Bytes ↔ a string of one char per byte, so byte offsets survive string edits. */
function latin1(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x2000) s += String.fromCharCode(...bytes.subarray(i, i + 0x2000))
  return s
}
function fromLatin1(s: string): Uint8Array {
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff
  return out
}

/** The book's text, decompressed and joined, as raw bytes. */
function readText(records: Uint8Array[], start: number, h: Header): Uint8Array {
  if (h.encryption !== 0) {
    throw new Error('This book is DRM-protected. StackRead can only open DRM-free Kindle books.')
  }
  if (h.compression === 17480) {
    throw new Error('This book uses Amazon’s HUFF/CDIC compression, which StackRead can’t read yet. Convert it to EPUB with Calibre.')
  }
  if (h.compression !== 1 && h.compression !== 2) throw new Error('This book’s text is in an unknown format')
  const parts: Uint8Array[] = []
  let total = 0
  for (let i = 1; i <= h.textRecords && start + i < records.length; i++) {
    let rec = records[start + i]
    rec = rec.subarray(0, rec.length - trailingSize(rec, h.extraFlags))
    const text = h.compression === 2 ? palmDocDecompress(rec) : rec
    parts.push(text)
    total += text.length
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return h.textLength && h.textLength < total ? out.subarray(0, h.textLength) : out
}

function imageMime(b: Uint8Array): string | null {
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg'
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif'
  if (b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp'
  return null
}

/**
 * The record where images start. A joint file's KF8 header may count from
 * its own half or from the file's start; whichever lands on an image wins.
 */
function imageBase(records: Uint8Array[], first: number, offset: number): number {
  if (first === 0xffffffff) return -1
  for (const base of [first + offset, first]) {
    for (let k = 0; k < 4 && base + k < records.length; k++) {
      if (imageMime(records[base + k])) return base
    }
  }
  return -1
}

class Images {
  list: DocImage[] = []
  private total = 0
  private byRecord = new Map<number, string | null>()
  private readonly records: Uint8Array[]
  private readonly base: number
  constructor(records: Uint8Array[], base: number) {
    this.records = records
    this.base = base
  }
  /** Token for the `n`th image (1-based, as books count), or null. */
  token(n: number): string | null {
    if (this.base < 0 || n < 1) return null
    const index = this.base + n - 1
    if (this.byRecord.has(index)) return this.byRecord.get(index) ?? null
    const rec = this.records[index]
    const mime = rec ? imageMime(rec) : null
    let token: string | null = null
    if (mime && rec.length <= MAX_IMAGE_BYTES && this.total + rec.length <= MAX_TOTAL_IMAGE_BYTES) {
      this.total += rec.length
      token = `sr-img-${this.list.length}`
      this.list.push({ token, mime, bytes: rec })
    }
    this.byRecord.set(index, token)
    return token
  }
}

/** Many Kindle books never close their `<body>`. */
function pageBody(html: string): string {
  const closed = bodyOf(html)
  if (closed !== null) return closed
  const open = matchTag(html, 'body', /[^]*/)
  return open ? html.slice(html.indexOf(open.input) + open.input.length) : html
}

/** Ids on headings, and a chapter list from them. */
function withHeadings(html: string, toc: DocTocEntry[]): string {
  return replaceElements(html, ['h1', 'h2', 'h3'], (whole, name) => {
    const end = whole.indexOf('>')
    const attrs = whole.slice(3, end)
    const inner = whole.slice(end + 1, whole.lastIndexOf('<'))
    const title = stripTags(inner).replace(/\s+/g, ' ').trim()
    if (!title || toc.length >= MAX_TOC) return whole
    const id = `mobi-h-${toc.length + 1}`
    toc.push({ title: decodeEntities(title), href: `#${id}`, depth: Number(name[1]) - 1 })
    return `<${name} id="${id}"${attrs.replace(/\sid\s*=\s*("[^"]*"|'[^']*'|\S+)/i, '')}>${inner}</${name}>`
  })
}

function decodeEntities(s: string): string {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
}

/** MOBI 6: one HTML stream; `filepos` links become anchors at those byte offsets. */
function mobi6(raw: Uint8Array, h: Header, images: Images): string {
  let s = latin1(raw)
  const targets = new Set<number>()
  for (const m of s.matchAll(/filepos\s*=\s*["']?0*(\d+)/gi)) {
    const n = Number(m[1])
    if (n < s.length) targets.add(n)
  }
  // Inserted from the end, so earlier offsets stay true.
  for (const at of [...targets].sort((a, b) => b - a)) s = `${s.slice(0, at)}<a id="filepos${at}"></a>${s.slice(at)}`
  s = s
    .replace(/filepos\s*=\s*["']?0*(\d+)["']?/gi, 'href="#filepos$1"')
    .replace(/<mbp:pagebreak\s*\/?>/gi, '<div class="sr-mobi-break"></div>')
    .replace(/<img\b[^>]*>/gi, (tag) => {
      const n = /recindex\s*=\s*["']?(\d+)/i.exec(tag)?.[1]
      const token = n ? images.token(Number(n)) : null
      return token ? `<img data-sr-img="${token}" alt="">` : ''
    })
  return pageBody(decodeText(fromLatin1(s), h.codepage))
}

/** KF8: flows from FDST, then each XHTML file reassembled (see the header note). */
function kf8(raw: Uint8Array, records: Uint8Array[], start: number, h: Header, images: Images): { html: string; css: string } {
  const text = decodeText(raw, h.codepage === 1252 ? 1252 : 65001)
  // FDST: the text split into flows; flow 0 is the book, the rest CSS and SVG.
  let flows = [text]
  const fdst = h.fdst !== 0xffffffff ? records[start + h.fdst] : undefined
  if (fdst && ascii(fdst, 0, 4) === 'FDST') {
    const count = u32(fdst, 8)
    const at = u32(fdst, 4)
    const bytesText = raw
    const list: string[] = []
    for (let i = 0; i < count && at + i * 8 + 8 <= fdst.length; i++) {
      const a = u32(fdst, at + i * 8)
      const b = u32(fdst, at + i * 8 + 4)
      if (a <= b && b <= bytesText.length) list.push(decodeText(bytesText.subarray(a, b), h.codepage === 1252 ? 1252 : 65001))
    }
    if (list.length) flows = list
  }

  const css: string[] = []
  const resolve = (html: string): string =>
    html
      .replace(/<link\b[^>]*>/gi, (tag) => {
        const flow = /kindle:flow:([0-9A-V]+)\?mime=text\/css/i.exec(tag)?.[1]
        const n = flow ? parseInt(flow, 32) : -1
        if (n > 0 && flows[n] && !css.includes(flows[n])) css.push(flows[n])
        return ''
      })
      .replace(/<(img|image)\b[^>]*>/gi, (tag, name: string) => {
        const embed = /kindle:embed:([0-9A-V]+)/i.exec(tag)?.[1]
        const token = embed ? images.token(parseInt(embed, 32)) : null
        if (!token) return ''
        const bare = tag.replace(/\s(?:src|xlink:href|href)\s*=\s*("[^"]*"|'[^']*')/gi, '')
        return bare.replace(new RegExp(`^<${name}\\b`, 'i'), `<${name} data-sr-img="${token}"`)
      })
      // Links into the book name positions only the FRAG index resolves.
      .replace(/\shref\s*=\s*["']kindle:pos:[^"']*["']/gi, '')

  const book = flows[0]
  const starts: number[] = []
  for (const m of book.matchAll(/<\?xml\b|<html[\s>]/gi)) {
    const at = m.index ?? 0
    // `<?xml ...?>` then `<html`: one file, not two.
    if (starts.length && at - starts[starts.length - 1] < 200 && /^<html/i.test(m[0]) && /^<\?xml/i.test(book.slice(starts[starts.length - 1]))) continue
    starts.push(at)
  }
  if (!starts.length) starts.push(0)
  const chapters: string[] = []
  starts.forEach((at, i) => {
    const part = book.slice(at, i + 1 < starts.length ? starts[i + 1] : book.length)
    const end = part.search(/<\/html\s*>/i)
    let file = part
    if (end >= 0) {
      const close = end + (/<\/html\s*>/i.exec(part.slice(end))?.[0].length ?? 7)
      const skeleton = part.slice(0, close)
      const fragments = part.slice(close)
      // The skeleton's closing run (`</div></body></html>`): fragments go before it.
      const tail = /(\s*<\/[^>]+>)+\s*$/.exec(skeleton)
      const cut = tail ? tail.index : skeleton.length
      file = skeleton.slice(0, cut) + fragments + skeleton.slice(cut)
    }
    const body = pageBody(resolve(file))
    if (body.trim()) chapters.push(`<div class="sr-chapter">${body}</div>`)
  })
  return { html: chapters.join('\n'), css: css.join('\n') }
}

export function mobiToHtml(bytes: Uint8Array): MobiResult {
  const pdb = readPdb(bytes)
  if (pdb.typeCreator === 'TEXtREAd') {
    const h = readHeader(pdb.records[0] ?? new Uint8Array(0), false)
    const text = decodeText(readText(pdb.records, 0, h), 1252)
    const html = text
      .replace(/\r\n?/g, '\n')
      .split(/\n{2,}/)
      .map((p) => `<p>${escapeText(p).replace(/\n/g, '<br>')}</p>`)
      .join('\n')
    return { html, css: '', images: [], kind: 'palmdoc', title: undefined, toc: [] }
  }
  if (pdb.typeCreator !== 'BOOKMOBI') throw new Error('This is not a Kindle or Palm e-book')

  let start = 0
  let h = readHeader(pdb.records[0] ?? new Uint8Array(0), true)
  // A joint MOBI 6 + KF8 file: EXTH 121 names where the KF8 half starts.
  const boundary = h.exth.get(121)?.[0]
  if (h.version < 8 && boundary && boundary.length >= 4) {
    const at = u32(boundary, 0)
    const rec0 = pdb.records[at]
    if (rec0 && ascii(rec0, 16, 4) === 'MOBI') {
      const kf8Header = readHeader(rec0, true)
      if (kf8Header.version >= 8) {
        start = at
        h = { ...kf8Header, exth: kf8Header.exth.size ? kf8Header.exth : h.exth, title: kf8Header.title || h.title }
      }
    }
  }

  const raw = readText(pdb.records, start, h)
  const images = new Images(pdb.records, imageBase(pdb.records, h.firstImage, start))
  const exthTitle = h.exth.get(503)?.[0]
  const title = (exthTitle ? decodeText(exthTitle, h.codepage) : h.title).trim() || undefined

  const toc: DocTocEntry[] = []
  if (h.version >= 8) {
    const book = kf8(raw, pdb.records, start, h, images)
    return { html: withHeadings(book.html, toc), css: book.css, images: images.list, kind: 'kf8', title, toc }
  }
  const html = withHeadings(mobi6(raw, h, images), toc)
  return { html, css: '', images: images.list, kind: 'mobi', title, toc }
}

/** The declared cover (EXTH 201, an offset into the images), for the board. */
export function mobiCover(bytes: Uint8Array): { bytes: Uint8Array; ext: string } | null {
  if (!isMobiOrPalmDoc(bytes)) return null
  const pdb = readPdb(bytes)
  if (pdb.typeCreator !== 'BOOKMOBI') return null
  const h = readHeader(pdb.records[0] ?? new Uint8Array(0), true)
  const offset = h.exth.get(201)?.[0]
  if (!offset || offset.length < 4) return null
  const base = imageBase(pdb.records, h.firstImage, 0)
  const rec = base >= 0 ? pdb.records[base + u32(offset, 0)] : undefined
  const mime = rec ? imageMime(rec) : null
  if (!rec || !mime || rec.length > MAX_IMAGE_BYTES) return null
  return { bytes: rec, ext: mime === 'image/png' ? 'png' : mime === 'image/gif' ? 'gif' : mime === 'image/bmp' ? 'bmp' : 'jpg' }
}
