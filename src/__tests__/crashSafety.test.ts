import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

/*
 * AUDIT4 A7–A12: the crash paths that do not reduce to a pure function.
 *
 * The modules involved import React Native, `expo-file-system`, MMKV or
 * `react-native-pdf`, none of which load under Node, so — as elsewhere in this
 * suite — the source is read and the structure that carries each property is
 * pinned. The pure halves are tested for real in `pdfiumLease.test.ts`,
 * `snippet.test.ts` and `zipWorklet.test.ts`.
 */

function source(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
}

test('A7: a snippet reads a bounded prefix, never the whole file', () => {
  const hook = source('components/useSnippet.ts')
  assert.doesNotMatch(hook, /\.text\(\)/, 'the whole file must not be read as a string for a preview')
  assert.ok(/source\.open\(FileMode\.ReadOnly\)/.test(hook))
  assert.ok(/handle\.readBytes\(SNIPPET_READ_BYTES\)/.test(hook), 'the read must be capped at the snippet size')
  assert.ok(/finally \{\s*handle\.close\(\)/.test(hook), 'the handle must be closed whatever happens')
})

test('A8: a closing reader waits for a loading PDF before unmounting', () => {
  const app = source('../App.tsx')
  const closed = app.slice(app.indexOf('const handleClosed'), app.indexOf('const handleReaderCrash'))
  /*
   * The unmount must come after the wait. It no longer follows it directly:
   * AUDIT5 A6 put a check between them, so a close does not tear down a
   * reader opened while it was under way. Matched as "inside the callback,
   * after the wait" rather than "the first statement", which is what broke.
   */
  assert.ok(
    /whenPdfiumSettled\(PDF_CLOSE_GRACE_MS\)\.then\(\(\) => \{[^}]*setReading\(null\)/.test(closed),
    'the reader must not be unmounted while pdfium is mid-load',
  )

  // And the invisible, still-mounted reader must not take touches meanwhile.
  const transition = source('components/ReaderTransition.tsx')
  assert.ok(/pointerEvents=\{closing \? 'none' : 'auto'\}/.test(transition))
})

test('A8: the PDF renderer settles its lease only after loading', () => {
  const reader = source('renderers/PdfRenderer.tsx')
  const load = reader.slice(reader.indexOf('const handleLoadComplete'))
  assert.ok(/setReady\(true\)\s*\n\s*markSettled\(\)/.test(load), 'a loaded document must settle its lease')
  /*
   * The settle must come first in the error path. It was pinned as the line
   * directly before `setError`; AUDIT5 A16 put the password branch between
   * them, and that branch is a failed load too. Asserted as "before both".
   */
  const onError = reader.slice(reader.indexOf('const handleError'), reader.indexOf('const handlePassword'))
  const settle = onError.indexOf('leaseRef.current?.markSettled()')
  assert.ok(
    settle > 0 && settle < onError.indexOf('isPasswordError(e)') && settle < onError.indexOf('setError('),
    'a document that failed to load is not loading either',
  )
})

test('A8: the factory waits for its first page before unmounting, capture or not', () => {
  const factory = source('components/PdfCoverFactory.tsx')
  const loaded = factory.slice(factory.indexOf('const handleLoaded'), factory.indexOf('const handleError'))
  const settle = loaded.indexOf('setTimeout(resolve, SETTLE_MS)')
  const skip = loaded.indexOf('if (abandonRef.current')
  assert.ok(settle > 0 && skip > settle, 'a drained capture must still let pdfium finish page one')
})

test('A9: a dead WebView renderer is replaced, once', () => {
  const renderer = source('renderers/WebViewRenderer.tsx')
  assert.ok(/onRenderProcessGone=\{handleRenderProcessGone\}/.test(renderer))
  assert.ok(/key=\{webKey\}/.test(renderer), 'the WebView must be remountable')

  const handler = renderer.slice(
    renderer.indexOf('const handleRenderProcessGone'),
    renderer.indexOf('const handleMessage'),
  )
  assert.match(handler, /startAgain\(\)/)
  const startAgain = renderer.slice(renderer.indexOf('const startAgain'), renderer.indexOf('const retryOpen'))
  assert.ok(/setRendered\(false\)/.test(startAgain), 'nothing may keep talking to the dead view')
  assert.ok(/rendererDeaths\.current > MAX_RENDERER_RESTARTS/.test(handler), 'a second death must not loop')
  assert.ok(
    /restRef\.current = source\.rest/.test(handler) && /loadRestRef\.current = source\.loadRest/.test(handler),
    'the fresh viewer must be re-fed the rest of the document',
  )
  assert.ok(/setWebKey\(\(k\) => k \+ 1\)/.test(startAgain))

  /*
   * AUDIT7 R11: at the place saved now. The copy of the document inside the page's
   * HTML has the place from when the file was opened, so it is dropped.
   */
  assert.ok(startAgain.includes('setInlinedPayload(null)') && startAgain.includes('inlineUntouchedRef.current = false'))
  assert.ok(startAgain.includes('scroll: getScroll(file.id)') && startAgain.includes('anchor: getAnchor(file.id)'))
  // And a page that then worked for a while is not on its last chance for good.
  assert.match(handler, /at - lastDeath\.current > RESTART_FORGIVEN_MS\) rendererDeaths\.current = 0/)
})

test('A10: render errors are contained at the root and in the reader', () => {
  const app = source('../App.tsx')
  assert.ok(/<ErrorBoundary name="root"[\s\S]{0,120}<Root \/>/.test(app), 'the app root must be wrapped')
  assert.ok(
    /<ErrorBoundary\s+name="reader"[\s\S]{0,400}<ReaderScreen /.test(app),
    'the reader must have its own boundary, so a bad file closes the reader, not the app',
  )
  assert.ok(/onError=\{handleReaderCrash\}/.test(app))
  assert.ok(/^installCrashLog\(\)$/m.test(app), 'fatal errors must be recorded from module scope')

  const log = source('ui/crashLog.ts')
  assert.ok(
    /noteError\(error, 'global', isFatal === true\)\s*\n\s*previous\(error, isFatal\)/.test(log),
    'the record must be written before the default handler ends the process',
  )
})

test('A11: comics and archives are budgeted before anything is decompressed', () => {
  const prepare = source('renderers/webview/prepare.ts')

  /*
   * A comic has no limit on the whole since AUDIT7 R5: its pages are fetched as
   * the reader comes near them, and the page holds a bounded number at once
   * (viewerPictures.test.ts). A single page is still checked by its declared
   * size, and only pages that passed can be asked for.
   */
  const comic = prepare.slice(prepare.indexOf('async function prepareComic'), prepare.indexOf('ZIP -> a browsable listing'))
  const limit = comic.indexOf('size > MAX_COMIC_PAGE_BYTES')
  assert.ok(limit > 0 && limit < comic.indexOf('shown.set('), 'a page over the limit is never offered')
  assert.ok(comic.indexOf('shown.get(token)') < comic.indexOf('archive.unzip('), 'only offered pages are unzipped')

  const listing = prepare.slice(prepare.indexOf('async function listingFromArchive'))
  assert.ok(
    listing.indexOf('MAX_TOTAL_TEXT_PREVIEW_BYTES') < listing.indexOf('archive.unzip('),
    'the listing must choose its previews before decompressing anything',
  )

  assert.doesNotMatch(prepare, /unzipOffThread/, 'no format may unzip a whole archive')
})

test('A12: cover attempts are crash-safe and session-scoped', () => {
  const thumbs = source('storage/thumbs.ts')
  const ensure = thumbs.slice(thumbs.indexOf('export async function ensureThumbnail'))
  assert.ok(
    ensure.indexOf('beginThumbnailAttempt(entry.id)') < ensure.indexOf('extractCover('),
    'the marker must be written before the work that can kill the process',
  )
  assert.ok(/endThumbnailAttempt\(entry\.id\)\s*\n\s*release\(\)/.test(ensure), 'and cleared whatever happens')

  // A marker left by a dead process becomes a failure, so the next launch skips it.
  const sweep = thumbs.slice(thumbs.indexOf('function sweepInterruptedAttempts'))
  assert.ok(/startsWith\('thumbbusy:'\)[\s\S]{0,200}rememberFailure\(fileId\)/.test(sweep))
  assert.ok(
    /function failedBefore[\s\S]{0,200}sweepInterruptedAttempts\(\)/.test(thumbs),
    'the sweep must run before the first "has this failed" answer',
  )

  const factory = source('components/PdfCoverFactory.tsx')
  const start = factory.slice(factory.indexOf("acquirePdfium('cover')"))
  assert.ok(start.indexOf('beginThumbnailAttempt(next.id)') < start.indexOf('setTarget(next)'))
  assert.ok(/if \(outcome === 'failed'\) markThumbnailFailed\(file\.id\)/.test(factory),
    'a PDF pdfium cannot open must not be retried every visit')
})
