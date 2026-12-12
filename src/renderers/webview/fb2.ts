import { base64ToBytes, escapeText, findAll, findFirst, parseDocXml, textContent, type DocImage, type DocResult, type DocTocEntry, type XChild, type XNode } from './docXml.ts'

/**
 * FictionBook 2 → HTML (AUDIT5 X3).
 *
 * FB2 is XML: a description, one or more bodies (the second is usually the
 * notes), and the pictures as base64 `<binary>` elements. Sections nest and
 * their titles become headings by depth; epigraphs and citations become
 * quotes; poems keep their lines. Internal links (footnotes) point at ids
 * prefixed `fb2-`, so no id can collide with the viewer's own. Every text node
 * is escaped and the result still goes through both sanitisers.
 *
 * Pure: the caller decodes the bytes (FB2 is often Windows-1251) and hands in
 * text.
 */
export function fb2ToHtml(xml: string): DocResult {
  const root = parseDocXml(xml)
  const book = findFirst(root, 'FictionBook') ?? root

  const images: DocImage[] = []
  const tokens = new Map<string, string>()
  for (const bin of findAll(book, 'binary')) {
    const id = bin.attrs.id
    if (!id) continue
    const token = `sr-img-${images.length}`
    images.push({ token, mime: bin.attrs['content-type'] || 'image/jpeg', bytes: base64ToBytes(textContent(bin)) })
    tokens.set(id, token)
  }

  const titleInfo = findFirst(book, 'title-info')
  const title = titleInfo ? textContent(findFirst(titleInfo, 'book-title') ?? { name: '', attrs: {}, children: [] }).trim() : ''

  const bodies = book.children.filter((c): c is XNode => typeof c !== 'string' && c.name === 'body')
  const ctx: Ctx = { tokens, toc: [], sections: 0, contents: false }
  const html = bodies
    .map((body, i) => {
      // The chapter list comes from the main body, not the notes.
      ctx.contents = i === 0 || !body.attrs.name
      return renderBlock(body, 1, ctx)
    })
    .join('\n')
  return { html, images, title: title || undefined, toc: ctx.toc }
}

interface Ctx {
  tokens: Map<string, string>
  toc: DocTocEntry[]
  sections: number
  /** Rendering a body whose titled sections belong in the chapter list. */
  contents: boolean
}

function idAttr(node: XNode): string {
  return node.attrs.id ? ` id="fb2-${escapeText(node.attrs.id)}"` : ''
}

function renderBlock(node: XNode, depth: number, ctx: Ctx): string {
  const inner = (d = depth) =>
    node.children.map((c) => (typeof c === 'string' ? (c.trim() ? escapeText(c) : '') : renderBlock(c, d, ctx))).join('')
  const level = Math.min(6, depth + 1)
  switch (node.name) {
    case 'body':
      return `<div class="fb2-body"${idAttr(node)}>${inner()}</div>`
    case 'section': {
      // A titled section is a chapter: it gets an id to link to, its own if it has one.
      const heading = node.children.find((c): c is XNode => typeof c !== 'string' && c.name === 'title')
      let id = node.attrs.id ? `fb2-${node.attrs.id}` : ''
      if (heading && ctx.contents) {
        if (!id) id = `fb2-sec-${++ctx.sections}`
        const label = textContent(heading).replace(/\s+/g, ' ').trim()
        if (label) ctx.toc.push({ title: label, href: `#${id}`, depth: depth - 1 })
      }
      return `<section${id ? ` id="${escapeText(id)}"` : ''}>${node.children
        .map((c) => (typeof c === 'string' ? '' : renderBlock(c, c.name === 'section' ? depth + 1 : depth, ctx)))
        .join('')}</section>`
    }
    case 'title': {
      const lines = node.children
        .filter((c): c is XNode => typeof c !== 'string' && c.name === 'p')
        .map((p) => renderInline(p.children, ctx))
      const text = lines.length ? lines.join('<br>') : escapeText(textContent(node).trim())
      return `<h${level}${idAttr(node)}>${text}</h${level}>`
    }
    case 'subtitle':
      return `<p class="fb2-subtitle"${idAttr(node)}><strong>${renderInline(node.children, ctx)}</strong></p>`
    case 'p':
      return `<p${idAttr(node)}>${renderInline(node.children, ctx)}</p>`
    case 'v':
      return `<p class="fb2-verse">${renderInline(node.children, ctx)}</p>`
    case 'empty-line':
      return '<br>'
    case 'epigraph':
    case 'cite':
      return `<blockquote${idAttr(node)}>${inner()}</blockquote>`
    case 'text-author':
      return `<p class="fb2-author"><em>${renderInline(node.children, ctx)}</em></p>`
    case 'poem':
    case 'stanza':
      return `<div class="fb2-${node.name}"${idAttr(node)}>${inner()}</div>`
    case 'image':
      return image(node, ctx)
    case 'table':
      return `<div class="sr-scroll-x"><table>${inner()}</table></div>`
    case 'tr':
      return `<tr>${node.children.map((c) => (typeof c === 'string' ? '' : renderCell(c, ctx))).join('')}</tr>`
    case 'annotation':
      return `<div class="fb2-annotation">${inner()}</div>`
    default:
      // An element this does not know is kept for its text, never dropped.
      return node.children.some((c) => typeof c !== 'string') ? inner() : `<p>${renderInline(node.children, ctx)}</p>`
  }
}

function renderCell(node: XNode, ctx: Ctx): string {
  const tag = node.name === 'th' ? 'th' : 'td'
  return `<${tag}>${renderInline(node.children, ctx)}</${tag}>`
}

function image(node: XNode, ctx: Ctx): string {
  const href = node.attrs['l:href'] ?? node.attrs['xlink:href'] ?? node.attrs.href ?? ''
  const token = href.startsWith('#') ? ctx.tokens.get(href.slice(1)) : undefined
  return token ? `<img data-sr-img="${token}" alt="${escapeText(node.attrs.alt ?? '')}">` : ''
}

const INLINE: Record<string, string> = {
  emphasis: 'em',
  strong: 'strong',
  strikethrough: 'del',
  sub: 'sub',
  sup: 'sup',
  code: 'code',
}

function renderInline(children: XChild[], ctx: Ctx): string {
  return children
    .map((c) => {
      if (typeof c === 'string') return escapeText(c)
      const tag = INLINE[c.name]
      if (tag) return `<${tag}>${renderInline(c.children, ctx)}</${tag}>`
      if (c.name === 'a') {
        const href = c.attrs['l:href'] ?? c.attrs['xlink:href'] ?? c.attrs.href ?? ''
        const target = href.startsWith('#') ? `#fb2-${href.slice(1)}` : href
        const note = c.attrs.type === 'note'
        const text = renderInline(c.children, ctx)
        return `<a href="${escapeText(target)}">${note ? `<sup>${text}</sup>` : text}</a>`
      }
      if (c.name === 'image') return image(c, ctx)
      return renderInline(c.children, ctx)
    })
    .join('')
}
