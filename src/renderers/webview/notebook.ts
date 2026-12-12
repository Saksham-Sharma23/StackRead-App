import { base64ToBytes, escapeText, type DocImage, type DocResult } from './docXml.ts'
import { markdownToHtml } from './markdown.ts'

/**
 * Jupyter notebook (.ipynb) → HTML (AUDIT5 X3).
 *
 * A notebook is JSON: a list of cells. Markdown cells go through the same
 * Markdown renderer as a .md file; code cells are shown as code, with their
 * execution count, followed by their outputs: text streams, plain-text
 * results, errors (ANSI colour codes stripped) and PNG/JPEG/GIF images, which
 * are delivered as image tokens like every other picture. HTML and JavaScript
 * outputs are never rendered as markup: an HTML output shows its plain-text
 * form when the notebook has one, and nothing runs. SVG outputs are skipped,
 * as SVG is everywhere else outside a sanitised chapter.
 *
 * Notebook formats 3 and 4 both parse (v3 nests cells under `worksheets`, and
 * calls outputs' text `text` rather than `data`).
 */

/** The largest single output image kept, and the total, in bytes. */
const MAX_IMAGE_BYTES = 8_000_000
const MAX_TOTAL_IMAGE_BYTES = 24_000_000
/** Longest text output kept per cell: a training log can be megabytes. */
const MAX_OUTPUT_CHARS = 20_000

type Json = Record<string, unknown>

function joinSource(value: unknown): string {
  if (Array.isArray(value)) return value.map(String).join('')
  return typeof value === 'string' ? value : ''
}

/** Strips ANSI escape sequences, which tracebacks are full of. */
function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
}

function clip(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text
  return `${text.slice(0, MAX_OUTPUT_CHARS)}\n… (${(text.length - MAX_OUTPUT_CHARS).toLocaleString('en')} more characters not shown)`
}

export function notebookToHtml(json: string): DocResult {
  let doc: Json
  try {
    doc = JSON.parse(json) as Json
  } catch {
    throw new Error('This notebook is not valid JSON')
  }
  if (!doc || typeof doc !== 'object') throw new Error('This notebook is empty')

  const worksheets = Array.isArray(doc.worksheets) ? (doc.worksheets as Json[]) : null
  const cells: Json[] = Array.isArray(doc.cells)
    ? (doc.cells as Json[])
    : worksheets
      ? worksheets.flatMap((w) => (Array.isArray(w.cells) ? (w.cells as Json[]) : []))
      : []
  if (!cells.length) throw new Error('This notebook has no cells')

  const meta = (doc.metadata ?? {}) as Json
  const language =
    ((meta.language_info as Json | undefined)?.name as string | undefined) ??
    ((meta.kernelspec as Json | undefined)?.language as string | undefined) ??
    ''

  const images: DocImage[] = []
  let imageBytes = 0
  const addImage = (mime: string, data: unknown): string => {
    const text = joinSource(data)
    if (!text) return ''
    const bytes = base64ToBytes(text)
    if (bytes.length > MAX_IMAGE_BYTES || imageBytes + bytes.length > MAX_TOTAL_IMAGE_BYTES) {
      return '<p class="sr-nb-note">(An image too large to show)</p>'
    }
    imageBytes += bytes.length
    const token = `sr-img-${images.length}`
    images.push({ token, mime, bytes })
    return `<img data-sr-img="${token}" alt="">`
  }

  const parts: string[] = []
  for (const cell of cells) {
    const type = cell.cell_type
    const source = joinSource(cell.source ?? cell.input)
    if (type === 'markdown') {
      parts.push(`<div class="sr-nb-md">${markdownToHtml(source)}</div>`)
    } else if (type === 'raw') {
      if (source.trim()) parts.push(`<pre class="sr-nb-raw">${escapeText(source)}</pre>`)
    } else if (type === 'heading') {
      // Format 3 had heading cells.
      const level = Math.min(6, Math.max(1, Number(cell.level) || 1))
      parts.push(`<h${level}>${escapeText(source)}</h${level}>`)
    } else if (type === 'code') {
      const count = cell.execution_count ?? cell.prompt_number
      const label = typeof count === 'number' ? `In [${count}]` : 'In [ ]'
      const outputs = Array.isArray(cell.outputs) ? (cell.outputs as Json[]) : []
      const rendered = outputs.map((o) => renderOutput(o, addImage)).filter(Boolean).join('')
      parts.push(
        `<div class="sr-nb-cell"><div class="sr-nb-label">${label}</div>` +
          `<pre class="sr-nb-code"><code${language ? ` class="language-${escapeText(language)}"` : ''}>${escapeText(source)}</code></pre>` +
          (rendered ? `<div class="sr-nb-out">${rendered}</div>` : '') +
          '</div>',
      )
    }
  }

  const title = cells
    .map((c) => (c.cell_type === 'markdown' ? /^\s*#\s+(.+)$/m.exec(joinSource(c.source))?.[1] : undefined))
    .find(Boolean)
  return { html: parts.join('\n'), images, title: title?.trim() }
}

function renderOutput(o: Json, addImage: (mime: string, data: unknown) => string): string {
  const kind = o.output_type
  if (kind === 'stream') {
    const text = joinSource(o.text)
    return text ? `<pre class="sr-nb-stream${o.name === 'stderr' ? ' sr-nb-stderr' : ''}">${escapeText(clip(stripAnsi(text)))}</pre>` : ''
  }
  if (kind === 'error' || kind === 'pyerr') {
    const trace = Array.isArray(o.traceback) ? (o.traceback as unknown[]).map(String).join('\n') : `${o.ename ?? ''}: ${o.evalue ?? ''}`
    return `<pre class="sr-nb-error">${escapeText(clip(stripAnsi(trace)))}</pre>`
  }
  // execute_result, display_data (v4) and pyout (v3).
  const data = (o.data ?? o) as Json
  for (const [mime, key] of [
    ['image/png', 'png'],
    ['image/jpeg', 'jpeg'],
    ['image/gif', 'gif'],
  ] as const) {
    const value = data[mime] ?? data[key]
    if (value) return addImage(mime, value)
  }
  const plain = joinSource(data['text/plain'] ?? data.text)
  if (plain) return `<pre class="sr-nb-result">${escapeText(clip(stripAnsi(plain)))}</pre>`
  if (data['text/html'] || data.html) return '<p class="sr-nb-note">(An HTML output, not shown)</p>'
  return ''
}
