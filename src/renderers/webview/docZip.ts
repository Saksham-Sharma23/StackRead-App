import { strFromU8 } from 'fflate'

import { escapeText, type DocImage } from './docXml.ts'

/**
 * What the zip-based document converters (ODT, ODP, PPTX) share (AUDIT5 X3).
 *
 * They are handed a `ZipSource` rather than an archive, so prepare.ts can back
 * it with the worker-parked archive (`openArchive`) and the tests with fflate
 * directly. Entries are read by name, so an image is decompressed only if the
 * document uses it and the budget allows it.
 */
export interface ZipSource {
  names: readonly string[]
  /** Uncompressed size from the central directory, or undefined when absent. */
  sizeOf(name: string): number | undefined
  read(names: string[]): Promise<Record<string, Uint8Array>>
}

/** The largest single image a document may show, and the total, by declared size. */
export const MAX_DOC_IMAGE_BYTES = 10_000_000
export const MAX_DOC_IMAGES_BYTES = 24_000_000

/** Raster types a browser draws. EMF/WMF (common in Office) and SVG are not shown. */
export function rasterMime(path: string): string | null {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
  if (ext === 'png') return 'image/png'
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg'
  if (ext === 'gif') return 'image/gif'
  if (ext === 'webp') return 'image/webp'
  if (ext === 'bmp') return 'image/bmp'
  return null
}

/** UTF-8 XML text, without a byte-order mark. */
export function xmlText(bytes: Uint8Array | undefined): string {
  if (!bytes) return ''
  const text = strFromU8(bytes)
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/** Resolves a relationship target against the part that names it (`ppt/slides/x.xml` + `../media/a.png`). */
export function resolveZipPath(fromPart: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1)
  const parts = fromPart.split('/')
  parts.pop()
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop()
    else if (seg && seg !== '.') parts.push(seg)
  }
  return parts.join('/')
}

/**
 * Registers the images a document refers to, then reads them in one pass.
 *
 * `token(path)` returns the token to write into the markup, or null for an
 * image that is absent, not a raster type, or past the budget, which the
 * caller then leaves out.
 */
export class ImageCollector {
  private byPath = new Map<string, { token: string; mime: string }>()
  private total = 0
  private readonly src: ZipSource
  // A plain field, not a parameter property: Node's type stripping, which
  // runs the tests, does not support those.
  constructor(src: ZipSource) {
    this.src = src
  }

  token(path: string): string | null {
    const known = this.byPath.get(path)
    if (known) return known.token
    const mime = rasterMime(path)
    const size = this.src.sizeOf(path)
    if (!mime || size === undefined || size > MAX_DOC_IMAGE_BYTES || this.total + size > MAX_DOC_IMAGES_BYTES) return null
    this.total += size
    const token = `sr-img-${this.byPath.size}`
    this.byPath.set(path, { token, mime })
    return token
  }

  async load(): Promise<DocImage[]> {
    if (!this.byPath.size) return []
    const files = await this.src.read([...this.byPath.keys()])
    const out: DocImage[] = []
    for (const [path, { token, mime }] of this.byPath) {
      const bytes = files[path]
      if (bytes) out.push({ token, mime, bytes })
    }
    return out
  }
}

export interface Slide {
  title: string
  /** Already-escaped HTML. */
  body: string
  /** Already-escaped HTML, or ''. */
  notes: string
  hidden?: boolean
}

/**
 * Slides as reading pages: a numbered card each, title, content in reading
 * order, then speaker notes. Not a picture of the slide: a phone screen
 * cannot show a 16:9 slide's 18pt text legibly, and text set this way follows
 * the reader's font and size. Each `.sr-page` is one page of the count.
 */
export function renderSlides(slides: Slide[]): string {
  return `<div class="sr-pages">${slides
    .map(
      (s, i) =>
        `<section class="sr-page sr-slide"><div class="sr-slide-num">Slide ${i + 1}${s.hidden ? ' · hidden' : ''}</div>` +
        (s.title ? `<h2>${s.title}</h2>` : '') +
        s.body +
        (s.notes ? `<div class="sr-slide-notes"><div class="sr-slide-notes-label">Notes</div>${s.notes}</div>` : '') +
        '</section>',
    )
    .join('\n')}</div>`
}

/** Bulleted paragraphs to nested lists; plain paragraphs stay paragraphs. */
export interface Para {
  html: string
  level: number
  bullet: false | 'ul' | 'ol'
  align?: string
}

export function renderParas(paras: Para[]): string {
  const out: string[] = []
  const open: ('ul' | 'ol')[] = []
  const closeTo = (depth: number) => {
    while (open.length > depth) out.push(`</li></${open.pop()}>`)
  }
  for (const p of paras) {
    if (!p.bullet) {
      closeTo(0)
      const style = p.align ? ` style="text-align:${p.align}"` : ''
      out.push(p.html.trim() ? `<p${style}>${p.html}</p>` : '')
      continue
    }
    const depth = Math.min(8, p.level) + 1
    if (open.length === depth && open[depth - 1] !== p.bullet) closeTo(depth - 1)
    if (open.length >= depth) {
      closeTo(depth)
      out.push(`</li><li>${p.html}`)
    } else {
      while (open.length < depth) {
        out.push(`<${p.bullet}><li>`)
        open.push(p.bullet)
      }
      out.push(p.html)
    }
  }
  closeTo(0)
  return out.join('')
}

export { escapeText }
