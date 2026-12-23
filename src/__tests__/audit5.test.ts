import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

/*
 * AUDIT5 A1–A6, the parts that live in components and native-facing modules.
 *
 * Those cannot run under Node, so, as elsewhere in this suite, these check
 * the structure that makes each fix hold. The pure halves (Markdown, encoding
 * detection, reorder by id) have behavioural tests of their own.
 */

function source(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
}

/* ------------------------------------------------------------ A1 comics */

test('A1: comic pages are fetched as they are read, not unzipped at open', () => {
  // Behaviour, on real comics: openFromDisk.test.ts and viewerPictures.test.ts.
  const prepare = source('renderers/webview/prepare.ts')
  const comic = prepare.slice(prepare.indexOf('async function prepareComic'), prepare.indexOf('ZIP -> a browsable listing'))

  assert.ok(comic.includes('fetchImages,'), 'the comic hands back a way to fetch pages')
  assert.doesNotMatch(comic, /images:/, 'and no eager image list')
  assert.ok(comic.includes('totalPages: pages.length'), 'every page is counted, shown or not')
  assert.match(comic, /class="sr-missing">Page \$\{n \+ 1\} is too large to show/, 'a page that cannot load says so in its place')
  assert.doesNotMatch(comic, /MAX_INLINE_IMAGE_BYTES|MAX_TOTAL_IMAGE_BYTES/, 'the listing budgets no longer cut comics')
})

test('A1: the renderer pumps a stream, and the cache never keeps one', () => {
  const renderer = source('renderers/WebViewRenderer.tsx')
  assert.ok(renderer.includes('batch = await stream.next()'), 'pages are fetched when the queue runs dry')
  assert.ok(renderer.includes('if ((queue.length || stream) && !cancelled)'), 'the pump keeps going while the stream has pages')
  // Seeded wherever the other delivery refs are: warm mount, apply, renderer restart.
  assert.equal([...renderer.matchAll(/streamImagesRef\.current = \w+\.streamImages \?\? null/g)].length, 3)

  assert.match(source('renderers/webview/diskCache.ts'), /if \(prepared\.streamImages\) return/)

  const viewer = source('renderers/webview/viewerHtml.ts') + source('renderers/webview/viewer/viewer.js')
  assert.ok(viewer.includes(".sr-comic > img, .sr-comic > .sr-missing"), 'a missing page still counts as a page')
})

test('A1: the viewer payload carries only what the viewer reads', () => {
  // `{ ...prepared }` sent page bytes through JSON.stringify, one key per byte.
  const renderer = source('renderers/WebViewRenderer.tsx')
  // The two payload sites. (A `...source` elsewhere copies one cache entry into
  // another, which is fine: neither is sent anywhere.)
  assert.doesNotMatch(renderer, /setPayload\(\{\s*\.\.\.prepared/, 'no spread of a prepared document into a payload')
  assert.doesNotMatch(renderer, /return \{ \.\.\.cached,/, 'nor of a cached one')
  assert.equal([...renderer.matchAll(/\.\.\.viewerFields\(/g)].length, 2, 'both payloads are built field by field')

  const fields = renderer.slice(renderer.indexOf('function viewerFields'), renderer.indexOf('function readCached'))
  for (const banned of ['images', 'rest', 'loadRest', 'fetchImages', 'streamImages']) {
    assert.ok(!new RegExp(`\\b${banned}\\b:`).test(fields), `${banned} must not travel in the payload`)
  }
})

/* ---------------------------------------------------------- A2 markdown */

test('A2: Markdown is rendered at prepare time and sanitised there', () => {
  const prepare = source('renderers/webview/prepare.ts')
  assert.ok(prepare.includes('content: sanitizeHtml(markdownToHtml(text))'))
  assert.ok(
    prepare.includes('totalPages: pagesFromChars(text.length, CHARS_PER_PAGE)'),
    'pages are still counted on the source, so no page count moves',
  )
  // 3 dropped the raw-Markdown entries; any later version still does
  // (4 re-parses fixed-layout EPUBs, AUDIT5 X3).
  const version = Number(/const FORMAT_VERSION = (\d+)/.exec(source('renderers/webview/diskCache.ts'))?.[1])
  assert.ok(version >= 3, 'old raw-Markdown entries are dropped')
})

/* ---------------------------------------------------------- A4 encoding */

test('A4: UTF-8 keeps its native fast path; other encodings are detected', () => {
  const prepare = source('renderers/webview/prepare.ts')
  const read = prepare.slice(prepare.indexOf('async function readText('))
  assert.ok(
    read.indexOf('await target.text()') < read.indexOf('await target.bytes()'),
    'the native UTF-8 decode is tried first',
  )
  assert.ok(read.includes('if (text !== null && !looksMisdecoded(text)) return'), 'and kept unless it shows a wrong guess')
  assert.match(read, /detectEncoding\(from \? bytes\.subarray\(from\) : bytes\)/)
  assert.ok(read.includes('chars: charCount(bytes, encoding)'), 'a viewer-decoded file is still counted in characters')

  const viewer = source('renderers/webview/viewerHtml.ts') + source('renderers/webview/viewer/viewer.js')
  assert.ok(viewer.includes('decodeText(payload.content, payload.encoding)'))
})

/* ----------------------------------------------------------- A5 reorder */

test('A5: the row turns positions into ids before the store moves anything', () => {
  const row = source('components/GroupRow.tsx')
  assert.ok(row.includes('const targetId = filesRef.current[to]'))
  assert.ok(row.includes('reorderWithinGroup(group.id, fileId, targetId)'))

  const store = source('store/library.ts')
  assert.ok(store.includes('reorderWithinGroup: (groupId: string, fileId: string, targetId: string) => void'))
  assert.ok(store.includes('moveToTarget(current, fileId, targetId)'))
})

/* ------------------------------------------------------- A6 close race */

test('A6: a close that finishes after a new open leaves the new reader alone', () => {
  const app = source('../App.tsx')

  const closed = app.slice(app.indexOf('const handleClosed'), app.indexOf('const handleReaderCrash'))
  assert.ok(closed.includes('const gen = closeGen.current'), 'the close remembers which open it belongs to')
  assert.ok(
    closed.indexOf('if (gen !== openGen.current) return') < closed.indexOf('setReading(null)'),
    'and does nothing once another open has happened',
  )

  const open = app.slice(app.indexOf('const handleOpenFile'), app.indexOf('const beginClose'))
  assert.ok(open.includes('const gen = ++openGen.current'), 'every open is counted')
  assert.ok(open.includes('if (gen !== openGen.current) return'), 'a later tap supersedes an earlier one')
  assert.ok(open.includes('if (closingRef.current) setTransitionKey((k) => k + 1)'), 'a folded transition is replaced')

  // Both ways of closing record the open they belong to.
  const begin = app.slice(app.indexOf('const beginClose'), app.indexOf('const handleClose ='))
  assert.ok(begin.includes('closeGen.current = openGen.current'))
  assert.ok(/const handleClose = useCallback\(\(\) => \{[\s\S]*?beginClose\(\)/.test(app))
  assert.ok(/const handleReaderCrash = useCallback\(\(\) => \{\s*beginClose\(\)/.test(app))

  assert.ok(/<ReaderTransition\s+key=\{transitionKey\}/.test(app))
})

/* ------------------------------------------------------ A7 busy overlay */

/**
 * Code lines only. The fix's own comment quotes the old `pointerEvents="none"`,
 * and a test that cannot tell an explanation from the thing it explains would
 * be "fixed" by deleting the explanation.
 */
function codeOnly(text: string): string {
  return text
    .split('\n')
    .filter((line) => !/^\s*(\*|\/\*|\/\/)/.test(line))
    .join('\n')
}

test('A7: the busy overlays take every touch, and back waits', () => {
  // Both overlays are one component now, so the property is pinned there and
  // each site is pinned to use it (the board, and a file arriving from Share).
  const overlay = codeOnly(source('components/BusyOverlay.tsx'))
  assert.doesNotMatch(overlay, /pointerEvents="none"/, 'the board under it must not be usable')
  assert.ok(overlay.includes('onStartShouldSetResponder={() => true}'))
  const board = source('screens/LibraryScreen.tsx')
  assert.ok(board.includes('{work && <BusyOverlay theme={theme} label={work.label} onCancel={work.cancel} />}'))
  // The busy state and its back-button guard moved to useBoardTransfers.ts (AUDIT5 E5).
  // Back cancels what can be cancelled, and never leaves the app (AUDIT7 B3).
  assert.ok(
    /if \(!working\) return\s*\n\s*const sub = BackHandler\.addEventListener\('hardwareBackPress', \(\) => \{\s*workRef\.current\?\.cancel\?\.\(\)\s*return true/.test(
      source('screens/useBoardTransfers.ts'),
    ),
    'back is taken while the board is busy',
  )

  const app = source('../App.tsx')
  const receiving = app.slice(app.indexOf('{receiving !== null && ('))
  assert.match(receiving.slice(0, 400), /<BusyOverlay theme=\{theme\} label=\{receiving\} \/>/)
  assert.ok(app.includes('useIncomingFiles(loaded && !boardBusy && !locked, openReceived)'), 'files received mid-restore wait')
})

/* ---------------------------------------------------------- A8 PDF links */

test('A8: PDF links get the same prompt as the WebView’s, from the file on screen only', () => {
  const pdf = source('renderers/PdfRenderer.tsx')
  assert.ok(pdf.includes('onPressLink={handlePressLink}'))
  assert.ok(pdf.includes('if (activeLinkRef.current) offerExternalLink(url)'))
  assert.ok(pdf.includes("import { offerExternalLink } from './externalLink'"))
  assert.doesNotMatch(source('renderers/WebViewRenderer.tsx'), /function offerExternalLink/, 'one copy, not two')
})

/* ------------------------------------------------------- A9 backup copies */

test('A9: exports clean up after themselves and check for room first', () => {
  const backup = source('storage/backup.ts')
  const exp = backup.slice(backup.indexOf('export async function exportLibrary'))
  const sweep = exp.indexOf('discardOldExports()')
  const room = exp.indexOf('if (free - DISK_RESERVE_BYTES < needed)')
  const create = exp.indexOf('out.create(')
  assert.ok(sweep > 0 && sweep < room && room < create, 'old copies cleared, then space checked, then the file made')
  assert.ok(exp.includes('stackread-${exportStamp(new Date())}.zip'), 'named to the second')

  const board = source('screens/LibraryScreen.tsx')
  assert.ok(board.includes('InteractionManager.runAfterInteractions(() => discardOldExports())'), 'and swept at launch')
})

test('A9, A10: a restore’s picked copy is deleted however the restore ends; any zip label is accepted', () => {
  // The restore handler moved to useBoardTransfers.ts (AUDIT5 E5).
  const board = source('screens/useBoardTransfers.ts')
  const restore = board.slice(board.indexOf('const handleRestore'), board.indexOf('  return {'))
  assert.ok(restore.includes("type: ['application/zip', 'application/x-zip-compressed', 'application/octet-stream']"))
  assert.ok(/text: 'Cancel', style: 'cancel', onPress: \(\) => discardPickedBackup\(asset\.uri\)/.test(restore), 'cancelled')
  assert.ok(/finally \{\s*discardPickedBackup\(asset\.uri\)/.test(restore), 'finished or failed')
  assert.ok(restore.includes('onDismiss: () => discardPickedBackup(asset.uri)'), 'dismissed')

  // Only ever the app's own cache copy.
  const backup = source('storage/backup.ts')
  const discard = backup.slice(backup.indexOf('export function discardPickedBackup'))
  assert.ok(discard.indexOf('if (!uri.startsWith(Paths.cache.uri)) return') < discard.indexOf('.delete()'))
})

/* --------------------------------------------------------- A11 Open with */

test('A11: "Open with" never matches a file in its undo window', () => {
  const incoming = source('storage/incoming.ts')
  assert.ok(incoming.includes('const removing = usePendingRemoval.getState().hiddenIds'))
  assert.ok(incoming.includes('findExisting(kept, name, meta.size)'))
  assert.doesNotMatch(incoming, /findExisting\(Object\.values\(library\.filesById\)/)
})

/* ------------------------------------------------------ A12 rename draft */

test('A12: the rename draft is seeded when editing starts', () => {
  const row = source('components/GroupRow.tsx')
  assert.ok(/const startEditing = useCallback\(\(\) => \{\s*setDraft\(group\.title\)\s*\n\s*setEditing\(true\)/.test(row))
  assert.doesNotMatch(row, /onPress=\{\(\) => setEditing\(true\)\}/, 'no way into the editor that skips the seed')
})

/* ------------------------------------------------------ A13 size backfill */

test('A13: sizes are recorded once, after load, never over a known one', () => {
  const store = source('store/library.ts')
  const load = store.slice(store.indexOf('schedulePruneOrphans(() =>'))
  assert.ok(load.includes('scheduleSizeBackfill('), 'scheduled with the other post-load housekeeping')

  const record = store.slice(store.indexOf('recordSizes: (sizes) =>'), store.indexOf('setThumb: (fileId, thumb, thumbhash) =>'))
  assert.ok(record.includes('if (!entry || entry.size !== undefined) continue'))
  assert.ok(record.includes('persist('), 'written to the index, so the next launch has them')

  const files = source('storage/files.ts')
  const backfill = files.slice(files.indexOf('export function scheduleSizeBackfill'))
  assert.ok(backfill.includes('InteractionManager.runAfterInteractions'), 'after the first frames')
  assert.ok(backfill.includes('Date.now() - sliceStart >= PRUNE_SLICE_MS'), 'in slices')
})

/* ------------------------------------------------------------ A14 TIFF */

test('A14: the picker refuses what cannot be opened, by the same rule as every other import', () => {
  const files = source('storage/files.ts')
  const picker = files.slice(files.indexOf('export async function importFiles'), files.indexOf('function discardPickerCopy'))
  assert.ok(picker.includes('if (!canReceive(asset.name)) {'))
  assert.match(source('storage/bulkImportRules.ts'), /canReceive\(baseName\(path\)\)/, 'folder and ZIP imports')
})

/* ------------------------------------------------------- A16 passwords */

test('A16: a protected PDF asks for its password instead of failing', () => {
  const pdf = source('renderers/PdfRenderer.tsx')
  const onError = pdf.slice(pdf.indexOf('const handleError = useCallback'), pdf.indexOf('const handlePassword'))
  assert.ok(onError.indexOf('if (isPasswordError(e)) {') < onError.indexOf('setError(String(e))'), 'asked, not failed')
  assert.ok(onError.includes("setLocked(tried ? 'wrong' : 'ask')"))
  assert.ok(onError.includes('if (tried) forgetPdfPassword(file.id)'), 'a refused password is not offered again')
  assert.ok(onError.includes('leaseRef.current?.release()'), 'nothing is open while asking, so the lease goes back')

  // Each attempt is a new lease and a new native view, never a reload of the
  // failed one with a settled lease (AUDIT4 A8).
  assert.ok(pdf.includes('}, [file.id, attempt])'), 'the lease is re-taken per attempt')
  assert.ok(/<Pdf\s*\n\s*\/\/[^\n]*\n\s*key=\{attempt\}/.test(pdf))
  assert.ok(pdf.includes("password={password ?? ''}"))

  assert.ok(pdf.includes('<PdfPasswordPrompt theme={theme} wrong={locked === \'wrong\'} focus={active} onSubmit={handlePassword} />'))
})

test('A16: a protected PDF is never pictured, and its password is never stored on disk', () => {
  const pdf = source('renderers/PdfRenderer.tsx')
  const load = pdf.slice(pdf.indexOf('const handleLoadComplete'))
  assert.ok(
    load.indexOf('setPdfPassword(file.id, usedPassword)') < load.indexOf('if (activeRef.current) captureFirstFrame(size, numberOfPages)'),
  )
  assert.match(load, /setPdfPassword\(file\.id, usedPassword\)[\s\S]*?return\s*\n\s*\}\s*\n\s*if \(activeRef\.current\) captureFirstFrame/, 'no cover or preview')
  const resume = pdf.slice(pdf.indexOf('const captureResumeFrame'))
  assert.ok(resume.indexOf('if (passwordRef.current) return') < resume.indexOf('captureRef('), 'no resume frame either')

  const store = source('store/pdfPasswords.ts')
  assert.doesNotMatch(store, /^import/m, 'memory only: no storage module in reach')
})

test('A16: search and the text view open a protected PDF with its password', () => {
  const kotlin = readFileSync(
    new URL('../../modules/pdf-text/android/src/main/java/expo/modules/pdftext/PdfTextModule.kt', import.meta.url),
    'utf8',
  )
  assert.ok(kotlin.includes('core.newDocument(fd, password)'))
  assert.ok(kotlin.includes('AsyncFunction("pageText") { uri: String, page: Int, password: String? ->'))
  assert.ok(kotlin.includes('AsyncFunction("extractText") { uri: String, password: String? ->'))
  assert.ok(kotlin.includes('val password = options?.get("password") as? String'))

  // Passed only when there is one, so an ordinary call keeps the arity an
  // older binary expects.
  const js = readFileSync(new URL('../../modules/pdf-text/src/index.ts', import.meta.url), 'utf8')
  assert.ok(js.includes('return password ? native.pageText(uri, page, password) : native.pageText(uri, page)'))
  assert.ok(js.includes('...(password ? { password } : {}),'))

  assert.ok(source('renderers/usePdfSearch.ts').includes('getPdfPassword(file.id)'))
  assert.ok(source('components/PdfTextSheet.tsx').includes('pageText(uri, shown, password)'))
  assert.ok(source('screens/ReaderScreen.tsx').includes('password={getPdfPassword(current.id)}'))
})

test('A16: protected Word and Excel files say so', () => {
  const prepare = source('renderers/webview/prepare.ts')
  const docx = prepare.slice(prepare.indexOf('async function prepareDocx'))
  assert.ok(docx.indexOf('if (isCompoundFile(bytes))') < docx.indexOf("import('mammoth"), 'checked before mammoth sees it')
  assert.match(prepare, /case 'xlsx':\s*try \{[\s\S]*?\/password\/i\.test\(err\.message\)/)
})
