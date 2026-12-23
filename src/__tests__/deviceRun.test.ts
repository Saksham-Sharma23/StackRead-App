import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { useReaderTap, TAP_ANSWER_MS } from '../store/readerTap.ts'
import { parseViewerMessage } from '../renderers/webview/viewerMessage.ts'
import { markdownToHtml } from '../renderers/webview/markdown.ts'
import { targetOf } from '../components/pageScrub.ts'

/**
 * Fixes from the first run on a phone (2026-12-15): what was seen there, pinned.
 * Behaviour where the code runs in Node, structure where it needs a device.
 */

function source(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
}

/* -------------------------------------------- taps inside a WebView page */

function resetTap() {
  useReaderTap.setState({ n: 0, x: -1, y: -1, answerer: null, pending: null, last: null })
}

test('a tap with no WebView page on screen acts at once', () => {
  resetTap()
  let acted = 0
  useReaderTap.getState().tap(10, 20, () => acted++)
  assert.equal(acted, 1)
  assert.equal(useReaderTap.getState().n, 1)
})

test('a WebView page that takes the tap keeps the bars as they are', () => {
  resetTap()
  useReaderTap.getState().setAnswerer('f1')
  let acted = 0
  useReaderTap.getState().tap(10, 20, () => acted++)
  assert.equal(acted, 0, 'the reader waits for the page')
  const { n, x, y } = useReaderTap.getState()
  assert.deepEqual([x, y], [10, 20], 'the page is told where')
  useReaderTap.getState().answer(n, true)
  assert.equal(acted, 0, 'a link or tab was clicked: no bars')
})

test('a tap on plain content still shows or hides the bars', () => {
  resetTap()
  useReaderTap.getState().setAnswerer('f1')
  let acted = 0
  useReaderTap.getState().tap(10, 20, () => acted++)
  useReaderTap.getState().answer(useReaderTap.getState().n, false)
  assert.equal(acted, 1)
  useReaderTap.getState().answer(useReaderTap.getState().n, false)
  assert.equal(acted, 1, 'an answer counts once')
})

test('a page that never answers cannot swallow a tap', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    resetTap()
    useReaderTap.getState().setAnswerer('f1')
    let acted = 0
    useReaderTap.getState().tap(10, 20, () => acted++)
    mock.timers.tick(TAP_ANSWER_MS - 1)
    assert.equal(acted, 0)
    mock.timers.tick(1)
    assert.equal(acted, 1)
    // A late answer after the timeout does nothing.
    useReaderTap.getState().answer(1, false)
    assert.equal(acted, 1)
  } finally {
    mock.timers.reset()
  }
})

test('only the page that registered can stop answering', () => {
  resetTap()
  useReaderTap.getState().setAnswerer('a')
  useReaderTap.getState().setAnswerer('b')
  useReaderTap.getState().clearAnswerer('a')
  assert.equal(useReaderTap.getState().answerer, 'b', 'a neighbour unmounting leaves the page on screen in charge')
})

test('the page clicks what is under the tap and answers; the host forwards it', () => {
  const viewer = source('renderers/webview/viewer/viewer.js')
  assert.ok(viewer.includes("else if (msg.type === 'tap') hostTap(msg);"))
  assert.match(viewer, /document\.elementFromPoint\(/)
  assert.match(viewer, /post\(\{ type: 'tapResult', id: msg\.id, handled: handled \}\)/)
  const renderer = source('renderers/WebViewRenderer.tsx')
  assert.ok(renderer.includes("msg.type === 'tapResult'"))
  assert.ok(renderer.includes('setAnswerer(id)'))
  assert.match(source('components/HorizontalPager.tsx'), /runOnJS\(onTap\)\(e\.x, e\.y\)/)
  const parsed = parseViewerMessage(JSON.stringify({ type: 'tapResult', id: 3, handled: true }))
  assert.equal(parsed?.id, 3)
  assert.equal(parsed?.handled, true)
  assert.equal(parseViewerMessage(JSON.stringify({ type: 'tapResult', id: 'x', handled: 'yes' }))?.handled, undefined)
})

/* ------------------------------------------------------ the scrollbar */

test('the scrollbar seeks from a drag, never from a finger landing near the edge', () => {
  const src = source('components/ScrollPageIndicator.tsx')
  const pan = src.slice(src.indexOf('const pan = Gesture.Pan()'))
  assert.ok(!/\.onBegin\(/.test(pan.slice(0, 1500)), 'onBegin fires on touch-down')
  assert.match(pan, /\.onStart\(\(e\) => \{\s*grabbed\.value = true/)
  assert.match(pan, /if \(!grabbed\.value\) return/, 'a touch that never dragged does not commit a page')
})

/* ------------------------------------------------------------- board */

test('the board has a strip behind the status bar and keeps clear of side insets', () => {
  const board = source('screens/LibraryScreen.tsx')
  assert.ok(board.includes('<NavBarScrim theme={theme} edge="top" />'))
  assert.ok(board.includes('paddingLeft: insets.left'))
  assert.ok(board.includes('paddingRight: insets.right'))
  assert.ok(board.includes('keyboardShouldPersistTaps="handled"'), 'one tap opens a search result')
})

/* ---------------------------------------------------- documents */

test('Markdown front matter is metadata, not a heading', () => {
  const html = markdownToHtml('---\ntitle: Formatting Guide\n---\n\n# Real\n')
  assert.ok(!html.includes('title:'))
  assert.match(html, /<h1[^>]*>Real<\/h1>/)
  const rules = markdownToHtml('---\n\nBetween two rules.\n\n---\n')
  assert.match(rules, /<hr/, 'a rule, a paragraph and a rule are still Markdown')
  assert.ok(rules.includes('Between two rules.'))
})

test('Word Title and Subtitle become headings; an empty text file says so', () => {
  const prepare = source('renderers/webview/prepare.ts')
  assert.ok(prepare.includes("\"p[style-name='Title'] => h1:fresh\""))
  assert.ok(prepare.includes("content: 'This file is empty.'"))
})

test('a short document fills the screen with its page', () => {
  // By CSS now, to the foot of the screen: a sheet's worth still stopped short on a tall phone.
  assert.match(source('renderers/webview/viewerHtml.ts'), /#paper \{[^}]*min-height: 100vh;/)
})

test('the password field is not called a PDF password on a Word or Excel file', () => {
  assert.ok(!source('components/PdfPasswordPrompt.tsx').includes('accessibilityLabel="PDF password"'))
})

test('PDF search highlights are centred with a page narrower than the widest', () => {
  const patch = readFileSync('patches/react-native-pdf+7.0.5.patch', 'utf8')
  assert.ok(patch.includes('+            float dx = Math.max(0f, (getWidth() * getZoom() - pageWidth) / 2f);'))
  assert.ok(patch.includes('+            canvas.translate(-dx, 0);'), 'the canvas is put back for the next layer')
})

/* ------------------------------------------------- the page bar seeks */

test("Folio's page bar is a control: drag or tap goes to a page, or to a file without pages", () => {
  const folio = source('looks/folio.tsx')
  assert.ok(folio.includes('<PageScrubber'), 'the capsule draws the scrubber, not a static bar')
  const scrubber = source('components/PageScrubber.tsx')
  assert.match(scrubber, /Gesture\.Exclusive\(pan, tap\)/)
  assert.ok(scrubber.includes('usePageNav.getState().requestJump(fileId, target)'), 'the same jump as Go to page')
  assert.ok(scrubber.includes('onPickFile(target - 1)'), 'a document without pages picks a file on release')
  assert.ok(scrubber.includes("accessibilityRole: 'adjustable'"), 'TalkBack can step it')
  // The reader keeps its bars up while a finger holds it, and the group stays the group.
  const reader = source('screens/ReaderScreen.tsx')
  assert.ok(reader.includes('onPickFile={setIndex}'))
  assert.ok(reader.includes('onSeekingChange={setSeeking}'))
})

test('a touch at fraction f is page round(f × n), the inverse of drawing page p at p / n', () => {
  // The mapping, restated: the knob must land where the finger is.
  const target = targetOf
  for (const n of [2, 7, 30, 151]) {
    for (let p = 1; p <= n; p++) assert.equal(target(p / n, n), p)
  }
  assert.equal(target(0, 30), 1, 'the left end is page 1, never 0')
  assert.equal(target(1, 30), 30)
  assert.ok(source('components/PageScrubber.tsx').includes('targetOf(f, count)'), 'the scrubber uses this function')
})

test('every look has a page bar you can drag: Folio, the shared layout, Classic', () => {
  const layout = source('looks/layout.tsx')
  assert.ok(layout.includes('usePageScrub({ fileId, fileIndex: index, fileCount: files.length, swipe, onPickFile, onSeekingChange })'))
  assert.ok(layout.includes('<ScrubArea scrub={scrub}'), 'the scrub row is the touch target')
  const classic = source('looks/classicReader.tsx')
  assert.ok(classic.includes('<PageScrubber'), 'Classic gains a page bar above its dots')
  assert.ok(classic.includes('<PageDots'), 'and keeps the dots for the group')
  // Between files the bar still follows a swipe in progress, as it did.
  assert.match(source('components/PageScrubber.tsx'), /\(swipe\.value \+ 1\) \/ countSv\.value/)
  assert.ok(source('looks/folio.tsx').includes('swipe={swipe}'))
})
