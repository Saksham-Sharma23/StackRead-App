import { File } from 'expo-file-system'
import { strFromU8 } from 'fflate'

import type { FileEntry } from '../../types'
import { LIBRARY_DIR } from '../../storage/paths'
import { formatBytes, isMonospace, MAX_PREPARE_BYTES } from '../../storage/formats'
import { loadEpubAsHtml } from './epub'
import { mimeForImage } from './bytes'
import { markdownToHtml } from './markdown'
// Images are carried as raw bytes and encoded once, lazily, as they are
// delivered to the viewer. The one base64 step here is for text the viewer
// has to decode itself (`Prepared.encoding`).
import { openArchive, toBase64OffThread, type ArchiveHandle, type OffloadLane } from './offload'
import {
  charCount,
  decodeUtf16,
  decodeWindows1252,
  detectEncoding,
  looksMisdecoded,
} from './textEncoding'
import { beginPrepare, now, type PrepareTrace } from '../../ui/perf'
import { sanitizeHtml } from './sanitize'
import { SHEET_LIMITS, buildWorkbookHtml, readSheet, type SheetInput } from './sheetGrid'
import {
  CHARS_PER_PAGE,
  CHARS_PER_PAGE_DOCX,
  pagesFromChars,
  visibleTextLength,
  type TocEntry,
} from './pagination'

/**
 * Turns a file into something the WebView viewer can display.
 *
 * Every format the desktop app rendered as HTML converges here. Adding a new
 * one means writing a function in this file — no native module, no new renderer
 * component, no change to the pager. That is the whole point of the WebView
 * host.
 */

export interface Prepared {
  /**
   * How the viewer should treat `content`.
   *
   * Markdown arrives as `html`: it is rendered here, by `markdown.ts`, so its
   * output is sanitised by both passes ([AUDIT5 A2](../../../AUDIT5.md)).
   */
  format: 'html' | 'epub' | 'text'
  content: string
  /**
   * Set when `content` is not text but the file's bytes in base64, for the
   * viewer to decode with this WHATWG encoding label.
   *
   * Plain text only. Hermes cannot decode the legacy encodings (GBK,
   * Shift-JIS, Windows-1251…), and Chromium's `TextDecoder` can decode all of
   * them, so a `.txt` in one of them is decoded on the page
   * ([AUDIT5 A4](../../../AUDIT5.md)). `totalPages` is still counted from the
   * characters here, by `charCount`, never from layout.
   */
  encoding?: string
  /** Plain text that keeps a monospace face: logs, whose columns need it. */
  mono?: boolean
  /**
   * How the viewer should measure and present it.
   *
   *  - `paper` — reflowable text laid out as A4-proportioned sheets.
   *  - `items` — genuinely discrete pages (comic images), counted exactly.
   *  - `flow`  — a grid or listing where a page count would be meaningless.
   */
  mode: 'paper' | 'items' | 'flow'
  /**
   * Page count derived from the **content**, never from how it renders.
   *
   * Zero means "no meaningful page count" (a spreadsheet grid); the viewer then
   * hides the page indicator.
   */
  totalPages: number
  /** Chapter list, for formats that carry one. */
  toc?: TocEntry[]
  /**
   * The document's own stylesheet, already normalised (`bookCss.ts`), with
   * any fonts inlined as `data:` URIs. EPUB only today.
   *
   * Carried beside `content` rather than inside it: the viewer's sanitiser
   * removes `<style>` elements from content, and installs this as a stylesheet
   * of its own instead.
   */
  css?: string
  /**
   * Content held back from the first paint, delivered afterwards.
   *
   * A long EPUB is seconds of string assembly and its HTML is megabytes, so
   * pushing all of it before anything renders means staring at a spinner for
   * the whole parse. `content` therefore carries only enough to fill the first
   * screens; these chunks are appended once the viewer reports `ready`.
   *
   * Undefined for every format that has nothing to defer — a text file or a
   * spreadsheet is already whole.
   *
   * **`totalPages` is unaffected by this split.** It is computed from the
   * entire book's extracted text during parsing, before any of it renders, so
   * it cannot become a function of how much has arrived yet. That property is
   * the whole point of deriving pages from content rather than layout, and a
   * streaming loader is exactly where it would be easy to break.
   */
  rest?: string[]
  /**
   * Content still to be assembled, deferred until the first paint is on screen.
   *
   * EPUB only. Calling it returns the remaining batches **and the exact page
   * count**, which replaces the provisional one carried in `totalPages`.
   *
   * Not serialisable, and `diskCache` declines any entry carrying one — a
   * persisted thunk would be a document that could never finish loading.
   */
  loadRest?: () => Promise<{ rest: string[]; totalPages: number }>
  /**
   * Decompresses the images `images` refers to, when the renderer wants them.
   *
   * Absent for a document whose images were produced eagerly rather than
   * referenced — the comic and archive paths still do that today.
   */
  loadImages?: () => Promise<PreparedImage[]>
  /**
   * Opens a pass over the document's images that fetches a few at a time.
   *
   * Comics only. `loadImages` returns everything at once, which suits an
   * EPUB's budgeted illustrations, but a comic is nothing but images: fetching
   * them all would put the whole book in memory at once. That is why comic
   * pages used to be cut to a 24 MB budget, dropping pages without a word
   * ([AUDIT5 A1](../../../AUDIT5.md)). A stream holds one batch at a time, so
   * every page can be shown.
   *
   * Each call starts a fresh pass from the first page, so a cached document can
   * be delivered again. Not serialisable; `diskCache` declines it like
   * `loadImages`.
   */
  streamImages?: () => ImageStream
  /**
   * Images the markup references by token, delivered separately.
   *
   * Kept out of the HTML on purpose. Embedded as `data:` URIs they cost ~4/3 of
   * their bytes as string, held in the prepared-document cache, concatenated
   * into one document and duplicated again across the bridge — roughly triple
   * the underlying size, which is what made a heavily illustrated EPUB exhaust
   * memory. Streamed as binary and turned into `blob:` URLs in the viewer, the
   * browser holds them once and decodes them lazily.
   *
   * Undefined for formats with no images to defer.
   */
  images?: PreparedImage[]
  /**
   * Images referenced but not yet fetched, paired with `loadImages`.
   *
   * Separate from `images` on purpose: the two are not interchangeable and a
   * single field holding either would let a consumer read `bytes` off something
   * that has none.
   */
  imageRefs?: PreparedImageRef[]
  /**
   * Bytes the deferred thunks keep alive on the JS side, beyond what the fields
   * above hold.
   *
   * EPUB only, and normally zero: its archive is parked on the worker runtime,
   * where the thunks reach it by key. It is the whole file when the worker path
   * was unavailable and the archive stayed in JS. `prepareCache` charges it to
   * the entry, so a book held through its closures is budgeted like one held
   * through its content ([AUDIT4 A4](../../../AUDIT4.md)).
   */
  retainedBytes?: number
}

/** A pass over a document's images; see `Prepared.streamImages`. */
export interface ImageStream {
  /** The next few images, or null once every one has been fetched. */
  next(): Promise<PreparedImage[] | null>
}

export interface PreparedImage {
  /** Matches a `data-sr-img` attribute in the markup. */
  token: string
  mime: string
  bytes: Uint8Array
}

/**
 * An image the markup refers to whose bytes have not been fetched yet.
 *
 * The EPUB path produces these instead of `PreparedImage`, so a book can be
 * parsed and cached without its illustrations being decompressed, crossing the
 * worklet boundary, or occupying the prepared-document cache. `loadImages`
 * turns them into the real thing at delivery time.
 */
export interface PreparedImageRef {
  token: string
  mime: string
}

/*
 * The whole-file ceiling now lives in `storage/formats` as `MAX_PREPARE_BYTES`,
 * per format, and is enforced at the top of `prepareFile` before any read.
 *
 * It was a single 6MB constant here, checked only in the plain-text branch, so
 * the four formats that actually needed it — DOCX, XLSX, CBZ, ZIP — had no
 * limit at all. Moving it next to the format table is what makes "every format
 * has a ceiling" checkable by looking at one place.
 */

const MAX_INLINE_IMAGE_BYTES = 2_000_000

/**
 * Total image budget for one document.
 *
 * Matches the EPUB budget in `epub.ts` and exists for the same reason: a
 * per-image cap alone lets forty individually-reasonable pages add up to
 * something that exhausts memory.
 *
 * Measured in raw bytes now that images are streamed as binary rather than
 * embedded as base64 — the old accounting had to charge ~4/3 per image to
 * reflect the string cost, and then that string was duplicated across the
 * bridge on top.
 */
const MAX_TOTAL_IMAGE_BYTES = 24_000_000

/*
 * Comic limits. These are not the two above, which still bound the image
 * previews in an archive listing.
 *
 * A comic used to share them: pages over 2 MB were skipped and everything past
 * 24 MB dropped, with the page count shortened to match, so a 40 MB CBZ opened
 * with a third of its pages gone and nothing said ([AUDIT5 A1](../../../AUDIT5.md)).
 * Those budgets existed because every chosen page was decompressed into
 * memory at open. Pages are now fetched a few at a time as they are delivered
 * (`Prepared.streamImages`), so memory holds a batch, not the book, and the
 * limits below are only a guard against a hostile archive. No real comic
 * reaches them: `MAX_PREPARE_BYTES` caps the file at 40 MB, and page images
 * barely compress, so declared sizes add up to about the file size.
 */

/**
 * Largest single comic page, by declared size.
 *
 * Real pages are 0.5–6 MB. Past this, decoding the page could take the WebView
 * down: a 10 MB JPEG is already a bitmap of hundreds of megabytes.
 */
const MAX_COMIC_PAGE_BYTES = 10_000_000

/**
 * Declared size of every comic page together.
 *
 * A crafted archive can declare gigabytes inside a 40 MB file. `zipRead`
 * refuses an entry that inflates past its declared size, so this total is the
 * ceiling on what one comic can put into the viewer.
 */
const MAX_COMIC_TOTAL_BYTES = 96_000_000

/**
 * Pages per fetch from the archive.
 *
 * Each fetch is one crossing to the worker. Three amortises that crossing
 * while holding at most three pages, typically a few megabytes, in JS at once.
 */
const COMIC_PAGES_PER_FETCH = 3

/** Largest text entry an archive listing previews inline. */
const MAX_TEXT_PREVIEW_BYTES = 120_000

/**
 * Total text an archive listing previews.
 *
 * Without it the per-file cap bounds nothing: an archive of ten thousand small
 * source files would be decompressed in full to build one listing.
 */
const MAX_TOTAL_TEXT_PREVIEW_BYTES = 4_000_000

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  )
}

const IMAGE_RE = /\.(png|jpe?g|gif|webp|avif|bmp)$/i
const TEXT_RE = /\.(txt|md|markdown|log|json|xml|csv|tsv|html?|js|ts|css)$/i

/** Natural sort, so page2 precedes page10. */
function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
}

/** Lets touches and frames through between long synchronous steps. */
function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * Spreadsheets -> a real grid: column letters across the top, row numbers down
 * the left, both pinned while scrolling either axis. The grid itself is built
 * by `sheetGrid.ts`, which also bounds it — see there for the limits and why.
 *
 * Built by hand rather than with `XLSX.utils.sheet_to_html`, which emits no
 * `<thead>` for the sticky header to attach to and no row/column headers at all.
 *
 * Cells are read with `cellDates` and converted with `raw: false`, which is what
 * makes a date show as `15/01/2024` rather than the underlying Excel serial
 * number `45306`. Reading raw values was a real data-correctness bug.
 *
 * ## Still on the JS thread
 *
 * SheetJS is a large library that cannot run on a worklet runtime, so parsing
 * stays here. `sheetRows` is what keeps that bounded: the parser stops reading
 * cells past the row limit instead of materialising every row of a 40 MB file,
 * and the work yields between sheets so one big workbook is not one long freeze.
 */
async function prepareSheet(bytes: Uint8Array): Promise<Prepared> {
  /*
   * Imported lazily, for exactly the reason `prepareDocx` imports mammoth
   * lazily — and this was a static import for far too long while that one sat
   * ten lines below it, correct and explained.
   *
   * SheetJS resolves to `xlsx.js`, which is ~975KB of JavaScript. Expo SDK 57's
   * Metro config sets `inlineRequires: false`
   * (`@expo/metro-config/build/ExpoMetroConfig.js`), so there is no lazy-require
   * rescue: a static import here is evaluated during app startup, before the
   * splash can hide, on every cold launch — for every user, whether or not they
   * own a single spreadsheet.
   */
  const XLSX = await import('xlsx')

  // One row past the limit, so `sheetGrid` can tell "exactly the limit" from
  // "more than it" without a total the parser never counted.
  const wb = XLSX.read(bytes, { type: 'array', cellDates: true, sheetRows: SHEET_LIMITS.rows + 1 })
  await yieldToUi()

  const sheets: SheetInput[] = []
  for (const name of wb.SheetNames) {
    const sheet = wb.Sheets[name]
    if (!sheet) continue
    // Bounded to the column limit — see `readSheet` for the two SheetJS traps.
    const read = readSheet(XLSX.utils, name, sheet)
    if (read) sheets.push(read)
    await yieldToUi()
  }

  if (!sheets.length) throw new Error('This workbook has no readable sheets')

  // `flow`: a grid has no pages, so the reader hides the page indicator and
  // navigation happens through the tabs instead.
  return {
    format: 'html',
    content: buildWorkbookHtml(sheets).content,
    mode: 'flow',
    totalPages: 0,
  }
}

/**
 * DOCX -> HTML, via mammoth's browser build.
 *
 * ## Why `Buffer` is installed here
 *
 * `mammoth.browser.js` is a pre-built browserify bundle that calls
 * `Buffer.from` in a dozen places **without guarding for its existence** — it
 * assumes the browserify shim normally linked in at build time. Hermes has no
 * `Buffer` global and React Native does not polyfill one, so any code path
 * reaching those calls would throw `Property 'Buffer' doesn't exist`.
 *
 * **Precautionary, not a confirmed fix.** Attempting to reproduce it under Node
 * with the global deleted still converted successfully — JSZip, which does the
 * unzipping, has its own typed-array fallbacks and may avoid the `Buffer` paths
 * for the documents tried. So this guards a hazard that is real in the source
 * but was not observed end to end; a DOCX with an embedded image or an unusual
 * encoding is the likely trigger if it ever does fire.
 *
 * It costs nothing when unnecessary: the check is one `typeof`, and the
 * polyfill is a pure-JS package loaded only inside this lazily-imported
 * function, so a session that never opens a DOCX never loads it. Assigned to
 * `globalThis` because mammoth reads the global directly and offers no
 * injection point, and only when genuinely absent so a future runtime that
 * provides one wins.
 */
/**
 * Whether bytes start with the OLE2 compound-file signature.
 *
 * A .docx or .xlsx is a zip. Office encrypts a protected one by wrapping it in
 * a compound file instead (MS-OFFCRYPTO), so a .docx that starts with this is
 * protected, or is an old binary .doc that was renamed.
 */
function isCompoundFile(bytes: Uint8Array): boolean {
  const magic = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
  return bytes.length >= magic.length && magic.every((b, i) => bytes[i] === b)
}

/** Shown for protected Office files, which, unlike PDFs, cannot be unlocked yet (AUDIT5 A16). */
const PROTECTED_OFFICE =
  'StackRead can open password-protected PDFs, but not protected Word or Excel files yet. ' +
  'Remove the password in Word or Excel, or save a copy as PDF, and add that instead.'

async function prepareDocx(bytes: Uint8Array): Promise<Prepared> {
  // Otherwise mammoth reports a zip error ("end of central directory") that
  // says nothing about why.
  if (isCompoundFile(bytes)) {
    throw new Error(`This Word document is password-protected, or is an older .doc file. ${PROTECTED_OFFICE}`)
  }
  if (typeof (globalThis as { Buffer?: unknown }).Buffer === 'undefined') {
    const { Buffer } = await import('buffer')
    ;(globalThis as { Buffer?: unknown }).Buffer = Buffer
  }

  // Imported lazily: mammoth is heavy and most sessions never open a DOCX.
  // Must come *after* the polyfill above — the bundle touches `Buffer` while
  // it initialises, not only when converting.
  const mammoth = await import('mammoth/mammoth.browser')

  // Copy into a plain ArrayBuffer — mammoth rejects a Uint8Array view.
  const buf = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer

  const result = await mammoth.convertToHtml({ arrayBuffer: buf })
  if (!result.value.trim()) throw new Error('This document appears to be empty')

  // mammoth's output is derived from an untrusted document, so it is treated as
  // untrusted itself. See sanitize.ts for why this happens here and not only in
  // the viewer.
  const html = sanitizeHtml(result.value)

  // A Word page holds roughly 300 words at standard formatting — noticeably
  // more text than a paperback page, hence its own divisor.
  return {
    format: 'html',
    content: html,
    mode: 'paper',
    totalPages: pagesFromChars(visibleTextLength(html), CHARS_PER_PAGE_DOCX),
  }
}

/** CBZ -> a vertical stack of page images, naturally sorted. */
async function prepareComic(
  load: () => Promise<Uint8Array>,
  lane: OffloadLane,
  trace?: PrepareTrace,
): Promise<Prepared> {
  /*
   * List the pages and budget them from the central directory; decompress
   * nothing yet.
   *
   * This used to unzip the whole archive and apply the budgets afterwards — so
   * a 40MB archive within `MAX_PREPARE_BYTES` that declared gigabytes of
   * content was fully expanded before anything said no
   * ([AUDIT4 A11](../../../AUDIT4.md)). The central directory gives every
   * page's size for free, so the limits apply before a byte is inflated, and
   * whatever is not a page (credits, `ComicInfo.xml`, a stray PDF) is never
   * touched. `zipRead` also refuses an entry that inflates past its declared
   * size, so a lying directory cannot smuggle more through.
   *
   * `load` reads the file from disk rather than closing over bytes already
   * read: the stream keeps the handle, and a handle reloads through `load`
   * when the worker has evicted the archive. Closing over the bytes would keep
   * the whole file alive in JS for as long as the document is cached.
   */
  const archive = await openArchive(load, lane, trace)
  try {
    return comicFromArchive(archive)
  } catch (err) {
    archive.release()
    throw err
  }
}

function comicFromArchive(archive: ArchiveHandle): Prepared {
  const sizes = new Map(archive.entries.map((e) => [e.name, e.originalSize]))
  const pages = archive.entries
    .map((e) => e.name)
    .filter((p) => IMAGE_RE.test(p) && !p.startsWith('__MACOSX'))
    .sort(naturalCompare)

  if (!pages.length) throw new Error('No pages found in this comic')

  const shown: { path: string; token: string; mime: string }[] = []
  const markup: string[] = []
  let budget = 0
  pages.forEach((p, n) => {
    const size = sizes.get(p) ?? 0
    if (size > MAX_COMIC_PAGE_BYTES || budget + size > MAX_COMIC_TOTAL_BYTES) {
      // Keeps its place and its number, and says why it is empty.
      markup.push(`<div class="sr-missing">Page ${n + 1} is too large to show</div>`)
      return
    }
    budget += size
    const token = `sr-img-${shown.length}`
    shown.push({ path: p, token, mime: mimeForImage(p) })
    markup.push(`<img data-sr-img="${token}" alt="">`)
  })

  if (!shown.length) {
    archive.release()
    throw new Error('Comic pages were too large to display')
  }

  /*
   * The archive is released once a pass has fetched every page, as the EPUB
   * thunks do. A later pass, after a reopen or a WebView restart, still
   * works: the handle re-parks the archive from disk.
   */
  let released = false
  const streamImages = (): ImageStream => {
    let cursor = 0
    return {
      async next() {
        if (cursor >= shown.length) return null
        const batch = shown.slice(cursor, cursor + COMIC_PAGES_PER_FETCH)
        cursor += batch.length
        const files = await archive.unzip(batch.map((b) => b.path))
        const out: PreparedImage[] = []
        for (const b of batch) {
          const bytes = files[b.path]
          // A page that would not decompress stays empty, as a failed decode does.
          if (bytes) out.push({ token: b.token, mime: b.mime, bytes })
        }
        if (cursor >= shown.length && !released) {
          released = true
          archive.release()
        }
        return out
      },
    }
  }

  // `items`: a comic's pages are genuinely discrete, so they are counted
  // exactly rather than estimated. Every page counts, shown or not.
  return {
    format: 'html',
    content: `<div class="sr-comic">${markup.join('\n')}</div>`,
    mode: 'items',
    totalPages: pages.length,
    streamImages,
    // Zero while the archive is parked on the worker; the whole file when it
    // fell back to the JS thread. Charged by `prepareCache`, as for an EPUB.
    retainedBytes: archive.jsBytes || undefined,
  }
}

/**
 * ZIP -> a browsable listing with inline previews of small text and images.
 *
 * The desktop app showed a two-pane entry list; on a phone a single scrolling
 * list with previews reads better than a split view.
 */
async function prepareArchive(
  bytes: Uint8Array,
  lane: OffloadLane,
  trace?: PrepareTrace,
): Promise<Prepared> {
  // Listed, budgeted, then targeted — see `prepareComic` for why
  // ([AUDIT4 A11](../../../AUDIT4.md)).
  const archive = await openArchive(async () => bytes, lane, trace)
  try {
    return await listingFromArchive(archive, trace)
  } finally {
    archive.release()
  }
}

async function listingFromArchive(archive: ArchiveHandle, trace?: PrepareTrace): Promise<Prepared> {
  const sizes = new Map(archive.entries.map((e) => [e.name, e.originalSize]))
  const names = archive.entries
    .map((e) => e.name)
    .filter((p) => !p.endsWith('/') && !p.startsWith('__MACOSX'))
    .sort(naturalCompare)

  if (!names.length) throw new Error('This archive is empty')

  /*
   * Which entries get a preview, decided from declared sizes alone.
   *
   * Images within the per-image cap until the image budget runs out; small
   * text files until the text budget does. Everything else is a row with a
   * name and a size and is never decompressed. The text budget is new: one
   * 120KB file is nothing, but ten thousand of them is the whole archive again.
   */
  const previewImages = new Set<string>()
  const previewText = new Set<string>()
  let imageBudget = 0
  let textBudget = 0
  for (const p of names) {
    const size = sizes.get(p) ?? 0
    if (IMAGE_RE.test(p)) {
      if (size <= MAX_INLINE_IMAGE_BYTES && imageBudget + size <= MAX_TOTAL_IMAGE_BYTES) {
        imageBudget += size
        previewImages.add(p)
      }
    } else if (TEXT_RE.test(p) && size <= MAX_TEXT_PREVIEW_BYTES) {
      if (textBudget + size <= MAX_TOTAL_TEXT_PREVIEW_BYTES) {
        textBudget += size
        previewText.add(p)
      }
    }
  }

  const zip = await archive.unzip([...previewImages, ...previewText], trace)

  const rows: string[] = []
  const images: PreparedImage[] = []

  for (const p of names) {
    const entry = zip[p]
    const size = sizes.get(p) ?? 0
    const head = `<h3>${escapeHtml(p)}</h3><p><code>${formatBytes(size)}</code></p>`

    if (entry && previewImages.has(p)) {
      // Streamed as bytes like every other image path; past the budget an entry
      // still gets its row, just without a preview.
      const token = `sr-img-${images.length}`
      images.push({ token, mime: mimeForImage(p), bytes: entry })
      rows.push(`<div class="sr-chapter">${head}<img data-sr-img="${token}" alt=""></div>`)
      continue
    }
    /*
     * `escapeHtml` is load-bearing here, not cosmetic. Do not replace it with a
     * sanitiser.
     *
     * `TEXT_RE` matches `.html`, `.js`, `.ts` and `.css`, and this branch
     * inlines the entry's *bytes* into the document. A ZIP containing an
     * `index.html` with a `<script>` in it is an ordinary archive, not an
     * attack — and the viewer would run that script if the markup reached it as
     * markup.
     *
     * Escaping is correct precisely because the intent here is a *listing*: the
     * user is being shown what the archive contains, so every byte must render
     * as the literal text it is. A sanitiser has the opposite goal — it keeps
     * markup working and removes what it believes is dangerous — which would
     * both execute the safe-looking parts and silently misreport the file's
     * contents. `IMAGE_RE`'s exclusion of SVG in `bytes.ts` is the same
     * decision made for the same reason.
     *
     * Pinned by `archiveText.test.ts`.
     */
    if (entry && previewText.has(p)) {
      rows.push(
        `<div class="sr-chapter">${head}<pre><code>${escapeHtml(strFromU8(entry))}</code></pre></div>`,
      )
      continue
    }
    rows.push(`<div class="sr-chapter">${head}</div>`)
  }

  const content = `<h1>${names.length} item${names.length === 1 ? '' : 's'}</h1>${rows.join('\n')}`
  return {
    format: 'html',
    content,
    mode: 'paper',
    totalPages: pagesFromChars(visibleTextLength(content)),
    images: images.length ? images : undefined,
  }
}

export async function prepareFile(
  entry: FileEntry,
  /**
   * Which worklet runtime does the byte-level work.
   *
   * Defaults to the user's lane, so an ordinary open is never queued behind a
   * speculative parse. `prefetch.ts` passes 'prefetch' explicitly — that
   * separation is the whole point of having two runtimes.
   */
  lane: OffloadLane = 'user',
): Promise<Prepared> {
  const target = new File(LIBRARY_DIR, entry.storedName)
  if (!target.exists) throw new Error('This file is missing from the library')

  /*
   * Refuse oversized files *before* reading them.
   *
   * This check used to live inside the `default` branch only, so DOCX, XLSX,
   * CBZ and ZIP reached `await target.bytes()` unguarded — the whole file
   * materialised in JS, then expanded by the unzip, then copied across the
   * worklet boundary. The per-image budgets further down cap what reaches the
   * viewer, which is a different question and answered far too late to prevent
   * an OOM kill.
   *
   * `entry.size` is recorded at import and never changes (the library owns its
   * copy); `target.size` covers entries written before that field existed.
   */
  const limit = MAX_PREPARE_BYTES[entry.format]
  if (limit !== undefined) {
    const size = entry.size ?? target.size ?? 0
    if (size > limit) {
      throw new Error(
        `This file is too large to display (${formatBytes(size)}, limit ${formatBytes(limit)})`,
      )
    }
  }

  /*
   * Timed from here, after the guards.
   *
   * A refusal is not a preparation: emitting a line for a file rejected on its
   * size would put a 0ms entry in the log for work that never started, and the
   * user already sees the refusal as an error.
   */
  const trace = beginPrepare(entry.format, entry.size ?? target.size ?? 0, lane)
  const prepared = await prepareByFormat(entry, target, lane, trace)
  trace.done()
  return prepared
}

/**
 * The format switch, split out so `prepareFile` above can own the guards and
 * the timing without indenting seven branches into a wrapper.
 *
 * Behaviour is unchanged: this is the same switch, moved.
 */
async function prepareByFormat(
  entry: FileEntry,
  target: File,
  lane: OffloadLane,
  trace: PrepareTrace,
): Promise<Prepared> {
  /**
   * The file's bytes, with the read attributed to the trace.
   *
   * Every branch below except EPUB is handed its bytes rather than reading
   * them, so this is where the `read` segment is recorded for six of the seven.
   * EPUB reads its own inside `loadEpubAsHtml` and reports there.
   */
  const readBytes = async (): Promise<Uint8Array> => {
    const started = now()
    const bytes = await target.bytes()
    trace.read(now() - started)
    return bytes
  }

  switch (entry.format) {
    case 'epub': {
      // The book's own page-list wins over any estimate, which is what makes a
      // 145-page book report 145 rather than a layout artefact.
      const book = await loadEpubAsHtml(entry.storedName, lane, trace)
      return {
        format: 'epub',
        content: book.html,
        css: book.css || undefined,
        mode: 'paper',
        totalPages: book.totalPages,
        toc: book.toc,
        // Only EPUB defers content today: it is the format where assembly is
        // measured in seconds and megabytes.
        rest: book.rest.length ? book.rest : undefined,
        loadRest: book.loadRest,
        // References, not bytes — see `PreparedImageRef`.
        imageRefs: book.images.length ? book.images : undefined,
        loadImages: book.loadImages,
        retainedBytes: book.retainedBytes || undefined,
      }
    }

    case 'docx':
      return prepareDocx(await readBytes())

    case 'xlsx':
      try {
        return await prepareSheet(await readBytes())
      } catch (err) {
        // SheetJS's own words are "File is password-protected".
        if (err instanceof Error && /password/i.test(err.message)) {
          throw new Error(`This spreadsheet is password-protected. ${PROTECTED_OFFICE}`)
        }
        throw err
      }

    case 'comic': {
      // The first read is the open and is timed; later ones are the handle
      // reloading an evicted archive, and read straight from disk.
      let first = true
      const load = (): Promise<Uint8Array> => {
        if (!first) return target.bytes()
        first = false
        return readBytes()
      }
      return await prepareComic(load, lane, trace)
    }

    case 'archive':
      return await prepareArchive(await readBytes(), lane, trace)

    case 'csv': {
      // CSV/TSV are text, but a table is far more readable than raw commas.
      const bytes = await readBytes()
      return prepareSheet(bytes)
    }

    default: {
      // Size is already enforced above, for every format rather than just this
      // branch — which is the bug that check had while it lived only here.
      const readStart = now()
      const decoded = await readText(target, entry.format === 'text')
      trace.read(now() - readStart)

      if ('encoding' in decoded) {
        // Legacy-encoded plain text: the viewer decodes it (see `readText`).
        return {
          format: 'text',
          content: decoded.base64,
          encoding: decoded.encoding,
          mode: 'paper',
          totalPages: pagesFromChars(decoded.chars, CHARS_PER_PAGE),
        }
      }
      const text = decoded.text

      if (entry.format === 'markdown') {
        // Rendered here, so the output is sanitised by both passes like any
        // other HTML ([AUDIT5 A2](../../../AUDIT5.md)). Pages are still counted
        // on the source, exactly as before, so no page count moves.
        return {
          format: 'html',
          content: sanitizeHtml(markdownToHtml(text)),
          mode: 'paper',
          totalPages: pagesFromChars(text.length, CHARS_PER_PAGE),
        }
      }

      if (entry.format === 'html') {
        // A standalone .html file is as untrusted as an EPUB chapter — more
        // so, since it was very likely saved straight from a web page. Counted
        // on its visible text only, so markup does not inflate the count.
        const content = sanitizeHtml(text)
        return {
          format: 'html',
          content,
          mode: 'paper',
          totalPages: pagesFromChars(visibleTextLength(content), CHARS_PER_PAGE),
        }
      }

      // Plain text is set with `textContent` in the viewer, never parsed.
      return {
        format: 'text',
        content: text,
        // Logs, code and data keep their columns (formats.ts `mono`).
        mono: isMonospace(entry.storedName) || undefined,
        mode: 'paper',
        totalPages: pagesFromChars(text.length, CHARS_PER_PAGE),
      }
    }
  }
}

type ReadText =
  | { text: string }
  /** Bytes for the viewer to decode, with the label to decode them by. */
  | { base64: string; encoding: string; chars: number }

/**
 * A text file's contents, decoded by what it actually is
 * ([AUDIT5 A4](../../../AUDIT5.md)).
 *
 * The fast path is the old one: `File.text()` decodes UTF-8 natively, and
 * nearly every file is UTF-8. Only when that result shows a wrong guess, i.e.
 * replacement characters or NULs, are the bytes read and their encoding
 * detected. So UTF-8 files cost exactly what they did.
 *
 * Then:
 *  - UTF-8 after all (a few bad bytes in a UTF-8 file): the native decode
 *    stands, replacement characters and all. Nothing better is possible.
 *  - UTF-16, with or without a byte-order mark: decoded here.
 *  - A legacy encoding, for plain text (`viewerDecodes`): sent to the viewer,
 *    whose `TextDecoder` has every encoding Hermes lacks.
 *  - A legacy encoding for Markdown or HTML: Windows-1252, the superset of
 *    Latin-1 that the board's snippet also falls back to. Those two are
 *    converted here, before the viewer sees them, so the viewer cannot decode
 *    them. That is the remaining gap.
 */
async function readText(target: File, viewerDecodes: boolean): Promise<ReadText> {
  let text: string | null = null
  try {
    text = await target.text()
  } catch {
    // Some platforms refuse invalid UTF-8 outright; the bytes path handles it.
  }
  if (text !== null && !looksMisdecoded(text)) return { text: stripBom(text) }

  const bytes = await target.bytes()
  const { encoding, bom } = detectEncoding(bytes)

  if (encoding === 'utf-8') {
    if (text !== null) return { text: stripBom(text) }
    try {
      return { text: strFromU8(bytes.subarray(bom)) }
    } catch {
      return { text: decodeWindows1252(bytes, bom) }
    }
  }
  if (encoding === 'utf-16le' || encoding === 'utf-16be') {
    return { text: decodeUtf16(bytes, encoding === 'utf-16le', bom) }
  }
  if (encoding === 'windows-1252' || !viewerDecodes) return { text: decodeWindows1252(bytes) }

  return {
    base64: await toBase64OffThread(bytes),
    encoding,
    chars: charCount(bytes, encoding),
  }
}

/** Drops a leading byte-order mark, which UTF-8 decoders keep as U+FEFF. */
function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}
