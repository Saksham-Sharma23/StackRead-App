import { File } from 'expo-file-system'
import { strFromU8 } from 'fflate'

import { LIBRARY_DIR } from '../../storage/paths'
import { storedFile } from '../../storage/storedFile'
import { normalizeBookCss } from './bookCss'
import { mimeForImage } from './bytes'
// Images are registered as raw bytes here and encoded once, lazily, when the
// renderer streams them — so no base64 work happens during parsing any more.
import { openStoredArchive, toBase64OffThread, type ArchiveHandle, type OffloadLane } from './offload'
import { pictureAttributes } from './pictures'
// `resolvePath` lives with the font code so both resolve hrefs one way.
import { ENCRYPTION_PATH, chooseFonts, encryptedPaths, fontMime, inlineFontUrls, resolvePath } from './bookFonts'
import { drmProtection } from './zipProbe'
import { bodyClassOf, parseViewport, svgSizeOf, viewportOf } from './fixedLayout'
import type { PrepareTrace } from '../../ui/perf'
import { parseXml, asArray, attr, child, textOfNode } from './xml'
import { bodyOf, startTags } from './markup'
import { sanitizeHtml } from './sanitize'
import {
  CHARS_PER_PAGE,
  pagesFromChars,
  provisionalPageCount,
  parseNavPageList,
  parseNavToc,
  parseNcxPageList,
  parseNcxToc,
  visibleTextLength,
  type PageMark,
  type TocEntry,
} from './pagination'

/**
 * Unpacks an EPUB into a single HTML document.
 *
 * An EPUB is a ZIP of XHTML chapters plus an OPF manifest giving their reading
 * order. We resolve that order, concatenate the chapters, and inline images as
 * data URIs so the WebView needs no filesystem access.
 *
 * This is the mobile counterpart of the desktop app's epub.js renderer with
 * `manager: 'continuous'`: the whole book scrolls, rather than stopping at the
 * end of the first chapter.
 *
 * Page numbers come from the book itself where it declares them (EPUB 3
 * `page-list`, EPUB 2 NCX `<pageList>`), so a 145-page book reads as 145. Only
 * when a book declares nothing do we fall back to a character-count estimate.
 */

/**
 * Largest picture shown, as for a comic's page: past this, decoding one could
 * take the page down. It was 2 MB, with 24 MB for the whole book, because every
 * picture was loaded with the book. They load around the reader now
 * (`Prepared.fetchImages`), so how many there are no longer matters.
 */
const MAX_IMAGE_BYTES = 10_000_000

/**
 * Spine items decompressed for the first paint.
 *
 * Deliberately a small count rather than a byte budget: phase 1 has to decide
 * what to decompress *before* it can measure anything, and a chapter's
 * uncompressed size from the central directory is the only signal available.
 * Three covers the title page plus a real opening chapter for essentially every
 * book.
 *
 * Deliberately not "the first chapter": a book whose first spine item is a
 * one-line title page would render an almost-empty screen and then jump.
 */
const FIRST_PAINT_SPINE_ITEMS = 3

/**
 * Assembled HTML per follow-up batch.
 *
 * Each batch crosses the bridge as one `postMessage` and is appended in one
 * DOM write, so this trades bridge round-trips against how long a single append
 * blocks the WebView's main thread. 250KB keeps an append comfortably inside a
 * frame on a mid-range device.
 */
const BATCH_CHARS = 250_000

export interface EpubResult {
  html: string
  /** The book's stylesheet, normalised, with its fonts inlined. '' for none. */
  css: string
  title?: string
  /** Chapter list for the reader's Chapters sheet. */
  toc: TocEntry[]
  /** Real page count when the book declares one, else a character estimate. */
  totalPages: number
  /** True when `totalPages` came from the publisher rather than an estimate. */
  hasRealPages: boolean
  /**
   * Every page is fixed-layout (AUDIT5 X3): shown as discrete pages, each
   * scaled to the screen, and counted as pages (`mode: 'items'`).
   */
  fixedLayout: boolean
  /**
   * Chapters held back from the first paint, in reading order.
   *
   * Appended by the viewer after it reports `ready`. Empty for a book small
   * enough to deliver whole.
   */
  rest: string[]
  /**
   * Phase 2, **not yet run**.
   *
   * Present when the book has spine items beyond the first paint. Calling it
   * decompresses and assembles the remainder and returns the batches plus the
   * *exact* page count.
   *
   * A function rather than eager work is the whole of R4-1: the previous
   * version parsed, sanitised, anchored and character-counted every chapter
   * before splitting off a first paint, so the reader waited for the entire
   * book to see page one ([AUDIT2 §1.3](../../docs/history/AUDIT2.md)). Returning a thunk
   * moves that behind the first render instead of merely behind the first
   * delivery.
   */
  loadRest?: () => Promise<{ rest: string[]; totalPages: number }>
  /** Fetches pictures by token. Absent when the book has none. See `Prepared.fetchImages`. */
  fetchImages?: (tokens: string[]) => Promise<EpubImage[]>
  /** Archive bytes the thunks keep alive on the JS side. See `Prepared.retainedBytes`. */
  retainedBytes: number
}

export interface EpubImage {
  token: string
  mime: string
  bytes: Uint8Array
}

function textOf(zip: Record<string, Uint8Array>, path: string): string | null {
  const entry = zip[path]
  return entry ? strFromU8(entry) : null
}


export async function loadEpubAsHtml(
  storedName: string,
  /** Which worklet runtime unzips the book. See `offload.ts`. */
  lane: OffloadLane = 'user',
  /**
   * Optional timing sink, threaded from `prepareFile`.
   *
   * EPUB is the one format that opens its own file rather than being handed its
   * bytes, so `prepareFile` never sees the reads for this branch.
   */
  trace?: PrepareTrace,
): Promise<EpubResult> {
  const source = new File(LIBRARY_DIR, storedName)

  /*
   * Read from disk by its index: the text and pictures come out as they are
   * wanted, and the book is never in memory whole (AUDIT7 R5).
   */
  const archive = await openStoredArchive(storedFile(source), lane, trace)
  try {
    return await buildBook(archive, lane, trace)
  } catch (err) {
    // A book that fails to parse must not keep its archive on the worker.
    archive.release()
    throw err
  }
}

/**
 * Phase 1 of an EPUB, plus the deferred phase-2 thunks, over an open archive.
 *
 * Every read goes through `archive.unzip`, which sends entry names to the
 * worker rather than the book. That is what took an open from six full-archive
 * copies across the worklet boundary to one.
 */
async function buildBook(archive: ArchiveHandle, lane: OffloadLane, trace?: PrepareTrace): Promise<EpubResult> {
  /*
   * ## Two phases, and why
   *
   * So the reader sees page one after the first few chapters, not after the
   * whole book is assembled ([AUDIT2 §1.3](../../docs/history/AUDIT2.md)). Phase 1 below decompresses only what the first screens need: the container,
   * the OPF, the nav or NCX, the stylesheets, and the first few spine items.
   * Everything else is named but left compressed, which also keeps it off the
   * worklet boundary entirely — and that boundary copies every byte twice in
   * each direction ([AUDIT2 §1.2](../../docs/history/AUDIT2.md)).
   *
   * ## What the entry listing buys
   *
   * The archive's listing comes from its central directory, taken when it was
   * parked, so `originalSize` is available with nothing decompressed. That is
   * what lets a book with no declared page list still report a page count on
   * the first frame.
   */
  const sizeOf = new Map<string, number>()
  for (const entry of archive.entries) sizeOf.set(entry.name, entry.originalSize)

  /**
   * The archive path an href names, from the file it is written in.
   *
   * Hrefs are URLs and may be percent-encoded; archive names are not. Compared
   * as written, a chapter called `Part%201.xhtml` in the manifest was not found,
   * and nor were its pictures.
   */
  const entryPath = (from: string, href: string): string => {
    const path = resolvePath(from, href)
    if (sizeOf.has(path) || !path.includes('%')) return path
    try {
      return decodeURIComponent(path)
    } catch {
      return path
    }
  }

  // The container names the OPF, and the OPF names everything else — so the
  // first read has to be these two before the rest can even be identified.
  // `encryption.xml` rides along: it names obfuscated fonts, which are skipped.
  const bootstrap = await archive.unzip(['META-INF/container.xml', ENCRYPTION_PATH], trace)
  const container = textOf(bootstrap, 'META-INF/container.xml')
  if (!container) throw new Error('Not a valid EPUB (no container.xml)')
  const encryptionXml = textOf(bootstrap, ENCRYPTION_PATH)
  // A DRM-protected book's chapters are ciphertext: say so, instead of
  // showing garbage or a parse error (AUDIT5: protected files).
  const drm = drmProtection(archive.entries.map((e) => e.name), encryptionXml)
  if (drm) throw new Error(drm)
  const obfuscated = encryptedPaths(encryptionXml)

  /*
   * Parsed as XML rather than scraped with regexes.
   *
   * The previous version matched every `<item>` tag with one regex and then
   * pulled each attribute out with a second. That fails silently on a book
   * whose manifest uses an explicit namespace (`<opf:item>`): the whole
   * manifest comes back empty and the book opens with no chapters, which reads
   * as "this EPUB has no table of contents" rather than as a parsing bug. Same
   * for a CDATA title and for attributes in an unexpected order. See `xml.ts`.
   */
  const containerDoc = parseXml(container)
  const opfPath = attr(
    asArray(child(child(child(containerDoc, 'container'), 'rootfiles'), 'rootfile'))[0],
    'full-path',
  )
  if (!opfPath) throw new Error('EPUB manifest not found')

  const opfZip = await archive.unzip([opfPath], trace)
  const opf = textOf(opfZip, opfPath)
  if (!opf) throw new Error('EPUB manifest unreadable')

  const opfDoc = parseXml(opf)
  const pkg = child(opfDoc, 'package')
  if (!pkg) throw new Error('EPUB manifest unreadable')

  // CDATA is merged into the element text by the parser, so a title wrapped in
  // it reads the same as a plain one — which the previous text capture could
  // not do.
  const title = textOfNode(child(child(pkg, 'metadata'), 'title')) || undefined

  // manifest: id -> { href, mediaType, properties }
  const manifest = new Map<string, { href: string; type: string; props: string }>()
  for (const item of asArray(child(child(pkg, 'manifest'), 'item'))) {
    const id = attr(item, 'id')
    const href = attr(item, 'href')
    if (!id || !href) continue
    manifest.set(id, {
      href,
      type: attr(item, 'media-type') ?? '',
      props: attr(item, 'properties') ?? '',
    })
  }

  const spineNode = child(pkg, 'spine')
  const spine: string[] = []
  for (const ref of asArray(child(spineNode, 'itemref'))) {
    const idref = attr(ref, 'idref')
    const item = idref ? manifest.get(idref) : undefined
    if (item) spine.push(item.href)
  }
  if (!spine.length) throw new Error('EPUB has no readable chapters')

  /*
   * Fixed layout (AUDIT5 X3): picture books, comics and magazines whose pages
   * are designed at a fixed size (`rendition:layout` = `pre-paginated`, for
   * the whole book or per spine item). Reflowing them scatters their
   * positioned text and pictures, so each such page keeps its declared size,
   * from its viewport `<meta>` (or the book's `rendition:viewport`, or its SVG
   * `viewBox`), and the viewer scales it to the screen width. A book that is
   * fixed throughout is shown page by page (`fixedLayout`), counted exactly.
   */
  const metas = asArray(child(child(pkg, 'metadata'), 'meta'))
  const metaText = (property: string) => textOfNode(metas.find((m) => attr(m, 'property') === property)).trim()
  const bookFixed = metaText('rendition:layout') === 'pre-paginated'
  const bookViewport = parseViewport(metaText('rendition:viewport'))
  const fixedHrefs = new Set<string>()
  for (const ref of asArray(child(spineNode, 'itemref'))) {
    const item = manifest.get(attr(ref, 'idref') ?? '')
    if (!item) continue
    const props = (attr(ref, 'properties') ?? '').split(/\s+/)
    if (props.includes('rendition:layout-pre-paginated') || (bookFixed && !props.includes('rendition:layout-reflowable'))) {
      fixedHrefs.add(item.href)
    }
  }
  const fixedLayout = fixedHrefs.size > 0 && spine.every((href) => fixedHrefs.has(href))

  /*
   * ---- phase 1: decompress only what the first paint needs -----------------
   *
   * Named up front and fetched in one pass: nav, NCX, every stylesheet, and the
   * opening spine items. Everything else in the archive stays compressed and
   * never crosses the worklet boundary.
   *
   * The stylesheets are not optional here even though they are small — they
   * apply to every chapter, so appending them later would restyle the book
   * under the reader.
   */
  /*
   * The EPUB 3 nav document, found once and used both here and below.
   *
   * `properties` is a space-separated list, so it is split and compared rather
   * than regex-tested. This lookup used to be a second regex whose word
   * boundaries had been saved as two literal backspace characters (0x08) —
   * invisible in an editor, and matching nothing — so the nav was never
   * decompressed and every EPUB 3 book without an NCX fallback opened with no
   * Chapters entry. One lookup means the two sites can never disagree again;
   * `epubNav.test.ts` pins it.
   */
  const navItem = [...manifest.values()].find((i) => i.props.split(/\s+/).includes('nav'))
  const ncxIdEarly = attr(spineNode, 'toc')
  const ncxItemEarly = ncxIdEarly
    ? manifest.get(ncxIdEarly)
    : [...manifest.values()].find((i) => /ncx/i.test(i.type))

  const firstSpine = spine.slice(0, FIRST_PAINT_SPINE_ITEMS)

  const wanted = new Set<string>()
  if (navItem) wanted.add(entryPath(opfPath, navItem.href))
  if (ncxItemEarly) wanted.add(entryPath(opfPath, ncxItemEarly.href))
  for (const item of manifest.values()) {
    if (/text\/css/i.test(item.type)) wanted.add(entryPath(opfPath, item.href))
    /*
     * Images are deliberately **not** fetched here.
     *
     * An earlier note claimed they had to be, because `registerImage` "resolves
     * an <img> against the decompressed slice". It does not: it reads `sizeOf`,
     * the central-directory listing, and never looks at a slice. Fetching them
     * here decompressed every illustration in the book before its first page
     * ([AUDIT4 A3](../../../docs/history/AUDIT4.md)). `fetchImages` reads each when the page asks.
     */
  }
  for (const href of firstSpine) wanted.add(entryPath(opfPath, href))

  // The book's own typefaces, in this same pass: the stylesheet that names
  // them is needed for the first paint, so its fonts are too.
  const fontPaths = chooseFonts([...manifest.values()], opfPath, sizeOf, obfuscated)
  for (const path of fontPaths) wanted.add(path)

  const zip = await archive.unzip([...wanted], trace)

  // ---- navigation: page numbers and chapter list ----------------------------

  /*
   * Every link in the nav or the NCX, as the full path of the file it names.
   *
   * They are written relative to the file they are in, which is not always the
   * folder the chapters are in, and a book can take its page list from one file
   * and its chapters from the other. Left as written, the viewer could only
   * match them to chapters by partial text (AUDIT7 R3).
   */
  const resolved = <T extends { href: string }>(from: string, links: T[]): T[] =>
    links.map((link) => {
      const href = unescapeUrl(link.href)
      const hash = href.indexOf('#')
      const file = hash < 0 ? href : href.slice(0, hash)
      return { ...link, href: (file ? entryPath(from, file) : from) + (hash < 0 ? '' : href.slice(hash)) }
    })

  let pageMarks: PageMark[] = []
  let toc: TocEntry[] = []
  // EPUB 3: the manifest item carrying properties="nav" (found above).
  if (navItem) {
    const navPath = entryPath(opfPath, navItem.href)
    const navDoc = textOf(zip, navPath)
    if (navDoc) {
      pageMarks = resolved(navPath, parseNavPageList(navDoc))
      toc = resolved(navPath, parseNavToc(navDoc))
    }
  }

  // EPUB 2 fallback: the NCX referenced by the spine's toc attribute.
  if (!pageMarks.length || !toc.length) {
    const ncxId = attr(spineNode, 'toc')
    const ncxItem = ncxId ? manifest.get(ncxId) : [...manifest.values()].find((i) => /ncx/i.test(i.type))
    if (ncxItem) {
      const ncxPath = entryPath(opfPath, ncxItem.href)
      const ncx = textOf(zip, ncxPath)
      if (ncx) {
        if (!pageMarks.length) pageMarks = resolved(ncxPath, parseNcxPageList(ncx))
        if (!toc.length) toc = resolved(ncxPath, parseNcxToc(ncx))
      }
    }
  }

  // Page marks grouped by the chapter they land in, so each chapter can have
  // its anchors injected while it is being processed.
  const marksByChapter = new Map<string, { label: string; fragment: string | null }[]>()
  for (const mark of pageMarks) {
    const hash = mark.href.indexOf('#')
    const path = hash < 0 ? mark.href : mark.href.slice(0, hash)
    const fragment = hash < 0 ? null : mark.href.slice(hash + 1)
    const list = marksByChapter.get(path) ?? []
    list.push({ label: mark.label, fragment })
    marksByChapter.set(path, list)
  }

  // ---- stylesheet -----------------------------------------------------------

  /*
   * Fonts become data: URIs — the only font source the viewer's CSP allows —
   * and each stylesheet's url() is resolved against that stylesheet's own path,
   * which is how the book wrote it. Encoded off the JS thread.
   */
  const fontUris = new Map<string, string>()
  for (const path of fontPaths) {
    // One face, budgeted above — never the archive.
    const face = zip[path]
    if (!face) continue
    try {
      fontUris.set(path, `data:${fontMime(path)};base64,${await toBase64OffThread(face, lane)}`)
    } catch {
      // A font that will not encode falls back to the reader's own.
    }
  }

  const cssParts: string[] = []
  for (const item of manifest.values()) {
    if (!/text\/css/i.test(item.type)) continue
    const cssPath = entryPath(opfPath, item.href)
    const css = textOf(zip, cssPath)
    if (css) cssParts.push(inlineFontUrls(css, cssPath, fontUris))
  }

  // ---- chapters -------------------------------------------------------------

  /**
   * Pictures this book needs, keyed by the token written into its markup.
   *
   * **Paths, not bytes.** The size of each comes from the ZIP's directory, so a
   * book is parsed and rendered without one picture being decompressed.
   */
  const images = new Map<string, { path: string; mime: string }>()
  /** Zip path -> token, so a repeated image is one entry. */
  const tokenByPath = new Map<string, string>()

  /**
   * Registers one picture for later fetching. Returns the attributes that mark
   * its place, 'large' for one too large to show, or null if the book does not
   * have it.
   */
  const registerImage = (path: string): string | null => {
    const size = sizeOf.get(path)
    if (size === undefined) return null
    if (size > MAX_IMAGE_BYTES) return 'large'

    let token = tokenByPath.get(path)
    if (!token) {
      token = `sr-img-${images.size}`
      images.set(token, { path, mime: mimeForImage(path) })
      tokenByPath.set(path, token)
    }
    return pictureAttributes(archive, path, token, size)
  }

  const chapters: string[] = []
  let charCount = 0

  /**
   * Turns one spine item into an assembled `.sr-chapter` block.
   *
   * Extracted so **both phases run the same code**. Phase 1 calls it for the
   * opening items and phase 2 for the rest, and the alternative — two loops
   * that have to stay in step on sanitising, image registration and anchor
   * injection — is precisely the duplicated-decision shape
   * [AUDIT §7](../../docs/history/AUDIT.md) named as a class of fault.
   *
   * Returns null for an entry that is not present in the archive slice it was
   * given, which is the normal way phase 1 skips a chapter it did not fetch.
   */
  const assembleChapter = (
    href: string,
    slice: Record<string, Uint8Array>,
  ): { html: string; chars: number } | null => {
    const chapterPath = entryPath(opfPath, href)
    const raw = textOf(slice, chapterPath)
    if (!raw) return null

    let body = bodyOf(raw) ?? raw

    /*
     * Sanitise before anything else touches the chapter.
     *
     * The viewer sanitises too, and its DOM-based pass is the stronger one —
     * but it runs inside the WebView, after this markup has crossed the bridge.
     * An EPUB is a file from an arbitrary source, so the executable parts come
     * out here, on the native side, first. Done before image inlining so the
     * data: URIs generated below are never themselves re-inspected.
     */
    body = sanitizeHtml(body)

    /*
     * Rewrite image sources to tokens; drop ones the book does not have rather
     * than leaving a broken icon. One that is too large says so in its place
     * (AUDIT7 R2): it used to go without a word, and the reader could not tell.
     *
     * Runs after sanitising, so an <img> a hostile book tried to smuggle past
     * the sanitiser is already gone and is never registered.
     *
     * The token goes in `data-sr-img` rather than `src`, and `src` is removed
     * outright. An `src` the browser cannot resolve would fire a network
     * request for a relative path — harmless here, since the viewer has no
     * network, but it also logs errors and leaves a broken-image icon until the
     * bytes land. With no `src` at all the element is simply empty until the
     * viewer fills it in.
     */
    body = body.replace(/<img\b[^>]*>/gi, (tag) => {
      const src = tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1]
      if (!src) return ''
      if (/^(https?:|data:)/i.test(src)) return ''

      const place = registerImage(entryPath(chapterPath, unescapeUrl(src)))
      if (!place) return ''
      if (place === 'large') return TOO_LARGE

      return tag.replace(/\bsrc\s*=\s*["'][^"']+["']/i, place)
    })

    /*
     * The same for SVG `<image>` — the usual way an EPUB draws its cover:
     * `<svg viewBox="…"><image xlink:href="cover.jpg"/></svg>`, scaled to fit.
     *
     * Only `<img>` used to be rewritten, so a cover's href stayed a relative
     * path the viewer can never load (its CSP fetches nothing) and the first
     * page of many books was blank. The href becomes a token, filled with a
     * blob: URL by the viewer exactly as an `<img>` is. A `data:` image is
     * already loadable and is left alone; a remote one is dropped.
     */
    let tooLarge = false
    body = body.replace(/<image\b[^>]*>/gi, (tag) => {
      const href = tag.match(/\s(?:xlink:)?href\s*=\s*["']([^"']+)["']/i)?.[1]
      if (!href) return tag
      if (/^data:/i.test(href)) return tag
      if (/^https?:/i.test(href)) return ''

      const place = registerImage(entryPath(chapterPath, unescapeUrl(href)))
      if (place === 'large') tooLarge = true
      if (!place || place === 'large') return ''

      return tag
        .replace(/\s(?:xlink:)?href\s*=\s*["'][^"']+["']/gi, '')
        .replace(/^<image\b/i, `<image ${place}`)
    })
    // A notice is text, which has no place inside a drawing.
    if (tooLarge) body = TOO_LARGE + body

    body = injectPageAnchors(body, marksByChapter.get(chapterPath))

    // A fixed-layout page keeps its designed size; see `fixedHrefs`.
    const size = fixedHrefs.has(href) ? (viewportOf(raw) ?? bookViewport ?? svgSizeOf(body)) : null
    if (size) {
      // The page's own <body> class carries its styling in the book's CSS.
      const bodyClass = bodyClassOf(raw)
      return {
        html:
          `<div class="sr-chapter sr-page sr-fxl" data-src="${escapeAttr(chapterPath)}" data-fxl-w="${size.w}" data-fxl-h="${size.h}">` +
          `<div class="sr-fxl-inner${bodyClass ? ` ${bodyClass}` : ''}">${body}</div></div>`,
        chars: visibleTextLength(body),
      }
    }

    // The chapter's own path becomes its id, so TOC links can find it.
    return {
      html: `<div class="sr-chapter" data-src="${escapeAttr(chapterPath)}">${body}</div>`,
      chars: visibleTextLength(body),
    }
  }

  for (const href of firstSpine) {
    const built = assembleChapter(href, zip)
    if (!built) continue
    chapters.push(built.html)
    charCount += built.chars
  }

  if (!chapters.length) throw new Error('EPUB chapters could not be read')

  /*
   * The stylesheet travels on its own, not as a `<style>` in the markup.
   *
   * It used to be prepended to the first chapter as a style element, and the
   * viewer's sanitiser removes every style element — so no book's stylesheet
   * ever applied. The viewer now installs `css` as a stylesheet of its own.
   */
  /*
   * A fixed-layout book's stylesheet positions things on its pages, so it is
   * kept as designed (sizes, positions, colours), scoped to the page boxes.
   * See `NormalizeOptions.fixedLayout`.
   */
  const css = cssParts.length
    ? normalizeBookCss(
        cssParts.join('\n'),
        fixedLayout ? { fixedLayout: true, overrideColours: false, scope: '#paper .sr-fxl-inner' } : {},
      )
    : ''

  /*
   * ---- phase 2, deferred ----------------------------------------------------
   *
   * Built as a thunk and **not run here**. The caller renders the first paint,
   * and the renderer calls this once the viewer reports it is on screen — so
   * the reader sees page one after phase 1 rather than after the whole book.
   *
   * One targeted unzip for the remaining spine, so entries phase 1 already read
   * are neither fetched nor copied across the worklet boundary a second time.
   */
  const restSpine = spine.slice(FIRST_PAINT_SPINE_ITEMS)

  /*
   * Phase 2 runs **at most once** per parse.
   *
   * The thunk lives in the cached `Prepared`, so every renderer mounted from
   * that cache drains it: a reopen, a remounted neighbour. It appends to the
   * shared `chapters` array, so running it twice delivered the rest of the book
   * twice and doubled the page count ([AUDIT4 B2](../../../docs/history/AUDIT4.md)). A
   * failure clears the memo so a later mount can retry.
   */
  let restDone: Promise<{ rest: string[]; totalPages: number }> | null = null

  const loadRest = (): Promise<{ rest: string[]; totalPages: number }> => {
    if (!restDone) {
      restDone = assembleRest().then(
        (result) => {
          archive.release()
          return result
        },
        (err: unknown) => {
          restDone = null
          throw err
        },
      )
    }
    return restDone
  }

  const assembleRest = async (): Promise<{ rest: string[]; totalPages: number }> => {
    /*
     * Local, not the shared `chapters` array.
     *
     * Phase 2 used to append to `chapters`, which lives as long as the thunk —
     * so the book's assembled text was held twice once batched (the chapters
     * and the batches made from them) for as long as the cache kept the entry,
     * and a second run appended it all again ([AUDIT4 A4, B2](../../../docs/history/AUDIT4.md)).
     * Built here, the chapters are garbage the moment the batches exist.
     */
    const restChapters: string[] = []
    let restChars = 0

    if (restSpine.length) {
      const restPaths = restSpine.map((href) => entryPath(opfPath, href))
      const restZip = await archive.unzip(restPaths)
      for (const href of restSpine) {
        const built = assembleChapter(href, restZip)
        if (!built) continue
        restChapters.push(built.html)
        restChars += built.chars
      }
    }

    /*
     * Split for progressive delivery.
     *
     * Chapters are packed by accumulated size rather than count, and a chapter
     * is never split: `.sr-chapter` boundaries are what the TOC resolves
     * against (`seekToHref` matches on `data-src`), so a half-delivered chapter
     * would mean a chapter link that lands nowhere.
     *
     * Only phase 2's chapters are packed — the first paint already went out
     * with `html`.
     */
    const batches: string[] = []
    let batchChars = 0
    let batch: string[] = []

    for (const chapter of restChapters) {
      batch.push(chapter)
      batchChars += chapter.length
      if (batchChars >= BATCH_CHARS) {
        batches.push(batch.join('\n'))
        batch = []
        batchChars = 0
      }
    }
    if (batch.length) batches.push(batch.join('\n'))

    return {
      rest: batches,
      // Exact now that every chapter has been counted. The publisher's own
      // page list still wins where the book declares one.
      totalPages: fixedLayout ? spine.length : pageMarks.length || pagesFromChars(charCount + restChars, CHARS_PER_PAGE),
    }
  }

  /*
   * Whether there may be pictures, which is not the same as whether phase 1 found
   * any: phase 2's chapters register their own. A book whose illustrations start
   * in chapter 4 once had no way to load them ([AUDIT4 B3](../../../docs/history/AUDIT4.md)).
   */
  const mayHaveImages =
    images.size > 0 || (restSpine.length > 0 && [...manifest.values()].some((i) => /^image\//i.test(i.type)))

  /*
   * Reads `images` when called, not now, so it knows phase 2's as well. The
   * viewer only asks for tokens it has seen in the text, which that phase wrote.
   */
  const fetchImages = async (tokens: string[]): Promise<EpubImage[]> => {
    const wanted = tokens.flatMap((token) => {
      const image = images.get(token)
      return image ? [{ token, ...image }] : []
    })
    const files = await archive.unzip(wanted.map((i) => i.path))
    return wanted.flatMap(({ token, mime, path }) => (files[path] ? [{ token, mime, bytes: files[path] }] : []))
  }

  // Nothing deferred: phase 1 was the whole book.
  const deferred = restSpine.length > 0 || mayHaveImages
  if (!deferred) archive.release()

  /*
   * The two-tier page count, with the second tier now provisional.
   *
   * Tier 1 is unchanged and still exact on the first frame: the publisher's
   * `page-list` lives in the nav or the NCX, both of which phase 1 decompresses.
   *
   * Tier 2 cannot be exact yet — phase 2 has not run, so most of the book's
   * text has not been counted. The estimate comes from the *uncompressed byte
   * sizes* in the ZIP central directory instead, which phase 1 has for free.
   * That keeps the invariant that matters: the number is a function of the
   * book's own content, never of layout, so rotating the phone still cannot
   * change it ([DETAIL.md §5.2](../../DETAIL.md)). `loadRest` replaces it with
   * the exact figure a moment later.
   */
  const spinePaths = spine.map((href) => entryPath(opfPath, href))
  // A fixed-layout book's pages are its spine items, exactly.
  const totalPages = fixedLayout
    ? spine.length
    : pageMarks.length || provisionalPageCount(spinePaths, sizeOf)

  return {
    // Phase 1's chapters only. Phase 2 builds its own and never touches these.
    html: chapters.join('\n'),
    css,
    title,
    toc,
    totalPages,
    hasRealPages: pageMarks.length > 0 || fixedLayout,
    fixedLayout,
    // Phase 1 delivers everything it assembled; the remainder arrives through
    // `loadRest`.
    rest: [],
    fetchImages: mayHaveImages ? fetchImages : undefined,
    loadRest: restSpine.length ? loadRest : undefined,
    // Zero when the book is read from disk, which is nearly always.
    retainedBytes: deferred ? archive.jsBytes : 0,
  }
}

/**
 * Injects invisible markers at the publisher's page boundaries.
 *
 * The viewer reports the last marker scrolled past, which is how a print page
 * number can be shown for reflowable text — the same approach the W3C locators
 * note describes.
 */
function injectPageAnchors(
  body: string,
  marks: { label: string; fragment: string | null }[] | undefined,
): string {
  if (!marks?.length) return body

  /*
   * One pass over the tags, not one search per mark: a long chapter can hold a
   * few hundred page marks, and each search started again from its first line.
   */
  const at = new Map<string, number>()
  for (const { tag, at: start } of startTags(body, '[a-z][a-z0-9]*')) {
    const id = /\sid\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1]
    if (id && !at.has(id)) at.set(id, start)
  }

  // A mark with no id, or one the chapter does not have, is the chapter's start.
  let out = ''
  let done = 0
  const placed = marks
    .map((mark) => ({ label: mark.label, at: (mark.fragment && at.get(mark.fragment)) || 0 }))
    .sort((a, b) => a.at - b.at)
  for (const mark of placed) {
    out += body.slice(done, mark.at) + `<span class="sr-pb" data-page="${escapeAttr(mark.label)}"></span>`
    done = mark.at
  }
  return out + body.slice(done)
}

/** Shown where a picture over `MAX_IMAGE_BYTES` would be. A span: it can be inside a paragraph. */
const TOO_LARGE = '<span class="sr-missing">This picture is too large to show</span>'

/** An `&` in a URL is written `&amp;` in HTML, and is a plain `&` in a file name. */
function unescapeUrl(url: string): string {
  return url.replace(/&amp;/g, '&')
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
}
