import { escapeText, findAll, findFirst, parseDocXml, textContent, type DocResult, type DocTocEntry, type XChild, type XNode } from './docXml.ts'
import { ImageCollector, renderSlides, xmlText, type Slide, type ZipSource } from './docZip.ts'

/**
 * OpenDocument text (.odt) and presentations (.odp) → HTML (AUDIT5 X3).
 *
 * Both keep their content in `content.xml`, with styles in its automatic
 * styles and in `styles.xml`. Formatting is read from the styles a span or
 * paragraph names, following parent styles: bold, italic, underline, strike,
 * super/subscript and alignment. Headings, lists, tables, links, footnotes
 * (gathered at the end, linked both ways) and images from `Pictures/` are
 * kept. Everything is escaped as it is written, and the output still goes
 * through both sanitisers.
 */

interface StyleProps {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  sup?: boolean
  sub?: boolean
  align?: string
  /** Paragraph style says this is a heading or title. */
  heading?: number
}

interface StyleDef {
  parent?: string
  props: StyleProps
  listOrdered?: boolean
}

class Styles {
  private defs = new Map<string, StyleDef>()
  private lists = new Map<string, boolean[]>() // list style -> ordered per level

  add(root: XNode | undefined): void {
    if (!root) return
    for (const s of findAll(root, 'style')) {
      const name = s.attrs['style:name'] ?? s.attrs.name
      if (!name) continue
      const props: StyleProps = {}
      const text = s.children.find((c): c is XNode => typeof c !== 'string' && c.name === 'text-properties')
      if (text) {
        const weight = text.attrs['fo:font-weight']
        if (weight) props.bold = weight === 'bold' || Number(weight) >= 600
        const style = text.attrs['fo:font-style']
        if (style) props.italic = style === 'italic' || style === 'oblique'
        const under = text.attrs['style:text-underline-style']
        if (under) props.underline = under !== 'none'
        const through = text.attrs['style:text-line-through-style']
        if (through) props.strike = through !== 'none'
        const position = text.attrs['style:text-position']
        if (position) {
          const p = position.split(/\s+/)[0]
          props.sup = p === 'super' || parseFloat(p) > 0
          props.sub = p === 'sub' || parseFloat(p) < 0
        }
      }
      const para = s.children.find((c): c is XNode => typeof c !== 'string' && c.name === 'paragraph-properties')
      const align = para?.attrs['fo:text-align']
      if (align === 'center' || align === 'end' || align === 'right' || align === 'justify') {
        props.align = align === 'end' ? 'right' : align
      }
      const display = (s.attrs['style:display-name'] ?? name).toLowerCase()
      if (display === 'title') props.heading = 1
      const level = s.attrs['style:default-outline-level']
      if (level) props.heading = Number(level) + 1
      this.defs.set(name, { parent: s.attrs['style:parent-style-name'], props })
    }
    for (const list of findAll(root, 'list-style')) {
      const name = list.attrs['style:name']
      if (!name) continue
      const levels: boolean[] = []
      for (const c of list.children) {
        if (typeof c === 'string') continue
        const lvl = Number(c.attrs['text:level'] ?? 1) - 1
        levels[lvl] = c.name === 'list-level-style-number'
      }
      this.lists.set(name, levels)
    }
  }

  resolve(name: string | undefined): StyleProps {
    const out: StyleProps = {}
    let current = name
    // Nearest definition wins; parents fill in what it leaves unsaid.
    for (let depth = 0; current && depth < 8; depth++) {
      const def = this.defs.get(current)
      if (!def) break
      for (const [k, v] of Object.entries(def.props)) {
        if ((out as Record<string, unknown>)[k] === undefined) (out as Record<string, unknown>)[k] = v
      }
      current = def.parent
    }
    return out
  }

  ordered(listStyle: string | undefined, level: number): boolean {
    return listStyle ? this.lists.get(listStyle)?.[level] === true : false
  }
}

interface Ctx {
  styles: Styles
  images: ImageCollector
  notes: string[]
  /** Headings to level 3, for the chapter list. */
  toc: DocTocEntry[]
}

/** A heading with an id, recorded in the chapter list when shallow enough. */
function heading(level: number, html: string, ctx: Ctx): string {
  if (level > 3 || !html.trim()) return `<h${level}>${html}</h${level}>`
  const id = `odf-h-${ctx.toc.length + 1}`
  ctx.toc.push({ title: html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').trim(), href: `#${id}`, depth: level - 1 })
  return `<h${level} id="${id}">${html}</h${level}>`
}

function inline(children: XChild[], ctx: Ctx): string {
  let out = ''
  for (const c of children) {
    if (typeof c === 'string') {
      out += escapeText(c)
      continue
    }
    switch (c.name) {
      case 'span': {
        const p = ctx.styles.resolve(c.attrs['text:style-name'])
        out += wrap(inline(c.children, ctx), p)
        break
      }
      case 'a': {
        const href = c.attrs['xlink:href'] ?? ''
        out += `<a href="${escapeText(href)}">${inline(c.children, ctx)}</a>`
        break
      }
      case 's':
        out += ' '.repeat(Math.min(100, Math.max(1, Number(c.attrs['text:c'] ?? 1))))
        break
      case 'tab':
        out += '<span class="sr-tabstop">\u2003</span>'
        break
      case 'line-break':
        out += '<br>'
        break
      case 'note': {
        const body = findFirst(c, 'note-body')
        const n = ctx.notes.length + 1
        ctx.notes.push(body ? blocks(body.children, ctx, 0) : '')
        out += `<a href="#odf-note-${n}" id="odf-ref-${n}"><sup>${n}</sup></a>`
        break
      }
      case 'frame':
        out += frame(c, ctx)
        break
      case 'annotation':
      case 'bookmark':
      case 'bookmark-start':
      case 'bookmark-end':
      case 'soft-page-break':
      case 'tracked-changes':
        break
      default:
        out += inline(c.children, ctx)
    }
  }
  return out
}

function wrap(html: string, p: StyleProps): string {
  if (!html) return html
  let out = html
  if (p.sub) out = `<sub>${out}</sub>`
  if (p.sup) out = `<sup>${out}</sup>`
  if (p.strike) out = `<s>${out}</s>`
  if (p.underline) out = `<u>${out}</u>`
  if (p.italic) out = `<em>${out}</em>`
  if (p.bold) out = `<strong>${out}</strong>`
  return out
}

function frame(node: XNode, ctx: Ctx): string {
  // Direct children only: a text box can hold frames of its own.
  const own = node.children.filter((c): c is XNode => typeof c !== 'string')
  const image = own.find((c) => c.name === 'image')
  const href = image?.attrs['xlink:href']
  if (href && !/^[a-z]+:/i.test(href)) {
    const token = ctx.images.token(href.replace(/^\.\//, ''))
    if (token) return `<img data-sr-img="${token}" alt="">`
  }
  const box = own.find((c) => c.name === 'text-box')
  if (box) return blocks(box.children, ctx, 0)
  const tbl = own.find((c) => c.name === 'table')
  return tbl ? table(tbl, ctx) : ''
}

function blocks(children: XChild[], ctx: Ctx, listDepth: number): string {
  let out = ''
  for (const c of children) {
    if (typeof c === 'string') continue
    switch (c.name) {
      case 'h': {
        const level = Math.min(6, Math.max(1, Number(c.attrs['text:outline-level'] ?? 1)))
        out += heading(level, inline(c.children, ctx), ctx)
        break
      }
      case 'p': {
        const p = ctx.styles.resolve(c.attrs['text:style-name'])
        const body = wrap(inline(c.children, ctx), { ...p, bold: p.heading ? false : p.bold })
        if (p.heading) {
          out += heading(Math.min(6, p.heading), body, ctx)
        } else {
          const style = p.align ? ` style="text-align:${p.align}"` : ''
          out += body.trim() ? `<p${style}>${body}</p>` : '<p><br></p>'
        }
        break
      }
      case 'list': {
        const ordered = ctx.styles.ordered(c.attrs['text:style-name'], listDepth)
        const tag = ordered ? 'ol' : 'ul'
        const items = c.children
          .filter((i): i is XNode => typeof i !== 'string' && (i.name === 'list-item' || i.name === 'list-header'))
          .map((i) => `<li>${blocks(i.children, ctx, listDepth + 1).replace(/^<p>([\s\S]*?)<\/p>/, '$1')}</li>`)
        out += `<${tag}>${items.join('')}</${tag}>`
        break
      }
      case 'table':
        out += table(c, ctx)
        break
      case 'frame':
        out += frame(c, ctx)
        break
      case 'section':
      case 'index-body':
      case 'table-of-content':
      case 'alphabetical-index':
      case 'illustration-index':
      case 'bibliography':
        out += blocks(c.children, ctx, listDepth)
        break
      case 'sequence-decls':
      case 'variable-decls':
      case 'user-field-decls':
      case 'tracked-changes':
      case 'forms':
      case 'index-title-template':
      case 'table-of-content-source':
        break
      default:
        // Unknown block: kept for its text.
        if (c.children.length) out += blocks(c.children, ctx, listDepth) || `<p>${inline(c.children, ctx)}</p>`
    }
  }
  return out
}

function table(node: XNode, ctx: Ctx): string {
  const rows: string[] = []
  const walk = (n: XNode, header: boolean) => {
    for (const c of n.children) {
      if (typeof c === 'string') continue
      if (c.name === 'table-row') {
        const cells = c.children
          .filter((x): x is XNode => typeof x !== 'string' && (x.name === 'table-cell' || x.name === 'covered-table-cell'))
          .filter((x) => x.name === 'table-cell')
          .map((x) => {
            const span = Number(x.attrs['table:number-columns-spanned'] ?? 1)
            const rowSpan = Number(x.attrs['table:number-rows-spanned'] ?? 1)
            const tag = header ? 'th' : 'td'
            const attrs = (span > 1 ? ` colspan="${Math.min(span, 100)}"` : '') + (rowSpan > 1 ? ` rowspan="${Math.min(rowSpan, 1000)}"` : '')
            return `<${tag}${attrs}>${blocks(x.children, ctx, 0)}</${tag}>`
          })
        // A row repeated N times (spreadsheet-style padding) is shown once.
        rows.push(`<tr>${cells.join('')}</tr>`)
      } else if (c.name === 'table-header-rows') {
        walk(c, true)
      } else if (c.name === 'table-rows' || c.name === 'table-row-group') {
        walk(c, header)
      }
    }
  }
  walk(node, false)
  return `<div class="sr-scroll-x"><table>${rows.join('')}</table></div>`
}

function notesHtml(notes: string[]): string {
  if (!notes.length) return ''
  return `<hr><ol class="sr-footnotes">${notes
    .map((n, i) => `<li id="odf-note-${i + 1}">${n} <a href="#odf-ref-${i + 1}">↩</a></li>`)
    .join('')}</ol>`
}

async function load(src: ZipSource): Promise<{ content: XNode; ctx: Ctx; meta: XNode }> {
  if (!src.names.includes('content.xml')) throw new Error('This document has no content (content.xml is missing)')
  const files = await src.read(['content.xml', 'styles.xml', 'meta.xml'])
  const content = parseDocXml(xmlText(files['content.xml']))
  const styles = new Styles()
  styles.add(parseDocXml(xmlText(files['styles.xml'])))
  styles.add(findFirst(content, 'automatic-styles'))
  return { content, ctx: { styles, images: new ImageCollector(src), notes: [], toc: [] }, meta: parseDocXml(xmlText(files['meta.xml'])) }
}

function titleOf(meta: XNode): string | undefined {
  const t = findFirst(meta, 'title')
  return t ? textContent(t).trim() || undefined : undefined
}

export async function odtToHtml(src: ZipSource): Promise<DocResult> {
  const { content, ctx, meta } = await load(src)
  const body = findFirst(content, 'text')
  if (!body) throw new Error('This is not a text document')
  const html = blocks(body.children, ctx, 0) + notesHtml(ctx.notes)
  return { html, images: await ctx.images.load(), title: titleOf(meta), toc: ctx.toc }
}

/** ODP: one reading page per `draw:page`; see `renderSlides`. */
export async function odpToHtml(src: ZipSource): Promise<{ html: string; images: DocResult['images']; slides: number; title?: string }> {
  const { content, ctx, meta } = await load(src)
  const presentation = findFirst(content, 'presentation')
  if (!presentation) throw new Error('This is not a presentation')
  const pages = presentation.children.filter((c): c is XNode => typeof c !== 'string' && c.name === 'page')
  if (!pages.length) throw new Error('This presentation has no slides')

  const slides: Slide[] = pages.map((page) => {
    let title = ''
    const parts: { y: number; x: number; html: string }[] = []
    for (const shape of page.children) {
      if (typeof shape === 'string' || shape.name === 'notes' || shape.name === 'forms') continue
      const cls = shape.attrs['presentation:class'] ?? ''
      if (cls === 'page-number' || cls === 'date-time' || cls === 'footer' || cls === 'header') continue
      const html = shape.name === 'frame' ? frame(shape, ctx) : shape.name === 'g' ? blocks(shape.children, ctx, 0) : findFirst(shape, 'p') ? blocks(shape.children.filter((c): c is XNode => typeof c !== 'string' && c.name !== 'enhanced-geometry'), ctx, 0) : ''
      if (!html.trim()) continue
      if (!title && cls === 'title') {
        title = html.replace(/<\/?(p|h\d)[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
        continue
      }
      parts.push({ y: parseFloat(shape.attrs['svg:y'] ?? '0') || 0, x: parseFloat(shape.attrs['svg:x'] ?? '0') || 0, html })
    }
    parts.sort((a, b) => a.y - b.y || a.x - b.x)
    const notesNode = page.children.find((c): c is XNode => typeof c !== 'string' && c.name === 'notes')
    let notes = ''
    if (notesNode) {
      for (const f of notesNode.children) {
        if (typeof f === 'string' || f.name !== 'frame') continue
        if ((f.attrs['presentation:class'] ?? '') === 'notes') notes += frame(f, ctx)
      }
    }
    return { title, body: parts.map((p) => p.html).join(''), notes }
  })
  return { html: renderSlides(slides) + notesHtml(ctx.notes), images: await ctx.images.load(), slides: slides.length, title: titleOf(meta) }
}
