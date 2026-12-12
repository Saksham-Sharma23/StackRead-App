import { escapeText, findAll, findFirst, parseDocXml, textContent, type DocImage, type XNode } from './docXml.ts'
import { ImageCollector, renderParas, renderSlides, resolveZipPath, xmlText, type Para, type Slide, type ZipSource } from './docZip.ts'

/**
 * PowerPoint (.pptx) → reading pages, one per slide (AUDIT5 X3).
 *
 * Slides are taken in the order `presentation.xml` lists them. Each slide's
 * shapes are read in reading order (top to bottom, then left to right, title
 * first): text with its bullets, levels, bold/italic/underline/strike and
 * super/subscript; pictures; tables; groups. Slide numbers, dates and footers
 * are left out, and speaker notes follow each slide. See `renderSlides` for
 * why the result is a reading page rather than a picture of the slide.
 *
 * Everything is escaped as it is written; the output still goes through both
 * sanitisers.
 */

export interface SlidesResult {
  html: string
  images: DocImage[]
  slides: number
  title?: string
}

/** relationship id -> resolved part path, for one part. */
async function relsOf(src: ZipSource, part: string): Promise<Map<string, { target: string; type: string }>> {
  const dir = part.slice(0, part.lastIndexOf('/') + 1)
  const relsPath = `${dir}_rels/${part.slice(dir.length)}.rels`
  const files = await src.read([relsPath])
  const out = new Map<string, { target: string; type: string }>()
  for (const rel of findAll(parseDocXml(xmlText(files[relsPath])), 'Relationship')) {
    const id = rel.attrs.Id
    const target = rel.attrs.Target
    if (!id || !target || rel.attrs.TargetMode === 'External') continue
    out.set(id, { target: resolveZipPath(part, target), type: rel.attrs.Type ?? '' })
  }
  return out
}

function runs(p: XNode): string {
  let out = ''
  for (const c of p.children) {
    if (typeof c === 'string') continue
    if (c.name === 'br') {
      out += '<br>'
      continue
    }
    if (c.name !== 'r' && c.name !== 'fld') continue
    const t = c.children.find((x): x is XNode => typeof x !== 'string' && x.name === 't')
    let html = escapeText(t ? textContent(t) : '')
    if (!html) continue
    const rPr = c.children.find((x): x is XNode => typeof x !== 'string' && x.name === 'rPr')
    if (rPr) {
      const baseline = Number(rPr.attrs.baseline ?? 0)
      if (baseline > 0) html = `<sup>${html}</sup>`
      if (baseline < 0) html = `<sub>${html}</sub>`
      if (rPr.attrs.strike && rPr.attrs.strike !== 'noStrike') html = `<s>${html}</s>`
      if (rPr.attrs.u && rPr.attrs.u !== 'none') html = `<u>${html}</u>`
      if (rPr.attrs.i === '1' || rPr.attrs.i === 'true') html = `<em>${html}</em>`
      if (rPr.attrs.b === '1' || rPr.attrs.b === 'true') html = `<strong>${html}</strong>`
    }
    out += html
  }
  return out
}

/** A text body's paragraphs; `bulleted` is the default for body placeholders. */
function textBody(body: XNode, bulleted: boolean): string {
  const paras: Para[] = []
  for (const p of body.children) {
    if (typeof p === 'string' || p.name !== 'p') continue
    const pPr = p.children.find((x): x is XNode => typeof x !== 'string' && x.name === 'pPr')
    const level = Number(pPr?.attrs.lvl ?? 0) || 0
    const has = (name: string) => pPr?.children.some((x) => typeof x !== 'string' && x.name === name) ?? false
    let bullet: Para['bullet'] = bulleted ? 'ul' : false
    if (has('buNone')) bullet = false
    else if (has('buAutoNum')) bullet = 'ol'
    else if (has('buChar') || has('buBlip')) bullet = 'ul'
    const html = runs(p)
    if (!html.replace(/<br>/g, '').trim()) {
      if (!bullet) paras.push({ html: '', level, bullet: false })
      continue
    }
    const algn = pPr?.attrs.algn
    paras.push({ html, level, bullet, align: algn === 'ctr' ? 'center' : algn === 'r' ? 'right' : algn === 'just' ? 'justify' : undefined })
  }
  return renderParas(paras)
}

function table(tbl: XNode): string {
  const rows = tbl.children
    .filter((r): r is XNode => typeof r !== 'string' && r.name === 'tr')
    .map((r) => {
      const cells = r.children
        .filter((c): c is XNode => typeof c !== 'string' && c.name === 'tc')
        // Cells covered by a merge are skipped; the merged cell carries the span.
        .filter((c) => !c.attrs.hMerge && !c.attrs.vMerge)
        .map((c) => {
          const span = Number(c.attrs.gridSpan ?? 1)
          const rowSpan = Number(c.attrs.rowSpan ?? 1)
          const body = findFirst(c, 'txBody')
          const attrs = (span > 1 ? ` colspan="${Math.min(span, 100)}"` : '') + (rowSpan > 1 ? ` rowspan="${Math.min(rowSpan, 1000)}"` : '')
          return `<td${attrs}>${body ? textBody(body, false) : ''}</td>`
        })
      return `<tr>${cells.join('')}</tr>`
    })
  return `<div class="sr-scroll-x"><table>${rows.join('')}</table></div>`
}

interface Shape {
  y: number
  x: number
  html: string
  title: boolean
}

function shapes(tree: XNode, rels: Map<string, { target: string; type: string }>, images: ImageCollector): Shape[] {
  const out: Shape[] = []
  for (const node of tree.children) {
    if (typeof node === 'string') continue
    const off = findFirst(node, 'off')
    const y = Number(off?.attrs.y ?? 0) || 0
    const x = Number(off?.attrs.x ?? 0) || 0
    if (node.name === 'sp') {
      const ph = findFirst(node, 'ph')
      const type = ph?.attrs.type ?? (ph ? 'body' : '')
      if (type === 'sldNum' || type === 'dt' || type === 'ftr' || type === 'hdr') continue
      const body = node.children.find((c): c is XNode => typeof c !== 'string' && c.name === 'txBody')
      if (!body) continue
      const isTitle = type === 'title' || type === 'ctrTitle'
      const html = isTitle ? runsOf(body) : textBody(body, type === 'body' || type === 'obj')
      if (html.trim()) out.push({ y, x, html, title: isTitle })
    } else if (node.name === 'pic') {
      const blip = findFirst(node, 'blip')
      const rel = blip ? rels.get(blip.attrs['r:embed'] ?? blip.attrs.embed ?? '') : undefined
      const token = rel ? images.token(rel.target) : null
      if (token) out.push({ y, x, html: `<img data-sr-img="${token}" alt="">`, title: false })
    } else if (node.name === 'graphicFrame') {
      const tbl = findFirst(node, 'tbl')
      if (tbl) out.push({ y, x, html: table(tbl), title: false })
    } else if (node.name === 'grpSp') {
      // A group's children keep their own order inside the group's place.
      const inner = shapes(node, rels, images).sort(order)
      if (inner.length) out.push({ y, x, html: inner.map((s) => s.html).join(''), title: false })
    }
  }
  return out
}

/** Title text on one line: its paragraphs joined by spaces. */
function runsOf(body: XNode): string {
  return body.children
    .filter((p): p is XNode => typeof p !== 'string' && p.name === 'p')
    .map(runs)
    .filter((t) => t.trim())
    .join(' ')
    .replace(/<br>/g, ' ')
}

function order(a: Shape, b: Shape): number {
  return a.y - b.y || a.x - b.x
}

export async function pptxToHtml(src: ZipSource): Promise<SlidesResult> {
  const presPath = 'ppt/presentation.xml'
  if (!src.names.includes(presPath)) throw new Error('This is not a PowerPoint presentation (ppt/presentation.xml is missing)')
  const files = await src.read([presPath, 'docProps/core.xml'])
  const pres = parseDocXml(xmlText(files[presPath]))
  const presRels = await relsOf(src, presPath)

  const slidePaths = findAll(pres, 'sldId')
    .map((s) => presRels.get(s.attrs['r:id'] ?? s.attrs.id ?? '')?.target)
    .filter((p): p is string => !!p && src.names.includes(p))
  if (!slidePaths.length) throw new Error('This presentation has no slides')

  const images = new ImageCollector(src)
  const slides: Slide[] = []
  for (const path of slidePaths) {
    const [slideFile, rels] = await Promise.all([src.read([path]), relsOf(src, path)])
    const slide = parseDocXml(xmlText(slideFile[path]))
    const tree = findFirst(slide, 'spTree')
    const found = tree ? shapes(tree, rels, images) : []
    const title = found.find((s) => s.title)
    const rest = found.filter((s) => s !== title).sort(order)

    let notes = ''
    const notesRel = [...rels.values()].find((r) => r.type.endsWith('/notesSlide'))
    if (notesRel && src.names.includes(notesRel.target)) {
      const notesFile = await src.read([notesRel.target])
      const notesDoc = parseDocXml(xmlText(notesFile[notesRel.target]))
      for (const sp of findAll(notesDoc, 'sp')) {
        if (findFirst(sp, 'ph')?.attrs.type !== 'body') continue
        const body = findFirst(sp, 'txBody')
        if (body) notes += textBody(body, false)
      }
    }
    const sld = findFirst(slide, 'sld')
    slides.push({ title: title?.html ?? '', body: rest.map((s) => s.html).join(''), notes, hidden: sld?.attrs.show === '0' })
  }

  const core = parseDocXml(xmlText(files['docProps/core.xml']))
  const titleNode = findFirst(core, 'title')
  return {
    html: renderSlides(slides),
    images: await images.load(),
    slides: slides.length,
    title: titleNode ? textContent(titleNode).trim() || undefined : undefined,
  }
}
