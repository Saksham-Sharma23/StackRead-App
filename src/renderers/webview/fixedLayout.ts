/**
 * Fixed-layout EPUB pages (AUDIT5 X3): the size each page was designed at.
 *
 * A pre-paginated page declares it in a viewport `<meta>`
 * (`width=1200, height=1600`); older books declare one size for the whole
 * book (`rendition:viewport`), and some pages are a single SVG whose
 * `viewBox` is the size. `epub.ts` wraps the page in a box of that size and
 * the viewer scales the box to the screen.
 *
 * Imports nothing that needs a device, so the tests run it directly.
 */
import { matchTag } from './markup.ts'

export interface PageSize {
  w: number
  h: number
}

/** `width=1200, height=1600` → a size, or null. */
export function parseViewport(content: string | undefined): PageSize | null {
  if (!content) return null
  const w = /width\s*=\s*([\d.]+)/i.exec(content)?.[1]
  const h = /height\s*=\s*([\d.]+)/i.exec(content)?.[1]
  const size = { w: Math.round(Number(w)), h: Math.round(Number(h)) }
  // Bounded: a page is never smaller than a stamp or larger than a poster.
  return size.w >= 16 && size.h >= 16 && size.w <= 10_000 && size.h <= 10_000 ? size : null
}

/** A fixed-layout page's size from its viewport `<meta>`. */
export function viewportOf(raw: string): PageSize | null {
  const meta = matchTag(raw, 'meta', /\bname\s*=\s*["']viewport["'][^>]*>/i)?.input
  return parseViewport(meta ? /\bcontent\s*=\s*["']([^"']*)["']/i.exec(meta)?.[1] : undefined)
}

/** A page that is one SVG: its `viewBox` size. */
export function svgSizeOf(body: string): PageSize | null {
  const box = matchTag(body, 'svg', /\bviewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i)
  return box ? parseViewport(`width=${box[1]}, height=${box[2]}`) : null
}

/** A page's `<body>` classes, kept to plain class names. */
export function bodyClassOf(raw: string): string {
  return (matchTag(raw, 'body', /\sclass\s*=\s*["']([^"']*)["']/i)?.[1] ?? '')
    .split(/\s+/)
    .filter((c) => /^[A-Za-z_][\w-]*$/.test(c))
    .join(' ')
}
