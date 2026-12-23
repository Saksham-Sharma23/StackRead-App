import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

/*
 * A PDF stays sharp while it is zoomed, in and out.
 *
 * The viewer library drew nothing new until a pinch ended, and fell back to a
 * third-size copy of the page on the way out. `SharpPages`, in the patch, takes
 * the place of its loader and its cache. It is Java, so what is held here is that
 * it is really in the patch, really wired in, and agrees with the reader.
 */

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const patch = source('../patches/react-native-pdf+7.0.5.patch')
const added = patch
  .split('\n')
  .filter((line) => line.startsWith('+') && !line.startsWith('+++'))
  .map((line) => line.slice(1))
  .join('\n')

const constant = (name: string) => {
  const value = new RegExp(`static final (?:float|int) ${name} = ([\\d.]+)f?;`).exec(added)?.[1]
  assert.ok(value, `${name} is in the patch`)
  return Number(value)
}

test('the page is redrawn during a pinch, not only after it', () => {
  assert.ok(added.includes('private final SharpPages sharpPages = SharpPages.install(this);'))
  // Every frame of a pinch and of a double-tap zoom goes through this.
  assert.match(added, /public void zoomCenteredTo\(float zoom, PointF pivot\) \{\s*super\.zoomCenteredTo\(zoom, pivot\);\s*sharpPages\.load\(pivot\.x, pivot\.y\);/)
  // And everything else that moves the page through this, with no call to the library's own.
  assert.match(added, /public void loadPages\(\) \{\s*sharpPages\.load\(/)
  assert.ok(!added.includes('super.loadPages'))
})

test('its steps of zoom reach as close as the reader allows', () => {
  const maxScale = Number(/maxScale=\{([\d.]+)\}/.exec(source('renderers/PdfRenderer.tsx'))?.[1])
  assert.ok(maxScale > 1)
  assert.ok(constant('STEP') ** constant('LAST_LEVEL') >= maxScale)
  assert.ok(constant('LAST_LEVEL') <= 7, 'a step is three bits of a tile id')
})

test('search highlights are still drawn on a page that has no tiles', () => {
  // The library calls onDrawAll only for pages with a part, so whole pages are handed over as parts.
  assert.ok(added.includes('List<PagePart> parts = new ArrayList<>(pages.values());'))
  assert.match(added, /getThumbnails\(\) \{\s*return Collections\.emptyList\(\);/)
})

test('a release build keeps it: it reaches package-private parts of the library', () => {
  assert.ok(added.includes('package com.github.barteksc.pdfviewer;'))
  assert.ok(source('../scripts/tune-gradle.mjs').includes('-keep class com.github.barteksc.** { *; }'))
})
