import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { pdfHighlights } from '../renderers/pdfHighlights.ts'
import type { SearchHit } from '../search/types.ts'

/*
 * AUDIT5: search matches drawn on PDF pages. The geometry conversion is pure
 * and tested here; the drawing is the patched react-native-pdf view's, pinned
 * by structure below (it is native and runs only on a device).
 */

const hit = (page: number, rect: [number, number, number, number], size = { width: 600, height: 800 }): SearchHit => ({
  fileId: 'f',
  charOffset: 0,
  length: 4,
  context: '',
  contextOffset: 0,
  page,
  rects: [{ left: rect[0], top: rect[1], right: rect[2], bottom: rect[3] }],
  pageSize: size,
})

test('rects become fractions of their page, flipped to a top-left origin, on 0-based pages', () => {
  // PDF points: origin bottom-left, so top (700) is above bottom (680).
  const json = pdfHighlights([hit(3, [60, 700, 120, 680])], -1)
  assert.deepEqual(JSON.parse(json), [{ page: 2, current: false, rects: [[0.1, 0.125, 0.2, 0.15]] }])
})

test('the current match is its own entry, so the view can draw it more strongly', () => {
  const parsed = JSON.parse(pdfHighlights([hit(1, [0, 800, 60, 780]), hit(1, [0, 400, 60, 380])], 1))
  assert.equal(parsed.length, 2)
  assert.deepEqual(parsed.map((e: { current: boolean }) => e.current).sort(), [false, true])
})

test('nothing to draw is an empty string, and hits without geometry are skipped', () => {
  assert.equal(pdfHighlights([], -1), '')
  const noSize = { ...hit(1, [0, 1, 2, 0]), pageSize: undefined }
  assert.equal(pdfHighlights([noSize], 0), '')
})

test('rects are clamped to their page', () => {
  const [entry] = JSON.parse(pdfHighlights([hit(1, [-20, 900, 700, -10])], -1))
  assert.deepEqual(entry.rects[0], [0, 0, 1, 1])
})

test('the patched view draws them without reloading, and the text module sends page sizes', () => {
  const patch = readFileSync(new URL('../../patches/react-native-pdf+7.0.5.patch', import.meta.url), 'utf8')
  assert.ok(patch.includes('+   highlights: ?string,'), 'declared in the codegen spec, or Fabric drops it')
  assert.ok(patch.includes('@ReactProp(name = "highlights")'))
  assert.ok(patch.includes('.onDrawAll(highlightLayer)'))
  // Not in drawPdf's config signature: a change redraws, it never reloads.
  const view = readFileSync(new URL('../../node_modules/react-native-pdf/android/src/main/java/org/wonday/pdf/PdfView.java', import.meta.url), 'utf8')
  const config = view.slice(view.indexOf('String config = this.path'), view.indexOf('if (config.equals(this.loadedConfig)'))
  assert.doesNotMatch(config, /highlight/)
  assert.ok(view.includes('invalidate();'))

  const kotlin = readFileSync(new URL('../../modules/pdf-text/android/src/main/java/expo/modules/pdftext/PdfTextModule.kt', import.meta.url), 'utf8')
  assert.ok(kotlin.includes('"pageWidth" to pageWidth') && kotlin.includes('val pageWidth = page.getPageWidthPoint()'))

  const renderer = readFileSync(new URL('../renderers/PdfRenderer.tsx', import.meta.url), 'utf8')
  assert.ok(renderer.includes('highlights={highlights}'))
})
