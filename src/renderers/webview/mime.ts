import { strFromU8 } from 'fflate'

import { base64ToBytes, escapeText, type DocImage, type DocResult } from './docXml.ts'

/**
 * MIME messages → HTML: saved web pages (.mhtml/.mht) and e-mail (.eml)
 * (AUDIT5 X3).
 *
 * Both are the same container: headers, then a body that may be multipart,
 * each part with its own headers, transfer encoding (base64,
 * quoted-printable) and charset. RFC 2047 encoded words in headers and
 * RFC 2231 filenames are decoded.
 *
 *  - A web archive shows its root HTML page, with images resolved from the
 *    archive's own parts by `Content-Location` or `cid:`. Nothing is fetched.
 *  - An e-mail shows From, To, Cc, Date and Subject, then its HTML body (or
 *    its plain text), inline `cid:` images, a forwarded message as a quoted
 *    block, and a list of its attachments, with picture attachments shown.
 *
 * The HTML returned is untrusted (a web page, an e-mail): the caller passes it
 * through both sanitisers like any other document. Images become tokens before
 * that, and every `src` that does not resolve is removed, so nothing points
 * outside the viewer.
 *
 * Charsets beyond UTF-8, ASCII and Latin-1/Windows-1252 go through the
 * `decode` the caller passes (iconv-lite, loaded only when needed).
 */

export interface MimeOptions {
  /** True for an e-mail: show its headers and attachments. */
  email: boolean
  /** Decodes text in a charset this module does not know; null if unknown. */
  decode?: (bytes: Uint8Array, charset: string) => string | null
}

interface Part {
  headers: Map<string, string>
  type: string
  params: Record<string, string>
  parts: Part[]
  body: Uint8Array
}

const MAX_IMAGE_BYTES = 10_000_000
const MAX_TOTAL_IMAGE_BYTES = 24_000_000
const MAX_DEPTH = 12

/** The charsets a message names, so the caller knows whether to load a decoder. */
export function charsetsIn(bytes: Uint8Array): string[] {
  const head = latin1(bytes.subarray(0, Math.min(bytes.length, 4_000_000)))
  const found = new Set<string>()
  for (const m of head.matchAll(/charset\s*=\s*"?([\w.:-]+)/gi)) found.add(m[1].toLowerCase())
  for (const m of head.matchAll(/=\?([\w.:-]+)(?:\*[\w-]+)?\?[bq]\?/gi)) found.add(m[1].toLowerCase())
  return [...found]
}

export function isBuiltinCharset(charset: string): boolean {
  return /^(utf-?8|us-ascii|ascii|iso-8859-1|latin1|windows-1252|cp1252)$/i.test(charset)
}

function latin1(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return s
}

function fromLatin1(s: string): Uint8Array {
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff
  return out
}

const WIN1252_HIGH =
  '\u20ac\ufffd\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\ufffd\u017d\ufffd' +
  '\ufffd\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\ufffd\u017e\u0178'

function decodeText(bytes: Uint8Array, charset: string | undefined, options: MimeOptions): string {
  const cs = (charset ?? 'utf-8').toLowerCase()
  if (/^utf-?8$/.test(cs) || cs === 'us-ascii' || cs === 'ascii') {
    try {
      return strFromU8(bytes)
    } catch {
      /* fall through to Windows-1252 */
    }
  } else if (!isBuiltinCharset(cs)) {
    const decoded = options.decode?.(bytes, cs)
    if (decoded != null) return decoded
  }
  let s = ''
  for (const b of bytes) s += b >= 0x80 && b < 0xa0 ? WIN1252_HIGH[b - 0x80] : String.fromCharCode(b)
  return s
}

function decodeQuotedPrintable(text: string): Uint8Array {
  const joined = text.replace(/=\r?\n/g, '')
  const out: number[] = []
  for (let i = 0; i < joined.length; i++) {
    const c = joined[i]
    if (c === '=' && /^[0-9A-Fa-f]{2}$/.test(joined.slice(i + 1, i + 3))) {
      out.push(parseInt(joined.slice(i + 1, i + 3), 16))
      i += 2
    } else {
      out.push(joined.charCodeAt(i) & 0xff)
    }
  }
  return new Uint8Array(out)
}

/** RFC 2047: `=?utf-8?B?…?=` and `=?iso-8859-1?Q?…?=` words in a header. */
function decodeWords(value: string, options: MimeOptions): string {
  return value
    .replace(/(=\?[^?]+\?[bBqQ]\?[^?]*\?=)\s+(?==\?)/g, '$1')
    .replace(/=\?([^?*]+)(?:\*[^?]+)?\?([bBqQ])\?([^?]*)\?=/g, (_m, cs: string, enc: string, text: string) => {
      const bytes = enc.toUpperCase() === 'B' ? base64ToBytes(text) : decodeQuotedPrintable(text.replace(/_/g, ' '))
      return decodeText(bytes, cs, options)
    })
}

function parseHeaders(block: string): Map<string, string> {
  const headers = new Map<string, string>()
  for (const line of block.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const name = line.slice(0, colon).trim().toLowerCase()
    if (!headers.has(name)) headers.set(name, line.slice(colon + 1).trim())
  }
  return headers
}

/** `text/html; charset="utf-8"; name*=UTF-8''r%C3%A9sum%C3%A9.pdf` → type and params. */
function parseParams(value: string): { value: string; params: Record<string, string> } {
  const [head, ...rest] = splitParams(value)
  const params: Record<string, string> = {}
  for (const p of rest) {
    const eq = p.indexOf('=')
    if (eq < 0) continue
    let key = p.slice(0, eq).trim().toLowerCase()
    let v = p.slice(eq + 1).trim().replace(/^"([\s\S]*)"$/, '$1')
    // RFC 2231: name*=charset'lang'percent-encoded, possibly split as name*0*, name*1*.
    const ext = /^([^*]+)\*(\d+)?\*?$/.exec(key)
    if (ext) {
      key = ext[1]
      const m = /^([^']*)'[^']*'([\s\S]*)$/.exec(v)
      if (m) v = m[2]
      try {
        v = decodeURIComponent(v)
      } catch {
        /* left as written */
      }
      params[key] = ext[2] && ext[2] !== '0' ? (params[key] ?? '') + v : v
      continue
    }
    params[key] = v
  }
  return { value: head.trim().toLowerCase(), params }
}

function splitParams(value: string): string[] {
  const out: string[] = []
  let quote = false
  let start = 0
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '"') quote = !quote
    else if (value[i] === ';' && !quote) {
      out.push(value.slice(start, i))
      start = i + 1
    }
  }
  out.push(value.slice(start))
  return out
}

function parsePart(raw: string, depth: number): Part {
  const split = /\r?\n\r?\n/.exec(raw)
  const headerBlock = split ? raw.slice(0, split.index) : raw
  const bodyText = split ? raw.slice(split.index + split[0].length) : ''
  const headers = parseHeaders(headerBlock)
  const { value: type, params } = parseParams(headers.get('content-type') ?? 'text/plain')
  const part: Part = { headers, type, params, parts: [], body: new Uint8Array(0) }

  if (type.startsWith('multipart/') && params.boundary && depth < MAX_DEPTH) {
    const delimiter = `--${params.boundary}`
    const pieces = bodyText.split(delimiter)
    // pieces[0] is the preamble; the last starts with "--" (the close).
    for (const piece of pieces.slice(1)) {
      if (piece.startsWith('--')) break
      part.parts.push(parsePart(piece.replace(/^[ \t]*\r?\n/, ''), depth + 1))
    }
    return part
  }
  if (type === 'message/rfc822' && depth < MAX_DEPTH) {
    part.parts.push(parsePart(bodyText, depth + 1))
    return part
  }
  const encoding = (headers.get('content-transfer-encoding') ?? '').toLowerCase().trim()
  part.body =
    encoding === 'base64' ? base64ToBytes(bodyText) : encoding === 'quoted-printable' ? decodeQuotedPrintable(bodyText) : fromLatin1(bodyText)
  return part
}

function walk(part: Part, visit: (p: Part) => void): void {
  visit(part)
  for (const p of part.parts) walk(p, visit)
}

function filenameOf(part: Part, options: MimeOptions): string {
  const disposition = parseParams(part.headers.get('content-disposition') ?? '')
  const name = disposition.params.filename ?? part.params.name ?? ''
  return decodeWords(name, options)
}

interface Images {
  list: DocImage[]
  total: number
}

function imageToken(part: Part, images: Images): string | null {
  if (!/^image\/(png|jpeg|jpg|gif|webp|bmp)$/.test(part.type)) return null
  const size = part.body.length
  if (!size || size > MAX_IMAGE_BYTES || images.total + size > MAX_TOTAL_IMAGE_BYTES) return null
  images.total += size
  const token = `sr-img-${images.list.length}`
  images.list.push({ token, mime: part.type === 'image/jpg' ? 'image/jpeg' : part.type, bytes: part.body })
  return token
}

/**
 * Points every `<img>` at a token from the message's own parts, or removes
 * its `src`. `srcset` always goes: it can only name URLs, which the viewer
 * cannot load.
 */
function resolveImages(html: string, lookup: (src: string) => string | null): string {
  return html.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag)
    const url = src ? (src[1] ?? src[2] ?? src[3] ?? '').replace(/&amp;/g, '&') : ''
    const token = url ? lookup(url) : null
    let out = tag.replace(/\s(?:src|srcset)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    if (token) out = out.replace(/^<img\b/i, `<img data-sr-img="${token}"`)
    return out
  })
}

function resolveUrl(base: string, href: string): string {
  try {
    return new URL(href, base || undefined).href
  } catch {
    return href
  }
}

function textBody(part: Part, options: MimeOptions): string {
  return decodeText(part.body, part.params.charset, options)
}

/** Plain text as paragraphs, links left as text. */
function plainToHtml(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeText(p).replace(/\n/g, '<br>')}</p>`)
    .join('\n')
}

export function mimeToHtml(bytes: Uint8Array, options: MimeOptions): DocResult {
  const root = parsePart(latin1(bytes), 0)
  const images: Images = { list: [], total: 0 }

  // Every part, by Content-ID and by Content-Location, for image lookups.
  const byCid = new Map<string, Part>()
  const byLocation = new Map<string, Part>()
  walk(root, (p) => {
    const cid = p.headers.get('content-id')
    if (cid) byCid.set(cid.replace(/^<|>$/g, '').trim(), p)
    const loc = p.headers.get('content-location')
    if (loc) byLocation.set(loc.trim(), p)
  })
  const tokens = new Map<Part, string | null>()
  const tokenFor = (p: Part | undefined): string | null => {
    if (!p) return null
    if (!tokens.has(p)) tokens.set(p, imageToken(p, images))
    return tokens.get(p) ?? null
  }
  const lookupFrom = (base: string) => (src: string): string | null => {
    if (/^cid:/i.test(src)) {
      let id = src.slice(4)
      try {
        id = decodeURIComponent(id)
      } catch {
        /* as written */
      }
      return tokenFor(byCid.get(id))
    }
    return tokenFor(byLocation.get(src) ?? byLocation.get(resolveUrl(base, src)))
  }

  if (!options.email) {
    // The root page: the part `start` names, else the first HTML part.
    const start = root.params.start?.replace(/^<|>$/g, '')
    let page: Part | undefined = start ? byCid.get(start) : undefined
    if (!page) walk(root, (p) => { if (!page && p.type === 'text/html') page = p })
    if (!page) throw new Error('This web archive has no page in it')
    const base = page.headers.get('content-location') ?? root.headers.get('snapshot-content-location') ?? ''
    const source = textBody(page, options)
    const body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(source)?.[1] ?? source
    const title =
      /<title[^>]*>([\s\S]*?)<\/title>/i.exec(source)?.[1]?.trim() || decodeWords(root.headers.get('subject') ?? '', options) || undefined
    return { html: resolveImages(body, lookupFrom(base)), images: images.list, title }
  }

  return { html: renderMessage(root, options, lookupFrom, tokenFor, 0), images: images.list, title: decodeWords(root.headers.get('subject') ?? '', options) || undefined }
}

function renderMessage(
  msg: Part,
  options: MimeOptions,
  lookupFrom: (base: string) => (src: string) => string | null,
  tokenFor: (p: Part | undefined) => string | null,
  depth: number,
): string {
  const header = (name: string, label: string) => {
    const v = msg.headers.get(name)
    return v ? `<div><span class="sr-mail-key">${label}</span> ${escapeText(decodeWords(v, options))}</div>` : ''
  }
  const subject = decodeWords(msg.headers.get('subject') ?? '', options)
  let out =
    `<div class="sr-mail-head">${subject ? `<h2>${escapeText(subject)}</h2>` : ''}` +
    header('from', 'From') + header('to', 'To') + header('cc', 'Cc') + header('date', 'Date') + '</div>'

  // The body: the richest alternative, found by walking down from the top.
  const used = new Set<Part>()
  const pickBody = (p: Part): Part | null => {
    if (p.type === 'multipart/alternative') {
      const html = p.parts.find((x) => x.type === 'text/html' || x.type.startsWith('multipart/'))
      return pickBody(html ?? p.parts[p.parts.length - 1] ?? p) ?? p.parts.find((x) => x.type === 'text/plain') ?? null
    }
    if (p.type.startsWith('multipart/')) {
      for (const x of p.parts) {
        const disposition = (x.headers.get('content-disposition') ?? '').toLowerCase()
        if (disposition.startsWith('attachment')) continue
        const found = pickBody(x)
        if (found) return found
      }
      return null
    }
    return p.type === 'text/html' || p.type === 'text/plain' ? p : null
  }
  const body = pickBody(msg)
  if (body) {
    used.add(body)
    const text = textBody(body, options)
    if (body.type === 'text/html') {
      const inner = /<body[^>]*>([\s\S]*)<\/body>/i.exec(text)?.[1] ?? text
      out += `<div class="sr-mail-body">${resolveImages(inner, lookupFrom(''))}</div>`
    } else {
      out += `<div class="sr-mail-body">${plainToHtml(text)}</div>`
    }
  }

  // Forwarded messages and attachments: every leaf not used above.
  const attachments: string[] = []
  const shown: string[] = []
  const visit = (p: Part) => {
    if (p === body || used.has(p)) return
    if (p.type === 'message/rfc822' && p.parts[0] && depth < 4) {
      shown.push(`<blockquote class="sr-mail-forward">${renderMessage(p.parts[0], options, lookupFrom, tokenFor, depth + 1)}</blockquote>`)
      return
    }
    if (p.type.startsWith('multipart/')) {
      // The other alternatives of the body are not attachments.
      if (p.type === 'multipart/alternative' && body && p.parts.includes(body)) return
      p.parts.forEach(visit)
      return
    }
    const name = filenameOf(p, options)
    const cid = p.headers.get('content-id')
    const disposition = (p.headers.get('content-disposition') ?? '').toLowerCase()
    // An inline image the body already shows (by cid) is not listed again.
    if (cid && !disposition.startsWith('attachment') && p.type.startsWith('image/')) return
    if (!name && !disposition.startsWith('attachment')) return
    const token = p.type.startsWith('image/') ? tokenFor(p) : null
    if (token) shown.push(`<figure><img data-sr-img="${token}" alt=""><figcaption>${escapeText(name)}</figcaption></figure>`)
    attachments.push(`<li>${escapeText(name || p.type)} <span class="sr-mail-size">${sizeLabel(p.body.length)}</span></li>`)
  }
  msg.parts.forEach(visit)
  if (attachments.length) out += `<div class="sr-mail-attachments"><h3>Attachments</h3><ul>${attachments.join('')}</ul></div>`
  return out + shown.join('')
}

function sizeLabel(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}
