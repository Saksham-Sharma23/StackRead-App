/**
 * A small XML reader for document formats (AUDIT5: FB2, ODT, PPTX, ODP).
 *
 * Documents interleave text and inline tags ("a <b>bold</b> word"), and the
 * order is the content. `xml.ts`'s parser, built for EPUB package files,
 * groups children by name and loses that order. This one keeps every child,
 * text and element alike, in document order.
 *
 * Tolerant rather than strict: a document in the wild is read as far as it
 * makes sense. Unclosed elements close at their parent's end, unknown entities
 * stay as written, and comments, processing instructions and doctypes are
 * skipped. Namespace prefixes are dropped from names (`text:p` is `p`), as the
 * converters match local names.
 *
 * No imports, so the tests run it directly.
 */

export interface XNode {
  name: string
  attrs: Record<string, string>
  children: XChild[]
}

export type XChild = XNode | string

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
    }
    return ENTITIES[body] ?? whole
  })
}

function localName(name: string): string {
  const colon = name.indexOf(':')
  return colon >= 0 ? name.slice(colon + 1) : name
}

/** Parses `source` into a root node whose children are the document's top-level nodes. */
export function parseDocXml(source: string): XNode {
  const root: XNode = { name: '#root', attrs: {}, children: [] }
  const stack: XNode[] = [root]
  let i = 0
  const n = source.length

  while (i < n) {
    const lt = source.indexOf('<', i)
    if (lt < 0) {
      pushText(stack, source.slice(i))
      break
    }
    if (lt > i) pushText(stack, source.slice(i, lt))

    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4)
      i = end < 0 ? n : end + 3
      continue
    }
    if (source.startsWith('<![CDATA[', lt)) {
      const end = source.indexOf(']]>', lt + 9)
      const text = source.slice(lt + 9, end < 0 ? n : end)
      top(stack).children.push(text)
      i = end < 0 ? n : end + 3
      continue
    }
    if (source[lt + 1] === '?' || source[lt + 1] === '!') {
      const end = source.indexOf('>', lt)
      i = end < 0 ? n : end + 1
      continue
    }

    const end = findTagEnd(source, lt)
    const tag = source.slice(lt + 1, end)
    i = end + 1

    if (tag[0] === '/') {
      const name = localName(tag.slice(1).trim())
      // Close up to the matching element; a stray close tag is ignored.
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].name === name) {
          stack.length = k
          break
        }
      }
      continue
    }

    const selfClosing = tag.endsWith('/')
    const body = selfClosing ? tag.slice(0, -1) : tag
    const m = /^([^\s/>]+)/.exec(body)
    if (!m) continue
    const node: XNode = { name: localName(m[1]), attrs: {}, children: [] }
    for (const a of body.slice(m[1].length).matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      node.attrs[localName(a[1])] = decodeEntities(a[2] ?? a[3] ?? '')
      // Namespaced attributes keep their prefixed name too: `xlink:href` and
      // `href` can mean different things on one element.
      node.attrs[a[1]] = node.attrs[localName(a[1])]
    }
    top(stack).children.push(node)
    if (!selfClosing) stack.push(node)
  }
  return root
}

/** The end of a tag, skipping `>` inside quoted attribute values. */
function findTagEnd(source: string, from: number): number {
  let quote = ''
  for (let i = from + 1; i < source.length; i++) {
    const c = source[i]
    if (quote) {
      if (c === quote) quote = ''
    } else if (c === '"' || c === "'") {
      quote = c
    } else if (c === '>') {
      return i
    }
  }
  return source.length
}

function top(stack: XNode[]): XNode {
  return stack[stack.length - 1]
}

function pushText(stack: XNode[], raw: string): void {
  if (raw) top(stack).children.push(decodeEntities(raw))
}

/** Every descendant element named `name`, depth-first, in document order. */
export function findAll(node: XNode, name: string): XNode[] {
  const out: XNode[] = []
  const walk = (n: XNode) => {
    for (const c of n.children) {
      if (typeof c === 'string') continue
      if (c.name === name) out.push(c)
      walk(c)
    }
  }
  walk(node)
  return out
}

/** The first descendant element named `name`, or undefined. */
export function findFirst(node: XNode, name: string): XNode | undefined {
  for (const c of node.children) {
    if (typeof c === 'string') continue
    if (c.name === name) return c
    const deeper = findFirst(c, name)
    if (deeper) return deeper
  }
  return undefined
}

/** All text under a node, in order. */
export function textContent(node: XChild): string {
  if (typeof node === 'string') return node
  return node.children.map(textContent).join('')
}

export function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** Base64 to bytes, ignoring whitespace (FB2 binaries and MIME parts wrap their lines). */
export function base64ToBytes(text: string): Uint8Array {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const lookup = new Int16Array(128).fill(-1)
  for (let i = 0; i < alphabet.length; i++) lookup[alphabet.charCodeAt(i)] = i
  lookup['-'.charCodeAt(0)] = 62 // URL-safe variants, seen in the wild
  lookup['_'.charCodeAt(0)] = 63
  const out = new Uint8Array(Math.floor((text.length * 3) / 4) + 3)
  let bits = 0
  let value = 0
  let at = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    const v = c < 128 ? lookup[c] : -1
    if (v < 0) continue
    value = (value << 6) | v
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[at++] = (value >>> bits) & 0xff
    }
  }
  return out.subarray(0, at)
}

/** An image a converted document refers to by token, delivered beside the HTML. */
export interface DocImage {
  token: string
  mime: string
  bytes: Uint8Array
}

/** A chapter-list entry; the same shape as `pagination.ts`'s `TocEntry`. */
export interface DocTocEntry {
  title: string
  /** `#id` of an element in the HTML. */
  href: string
  depth: number
}

/** What every document converter returns. */
export interface DocResult {
  html: string
  images: DocImage[]
  title?: string
  toc?: DocTocEntry[]
}
