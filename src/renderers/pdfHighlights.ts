import type { SearchHit } from '../search/types'

/**
 * Search matches as the PDF view draws them (AUDIT5: highlighted matches).
 *
 * pdfium gives each match's rectangles in page points with the origin at the
 * bottom left, the PDF convention. The patched view draws on each page's
 * canvas with the origin at the top left and knows the page only by its size
 * on screen. So each rect becomes fractions of its page, flipped vertically,
 * and pages become 0-based, as the view numbers them. The current match is
 * its own entry, drawn in a stronger colour.
 *
 * JSON, because the view takes it as one string prop: a prop change redraws
 * without reloading the document (it is not part of the patched drawPdf's
 * config). '' when there is nothing to draw. Pure, so the tests run it.
 */
export function pdfHighlights(hits: readonly SearchHit[], current: number): string {
  const pages = new Map<string, { page: number; current: boolean; rects: number[][] }>()
  hits.forEach((hit, i) => {
    if (!hit.page || !hit.rects?.length || !hit.pageSize) return
    const { width, height } = hit.pageSize
    if (!(width > 0 && height > 0)) return
    const isCurrent = i === current
    const key = `${hit.page}:${isCurrent}`
    let entry = pages.get(key)
    if (!entry) {
      entry = { page: hit.page - 1, current: isCurrent, rects: [] }
      pages.set(key, entry)
    }
    for (const r of hit.rects) {
      const clamp = (v: number) => Math.min(1, Math.max(0, v))
      const left = clamp(Math.min(r.left, r.right) / width)
      const right = clamp(Math.max(r.left, r.right) / width)
      const top = clamp(1 - Math.max(r.top, r.bottom) / height)
      const bottom = clamp(1 - Math.min(r.top, r.bottom) / height)
      // Four decimals: a thousandth of a page is under a pixel on any phone.
      entry.rects.push([left, top, right, bottom].map((v) => Math.round(v * 10000) / 10000))
    }
  })
  return pages.size ? JSON.stringify([...pages.values()]) : ''
}
