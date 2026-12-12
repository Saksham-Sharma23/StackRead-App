import type { FileFormat } from '../types'

/**
 * Single source of truth for extension -> format, extension -> MIME, and the
 * picker's filter list.
 *
 * On desktop this mapping was duplicated in three places (`FORMAT_BY_EXT`,
 * `MIME_BY_EXT`, and the native dialog's filter list), and the project's own
 * notes flag that as a maintenance trap: adding a format meant remembering all
 * three. Here everything derives from `FORMATS` below.
 */

interface FormatSpec {
  format: FileFormat
  mime: string
  /** Short label shown on a card when no thumbnail could be generated. */
  badge: string
  /** Badge tint. */
  color: string
  /** False until the renderer for this format ships (see the phase plan). */
  supported: boolean
  /**
   * Plain text whose columns matter (logs, code, data): set in a monospace
   * face, still sized by the reader. Prose text takes the reading font.
   */
  mono?: boolean
}

const FORMATS: Record<string, FormatSpec> = {
  // --- v1 ---
  pdf: { format: 'pdf', mime: 'application/pdf', badge: 'PDF', color: '#ff453a', supported: true },
  epub: { format: 'epub', mime: 'application/epub+zip', badge: 'EPUB', color: '#bf5af2', supported: true },

  png: { format: 'image', mime: 'image/png', badge: 'PNG', color: '#30d158', supported: true },
  jpg: { format: 'image', mime: 'image/jpeg', badge: 'JPG', color: '#30d158', supported: true },
  jpeg: { format: 'image', mime: 'image/jpeg', badge: 'JPG', color: '#30d158', supported: true },
  gif: { format: 'image', mime: 'image/gif', badge: 'GIF', color: '#30d158', supported: true },
  webp: { format: 'image', mime: 'image/webp', badge: 'WEBP', color: '#30d158', supported: true },
  bmp: { format: 'image', mime: 'image/bmp', badge: 'BMP', color: '#30d158', supported: true },
  avif: { format: 'image', mime: 'image/avif', badge: 'AVIF', color: '#30d158', supported: true },
  heic: { format: 'image', mime: 'image/heic', badge: 'HEIC', color: '#30d158', supported: true },
  heif: { format: 'image', mime: 'image/heif', badge: 'HEIF', color: '#30d158', supported: true },
  // Drawn by the native image view (expo-image), which renders SVG as a
  // picture: no script, no links, nothing fetched (AUDIT5 X3).
  svg: { format: 'image', mime: 'image/svg+xml', badge: 'SVG', color: '#30d158', supported: true },

  txt: { format: 'text', mime: 'text/plain', badge: 'TXT', color: '#8e8e93', supported: true },
  log: { format: 'text', mime: 'text/plain', badge: 'LOG', color: '#8e8e93', supported: true, mono: true },
  md: { format: 'markdown', mime: 'text/markdown', badge: 'MD', color: '#0a84ff', supported: true },
  markdown: { format: 'markdown', mime: 'text/markdown', badge: 'MD', color: '#0a84ff', supported: true },

  // --- plain text and code (AUDIT5 X1): the text viewer, no new renderer ---
  // `text/plain` throughout, so StackRead does not join every share sheet that
  // sends JSON or code. Code and data keep a monospace face (`mono`).
  srt: { format: 'text', mime: 'text/plain', badge: 'SRT', color: '#8e8e93', supported: true },
  vtt: { format: 'text', mime: 'text/plain', badge: 'VTT', color: '#8e8e93', supported: true },
  tex: { format: 'text', mime: 'text/plain', badge: 'TEX', color: '#8e8e93', supported: true },
  rst: { format: 'text', mime: 'text/plain', badge: 'RST', color: '#8e8e93', supported: true },
  org: { format: 'text', mime: 'text/plain', badge: 'ORG', color: '#8e8e93', supported: true },
  nfo: { format: 'text', mime: 'text/plain', badge: 'NFO', color: '#8e8e93', supported: true },
  json: { format: 'text', mime: 'text/plain', badge: 'JSON', color: '#5e5ce6', supported: true, mono: true },
  xml: { format: 'text', mime: 'text/plain', badge: 'XML', color: '#5e5ce6', supported: true, mono: true },
  yaml: { format: 'text', mime: 'text/plain', badge: 'YAML', color: '#5e5ce6', supported: true, mono: true },
  yml: { format: 'text', mime: 'text/plain', badge: 'YAML', color: '#5e5ce6', supported: true, mono: true },
  toml: { format: 'text', mime: 'text/plain', badge: 'TOML', color: '#5e5ce6', supported: true, mono: true },
  ini: { format: 'text', mime: 'text/plain', badge: 'INI', color: '#5e5ce6', supported: true, mono: true },
  conf: { format: 'text', mime: 'text/plain', badge: 'CONF', color: '#5e5ce6', supported: true, mono: true },
  cfg: { format: 'text', mime: 'text/plain', badge: 'CFG', color: '#5e5ce6', supported: true, mono: true },
  env: { format: 'text', mime: 'text/plain', badge: 'ENV', color: '#5e5ce6', supported: true, mono: true },
  py: { format: 'text', mime: 'text/plain', badge: 'PY', color: '#64d2ff', supported: true, mono: true },
  js: { format: 'text', mime: 'text/plain', badge: 'JS', color: '#64d2ff', supported: true, mono: true },
  jsx: { format: 'text', mime: 'text/plain', badge: 'JSX', color: '#64d2ff', supported: true, mono: true },
  // Not `.ts`: as often an MPEG transport-stream video as TypeScript, and a
  // video opened as text is garbage. `.tsx` is unambiguous.
  tsx: { format: 'text', mime: 'text/plain', badge: 'TSX', color: '#64d2ff', supported: true, mono: true },
  java: { format: 'text', mime: 'text/plain', badge: 'JAVA', color: '#64d2ff', supported: true, mono: true },
  kt: { format: 'text', mime: 'text/plain', badge: 'KT', color: '#64d2ff', supported: true, mono: true },
  kts: { format: 'text', mime: 'text/plain', badge: 'KTS', color: '#64d2ff', supported: true, mono: true },
  c: { format: 'text', mime: 'text/plain', badge: 'C', color: '#64d2ff', supported: true, mono: true },
  h: { format: 'text', mime: 'text/plain', badge: 'H', color: '#64d2ff', supported: true, mono: true },
  cpp: { format: 'text', mime: 'text/plain', badge: 'C++', color: '#64d2ff', supported: true, mono: true },
  cc: { format: 'text', mime: 'text/plain', badge: 'C++', color: '#64d2ff', supported: true, mono: true },
  hpp: { format: 'text', mime: 'text/plain', badge: 'H++', color: '#64d2ff', supported: true, mono: true },
  cs: { format: 'text', mime: 'text/plain', badge: 'C#', color: '#64d2ff', supported: true, mono: true },
  go: { format: 'text', mime: 'text/plain', badge: 'GO', color: '#64d2ff', supported: true, mono: true },
  rs: { format: 'text', mime: 'text/plain', badge: 'RS', color: '#64d2ff', supported: true, mono: true },
  swift: { format: 'text', mime: 'text/plain', badge: 'SWIFT', color: '#64d2ff', supported: true, mono: true },
  rb: { format: 'text', mime: 'text/plain', badge: 'RB', color: '#64d2ff', supported: true, mono: true },
  php: { format: 'text', mime: 'text/plain', badge: 'PHP', color: '#64d2ff', supported: true, mono: true },
  sh: { format: 'text', mime: 'text/plain', badge: 'SH', color: '#64d2ff', supported: true, mono: true },
  bash: { format: 'text', mime: 'text/plain', badge: 'SH', color: '#64d2ff', supported: true, mono: true },
  ps1: { format: 'text', mime: 'text/plain', badge: 'PS1', color: '#64d2ff', supported: true, mono: true },
  lua: { format: 'text', mime: 'text/plain', badge: 'LUA', color: '#64d2ff', supported: true, mono: true },
  r: { format: 'text', mime: 'text/plain', badge: 'R', color: '#64d2ff', supported: true, mono: true },
  dart: { format: 'text', mime: 'text/plain', badge: 'DART', color: '#64d2ff', supported: true, mono: true },
  scala: { format: 'text', mime: 'text/plain', badge: 'SCALA', color: '#64d2ff', supported: true, mono: true },
  css: { format: 'text', mime: 'text/plain', badge: 'CSS', color: '#64d2ff', supported: true, mono: true },
  sql: { format: 'text', mime: 'text/plain', badge: 'SQL', color: '#64d2ff', supported: true, mono: true },

  html: { format: 'html', mime: 'text/html', badge: 'HTML', color: '#ff9f0a', supported: true },
  htm: { format: 'html', mime: 'text/html', badge: 'HTML', color: '#ff9f0a', supported: true },

  // --- office, comic and archive formats, all via the WebView host ---
  docx: {
    format: 'docx',
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    badge: 'DOCX',
    color: '#0a84ff',
    supported: true,
  },
  xlsx: {
    format: 'xlsx',
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    badge: 'XLSX',
    color: '#30d158',
    supported: true,
  },
  xls: { format: 'xlsx', mime: 'application/vnd.ms-excel', badge: 'XLS', color: '#30d158', supported: true },
  // SheetJS reads these too, by content, so they share the spreadsheet path (AUDIT5 X2).
  xlsm: {
    format: 'xlsx',
    mime: 'application/vnd.ms-excel.sheet.macroEnabled.12',
    badge: 'XLSM',
    color: '#30d158',
    supported: true,
  },
  xlsb: {
    format: 'xlsx',
    mime: 'application/vnd.ms-excel.sheet.binary.macroEnabled.12',
    badge: 'XLSB',
    color: '#30d158',
    supported: true,
  },
  // Apple Numbers: SheetJS reads it by content, like the rest of this family.
  numbers: {
    format: 'xlsx',
    mime: 'application/vnd.apple.numbers',
    badge: 'NUM',
    color: '#30d158',
    supported: true,
  },
  ods: {
    format: 'xlsx',
    mime: 'application/vnd.oasis.opendocument.spreadsheet',
    badge: 'ODS',
    color: '#30d158',
    supported: true,
  },
  // Old binary Office formats: known, so a picked one is named and declined
  // with a reason rather than treated as an unknown file, but not opened.
  // Their converters would be binary-format parsers, not XML (AUDIT5 X3).
  doc: { format: 'docx', mime: 'application/msword', badge: 'DOC', color: '#0a84ff', supported: false },
  ppt: { format: 'slides', mime: 'application/vnd.ms-powerpoint', badge: 'PPT', color: '#ff6b35', supported: false },
  csv: { format: 'csv', mime: 'text/csv', badge: 'CSV', color: '#30d158', supported: true },
  tsv: { format: 'csv', mime: 'text/tab-separated-values', badge: 'TSV', color: '#30d158', supported: true },
  // Neither Android nor the WebView draws TIFF: pages are decoded in JS and
  // shown like a comic's (AUDIT5 X3, `webview/tiff.ts`).
  tiff: { format: 'tiff', mime: 'image/tiff', badge: 'TIFF', color: '#30d158', supported: true },
  tif: { format: 'tiff', mime: 'image/tiff', badge: 'TIFF', color: '#30d158', supported: true },
  cbz: { format: 'comic', mime: 'application/vnd.comicbook+zip', badge: 'CBZ', color: '#ffd60a', supported: true },
  // A comic in a tar rather than a zip; told apart by content (AUDIT5 X3).
  cbt: { format: 'comic', mime: 'application/x-cbt', badge: 'CBT', color: '#ffd60a', supported: true },

  // --- converted documents (AUDIT5 X3): a function in prepare.ts each ---
  fb2: { format: 'fb2', mime: 'application/x-fictionbook+xml', badge: 'FB2', color: '#bf5af2', supported: true },
  // A zipped FB2. (`.fb2.zip` is a plain .zip, opened as FB2 when it holds one.)
  fbz: { format: 'fb2', mime: 'application/x-zip-compressed-fb2', badge: 'FBZ', color: '#bf5af2', supported: true },
  odt: { format: 'odt', mime: 'application/vnd.oasis.opendocument.text', badge: 'ODT', color: '#0a84ff', supported: true },
  rtf: { format: 'rtf', mime: 'application/rtf', badge: 'RTF', color: '#0a84ff', supported: true },
  pptx: {
    format: 'slides',
    mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    badge: 'PPTX',
    color: '#ff6b35',
    supported: true,
  },
  odp: { format: 'slides', mime: 'application/vnd.oasis.opendocument.presentation', badge: 'ODP', color: '#ff6b35', supported: true },
  ipynb: { format: 'notebook', mime: 'application/x-ipynb+json', badge: 'IPYNB', color: '#f37626', supported: true },
  mhtml: { format: 'mime', mime: 'multipart/related', badge: 'MHTML', color: '#64d2ff', supported: true },
  mht: { format: 'mime', mime: 'multipart/related', badge: 'MHT', color: '#64d2ff', supported: true },
  eml: { format: 'mime', mime: 'message/rfc822', badge: 'EML', color: '#64d2ff', supported: true },
  zip: { format: 'archive', mime: 'application/zip', badge: 'ZIP', color: '#ffd60a', supported: true },
}

const FALLBACK: FormatSpec = {
  format: 'text',
  mime: 'application/octet-stream',
  badge: '?',
  color: '#8e8e93',
  supported: false,
}

/**
 * Largest file each format will attempt to open, in bytes.
 *
 * ## Why this is a table and not one constant
 *
 * `prepare.ts` had a single `MAX_BYTES` of 6MB, and it guarded only the plain
 * text branch — markdown, text and HTML. Every heavy format fell through it:
 * DOCX, XLSX, CBZ and ZIP each called `await target.bytes()` with no check at
 * all, so the whole file was materialised, then unzipped, then copied across
 * the worklet boundary. The image budgets inside those functions cap what
 * reaches the *viewer*, which is a different question and happens far too late.
 *
 * The limits differ because the formats do. A ZIP or CBZ expands to more than
 * it occupies and is mostly already-compressed images, so its ceiling is the
 * highest. A spreadsheet becomes a DOM node per cell, which is the real
 * constraint rather than the bytes on disk. Plain text keeps the original 6MB.
 *
 * ## Why these are generous rather than tight
 *
 * A refusal is a real cost to someone who wanted to read the file, so this is a
 * backstop against being killed by the OOM reaper — not a policy about what is
 * reasonable to read. Anything that fits should open.
 *
 * EPUB used to be absent here, on the grounds that `loadEpubAsHtml` streams
 * chapter by chapter and budgets its own images. That bounded what reaches the
 * *viewer*, not what reaches memory: the whole archive is still read into JS
 * before a single chapter is chosen, and a 300MB textbook went straight onto
 * the heap ([AUDIT4 A1](../../AUDIT4.md)). It has a ceiling now like every other
 * format that loads its bytes. Formats rendered by native views from disk (PDF,
 * image) never load their bytes into JS at all.
 */
export const MAX_PREPARE_BYTES: Partial<Record<FileFormat, number>> = {
  text: 6_000_000,
  markdown: 6_000_000,
  html: 6_000_000,
  docx: 80_000_000,
  xlsx: 40_000_000,
  csv: 40_000_000,
  /*
   * 40MB, not 300MB — a ceiling that can actually be reached.
   *
   * 300MB was not a ceiling, it was a comment. An archive is read whole into
   * JS, handed across the worklet boundary (which copies it twice), expanded by
   * the unzip, and copied twice more on the way back
   * ([AUDIT2 §1.2](../../AUDIT2.md)) — so a 300MB comic needs well over a
   * gigabyte of transient heap and the process is killed long before this check
   * would ever fire. A refusal the user can read is strictly better than an OOM
   * kill they cannot.
   *
   * **Raise these once R4-1 and R4-2 land**, when a larger number means
   * something, and verify the new figure on a device rather than assuming it.
   */
  comic: 40_000_000,
  archive: 40_000_000,
  /*
   * 100MB, above comics because an EPUB is no longer unzipped whole.
   *
   * The archive is read once and parked on the worker; only first-paint
   * chapters, then the rest of the text, then budgeted images
   * (`MAX_TOTAL_INLINE_BYTES` in `epub.ts`) are ever decompressed. So the
   * transient cost is roughly two copies of the file plus what is extracted,
   * not the multiple of the file that a comic's full unzip costs. Most
   * illustrated novels are well under 50MB; textbooks are what this stops.
   *
   * **Measured on no device yet.** Raise it after a release-build test of a
   * large book shows headroom, not before.
   */
  epub: 100_000_000,
  /*
   * AUDIT5 X3. Each is read whole into JS and converted there, so each is
   * bounded like the format it most resembles: FB2 carries its pictures as
   * base64 text; ODT and presentations are zips of XML plus media, like DOCX;
   * RTF and notebooks are text, but RTF can embed pictures and a notebook its
   * output images; a MIME file is base64 parts; a TIFF is kept in memory while
   * its pages are decoded one at a time.
   */
  fb2: 40_000_000,
  odt: 80_000_000,
  slides: 80_000_000,
  rtf: 20_000_000,
  notebook: 20_000_000,
  mime: 40_000_000,
  tiff: 60_000_000,
}

/** Lowercased extension without the dot, or '' when there isn't one. */
export function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf('.')
  if (dot < 1 || dot === filename.length - 1) return ''
  return filename.slice(dot + 1).toLowerCase()
}

/**
 * The spec for an extension, or undefined — own properties only.
 *
 * `FORMATS` is a plain object, so `FORMATS['constructor']` is `Object` and
 * `'constructor' in FORMATS` is true. A picked file named `notes.constructor`
 * (or `.toString`, `.__proto__`) used to pass `isKnownExtension` and be
 * imported with `format: undefined`, which binds into a NOT NULL column and
 * makes every later save fail ([AUDIT4 B8](../../AUDIT4.md)). Every lookup goes
 * through here so there is one place that gets this right.
 */
function lookup(ext: string): FormatSpec | undefined {
  return Object.prototype.hasOwnProperty.call(FORMATS, ext) ? FORMATS[ext] : undefined
}

export function specOf(filename: string): FormatSpec {
  return lookup(extensionOf(filename)) ?? FALLBACK
}

export function formatOf(filename: string): FileFormat {
  return specOf(filename).format
}

export function isKnownExtension(filename: string): boolean {
  return lookup(extensionOf(filename)) !== undefined
}

/** Whether a renderer exists for this file yet. */
export function isRenderable(filename: string): boolean {
  return specOf(filename).supported
}

/** Whether plain text should keep a monospace face (see `FormatSpec.mono`). */
export function isMonospace(filename: string): boolean {
  return specOf(filename).mono === true
}

export function badgeOf(filename: string): { label: string; color: string } {
  const spec = specOf(filename)
  return { label: spec.badge, color: spec.color }
}

/** MIME list for the document picker, deduplicated. */
export const PICKER_MIME_TYPES: string[] = Array.from(
  new Set(Object.values(FORMATS).map((s) => s.mime)),
)

export const SUPPORTED_EXTENSIONS: string[] = Object.keys(FORMATS)

/**
 * Other names senders use for the same types. Apps disagree: Markdown arrives
 * as `text/x-markdown`, comics as `application/x-cbz`, and older Windows-origin
 * zips as `application/x-zip-compressed`.
 */
const MIME_ALIASES: Record<string, string> = {
  'application/x-pdf': 'pdf',
  'text/x-markdown': 'md',
  'application/x-cbz': 'cbz',
  'application/x-zip-compressed': 'zip',
  'image/jpg': 'jpg',
  'text/rtf': 'rtf',
  'application/x-mimearchive': 'mhtml',
}

/**
 * The extension to give a received file whose name carries none, from the
 * type its sender declared — or undefined. Only renderable formats: naming a
 * file `.tiff` would import something that cannot be opened.
 */
export function extensionForMime(mime: string | null | undefined): string | undefined {
  if (!mime) return undefined
  const type = mime.split(';')[0].trim().toLowerCase()
  if (Object.prototype.hasOwnProperty.call(MIME_ALIASES, type)) return MIME_ALIASES[type]
  for (const [ext, spec] of Object.entries(FORMATS)) {
    if (spec.supported && spec.mime === type) return ext
  }
  return undefined
}

/**
 * Every type StackRead offers to open from other apps, for the intent filters
 * in `app.config.js` — which is CommonJS and cannot import this file, so it
 * keeps its own copy, and `incoming.test.ts` holds the two to each other.
 */
export const INCOMING_MIME_TYPES: string[] = Array.from(
  new Set([
    ...Object.values(FORMATS)
      .filter((s) => s.supported)
      .map((s) => s.mime),
    ...Object.keys(MIME_ALIASES),
  ]),
).sort()

/**
 * Human-readable byte size.
 *
 * Binary units (1024), because that is what a file manager on Android reports —
 * showing 1.05 MB where the system says 1.00 MB looks like a bug in the app
 * rather than a units disagreement.
 *
 * One decimal place below 10, none above: "1.4 MB" carries useful precision,
 * "147.3 MB" carries false precision and is wider on a cramped row.
 */
export function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${Math.round(bytes)} B`

  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }

  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}
