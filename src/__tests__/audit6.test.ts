import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { adoptOrphans } from '../store/derived.ts'
import { nativeExitRecord } from '../ui/crashReport.ts'
import { buildViewerHtml } from '../renderers/webview/viewerHtml.ts'
import type { FileEntry, Library } from '../types.ts'

/*
 * AUDIT6: the pure parts behaviourally, the component and native wiring by
 * structure, as elsewhere in this suite.
 */

function source(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
}

const file = (id: string, groupId: string, orderInGroup = 0): FileEntry => ({
  id,
  name: `${id}.pdf`,
  storedName: `${id}.pdf`,
  format: 'pdf',
  groupId,
  orderInGroup,
  addedAt: 0,
})

/* ------------------------------------------------------------- F1, F2, F4 */

test('F1, F4: the board is the only blur target; the reader sits beside it', () => {
  const app = source('../App.tsx')
  const open = app.indexOf('<BlurRoot')
  const close = app.indexOf('</BlurRoot>')
  assert.ok(open > 0 && close > open)
  const inside = app.slice(open, close)
  assert.ok(inside.includes('<LibraryScreen'), 'the board is what Folio blurs')
  assert.ok(!inside.includes('<ReaderTransition'), 'the reader must not be inside the target')
  assert.ok(app.indexOf('<ReaderTransition') > close, 'drawn after it, so it covers the board')
})

test('F1: nothing under the reader blurs live; its glass is a still picture of the page', () => {
  const app = source('../App.tsx')
  assert.match(app, /<NoGlassBlur>\s*<ReaderScreen /)

  const glass = source('ui/Glass.tsx')
  // The one BlurView is behind the check for the board, and both of the
  // reader's providers answer something other than the board.
  assert.equal(glass.split('<Blur\n').length - 1, 1)
  const body = glass.slice(glass.indexOf('export function Glass('))
  assert.match(body, /if \(behind === 'board' && blurAvailable && blur\) \{\s*const Blur = blur\.BlurView/)
  assert.match(glass, /NoGlassBlur\([^]*?<BehindGlass\.Provider value=\{NOTHING\}>/)
  assert.match(glass, /GlassPicture\([^]*?useMemo\(\(\) => \(\{ picture \}\), \[picture\]\)/)

  // The page may be from a protected document: the picture never reaches storage.
  assert.match(body, /cachePolicy="none"/)
  const kt = source('../modules/screen-picture/android/src/main/java/expo/modules/screenpicture/ScreenPictureModule.kt')
  assert.doesNotMatch(kt, /File\(|FileOutputStream|cacheDir|filesDir/)
})

test('F1: every sheet and menu of the reader is inside the glass that has the page', () => {
  const reader = source('screens/ReaderScreen.tsx')
  const from = reader.indexOf('<ReaderGlass open=')
  const to = reader.indexOf('</ReaderGlass>')
  assert.ok(from > 0 && to > from)
  for (const part of ['JumpSheet', 'GroupSheet', 'PdfTextSheet', 'TocSheet', 'TextPromptSheet', 'DisplaySheet', 'PopoverMenu']) {
    const at = reader.indexOf(`<${part}\n`) > 0 ? reader.indexOf(`<${part}\n`) : reader.indexOf(`<${part} `)
    assert.ok(at > from && at < to, part)
  }
})

test('F2: nothing in the board itself draws a BlurView, which would be inside its own target', () => {
  // Sheets, the preview and menus are Modals, separate windows; the board is not.
  assert.ok(!source('screens/LibraryScreen.tsx').includes('<Glass'))
})

/* ---------------------------------------------------------------- F3 tones */

test('F3: every format has its own Folio tint in both themes, checked by the compiler', () => {
  const tones = source('looks/folioTones.ts')
  assert.ok(!tones.includes('Partial<Record<FileFormat'), 'a Partial table lets a new format go untinted silently')
  assert.match(tones, /const LIGHT: Record<FileFormat, Tone>/)
  assert.match(tones, /const DARK: Record<FileFormat, Tone>/)

  const union = source('types.ts')
  const decl = union.slice(union.indexOf('export type FileFormat'), union.indexOf('export interface FileEntry'))
  const formats = [...decl.matchAll(/\|\s*'([a-z0-9]+)'/g)].map((m) => m[1])
  assert.ok(formats.length >= 19, `parsed the format union: ${formats.join(',')}`)
  const light = tones.slice(tones.indexOf('const LIGHT'), tones.indexOf('const DARK'))
  const dark = tones.slice(tones.indexOf('const DARK'), tones.indexOf('export function toneOf'))
  for (const f of formats) {
    assert.match(light, new RegExp(`\\n  ${f}: \\[`), `light tint for ${f}`)
    assert.match(dark, new RegExp(`\\n  ${f}: \\[`), `dark tint for ${f}`)
  }
})

/* ------------------------------------------------------------------- A1 */

test('A1: the viewer page takes its colours from variables, set once in :root', () => {
  const html = buildViewerHtml(
    {
      bg: '#a10001',
      fg: '#a10002',
      fgDim: '#a10003',
      accent: '#a10004',
      border: '#a10005',
      surfaceAlt: '#a10006',
      surface: '#a10007',
      gutter: '#a10008',
    },
    0,
  )
  const count = (s: string) => html.split(s).length - 1
  // Each appears only where it is defined, so a theme message can change it.
  assert.equal(count('#a10001'), 1, 'bg')
  assert.equal(count('#a10003'), 1, 'fgDim')
  assert.equal(count('#a10004'), 1, 'accent')
  assert.equal(count('#a10006'), 1, 'surfaceAlt')
  assert.equal(count('#a10008'), 1, 'gutter')
  // fg and surface also seed the page ink and paper; border also the config line.
  assert.equal(count('#a10002'), 2, 'fg')
  assert.equal(count('#a10007'), 2, 'surface')
  assert.equal(count('#a10005'), 2, 'border')
  assert.ok(html.includes('--sr-dim: #a10003;'))
  // And the viewer applies a theme message to those variables.
  assert.ok(html.includes("msg.type === 'theme'") && html.includes('function applyTheme(t)'))
  // The page separators follow the variable too.
  assert.ok(html.includes("'var(--sr-border, ' + SR_CONFIG.border + ') '"))
})

test('A1: the renderer never rebuilds the page for a theme change; it sends one', () => {
  const r = source('renderers/WebViewRenderer.tsx')
  const memo = r.slice(r.indexOf('const html = useMemo('), r.indexOf('const pageTheme'))
  assert.ok(memo.includes('mountTheme'))
  assert.match(memo, /\[mountTheme, initialScroll, inlinedPayload\]/)
  assert.ok(!/\[theme,/.test(memo), 'a theme dependency rebuilds `source` and reloads the WebView')
  assert.ok(r.includes("JSON.stringify({ type: 'theme', theme: pageTheme })"))
})

/* ------------------------------------------------------------- A2, A3, A4 */

test('A2: an image reports one page and is read once shown; pictures offer no search', () => {
  const img = source('renderers/ImageRenderer.tsx')
  assert.ok(img.includes('usePageNav.getState().report(file.id, 1, 1'))
  assert.match(img, /if \(active\) setProgress\(file\.id, 100\)/)

  const reader = source('screens/ReaderScreen.tsx')
  assert.ok(reader.includes("new Set(['image', 'comic', 'tiff'])"))
  assert.match(reader, /if \(searchable\) \{\s*items\.push\(\{\s*key: 'search'/)
})

test('A3: Go to page is a Sheet value, so immersive mode and auto-hide stand down for it', () => {
  const reader = source('screens/ReaderScreen.tsx')
  assert.match(reader, /type Sheet = [^\n]*'goto'/)
  assert.ok(!reader.includes('setGoTo'))
  assert.ok(reader.includes("visible={sheet === 'goto'}"))
})

test('A4: a retry waits for the fresh WebView to boot before pushing', () => {
  const r = source('renderers/WebViewRenderer.tsx')
  // Through `startAgain`, which a page that died uses too (AUDIT7 R11).
  const retry = r.slice(r.indexOf('const startAgain'), r.indexOf('setRetry((n) => n + 1)'))
  assert.match(retry.slice(retry.indexOf('const retryOpen')), /startAgain\(\)/)
  assert.ok(retry.includes('setBooted(false)') && retry.includes('setRendered(false)'))
})

/* ------------------------------------------------------------------- A5 */

test('A5: files whose group is missing are adopted into a saved Recovered files group', () => {
  let n = 0
  const id = () => `new${++n}`
  const lib: Library = {
    groups: [{ id: 'g1', title: 'Kept', order: 0 }],
    files: [file('a', 'g1'), file('b', 'gone'), file('c', 'gone2')],
  }
  const out = adoptOrphans(lib, id)
  assert.equal(out.invented, true)
  assert.deepEqual(
    out.groups.map((g) => g.title),
    ['Kept', 'Recovered files'],
  )
  const recovered = out.groups[1].id
  assert.deepEqual(
    out.files.map((f) => [f.id, f.groupId]),
    [
      ['a', 'g1'],
      ['b', recovered],
      ['c', recovered],
    ],
  )
})

test('A5: an empty groups table with files never becomes a save that deletes them', () => {
  const out = adoptOrphans({ groups: [], files: [file('a', 'x'), file('b', 'y')] }, () => 'r')
  // Every file is still there, in a group that exists.
  assert.equal(out.files.length, 2)
  assert.ok(out.files.every((f) => out.groups.some((g) => g.id === f.groupId)))
})

test('A5: a plain library is not a write, and an empty one still gets its starter row', () => {
  const plain = adoptOrphans({ groups: [{ id: 'g', title: 'G', order: 0 }], files: [file('a', 'g')] }, () => 'x')
  assert.equal(plain.invented, false)
  const empty = adoptOrphans({ groups: [], files: [] }, () => 'x')
  assert.deepEqual(empty.groups, [{ id: 'x', title: 'New group', order: 0 }])
  assert.equal(empty.invented, true)
})

/* ------------------------------------------------------------- A6, A7, A9 */

test('A6: adding a file already present never lists it twice', () => {
  const store = source('store/library.ts')
  const add = store.slice(store.indexOf('addFiles: (entries) =>'), store.indexOf('removeFile: (fileId) =>'))
  assert.ok(add.includes('if (!current.includes(entry.id))'))
  assert.ok(add.includes('previous.groupId !== entry.groupId'))
  assert.ok(add.includes('!s.pdfsNeedingCovers.includes(id)'))
})

test('A7: show more queries outside the state updater', () => {
  const board = source('screens/LibraryScreen.tsx')
  const more = board.slice(board.indexOf('const showMore'), board.indexOf('const shownResults'))
  assert.ok(!more.includes('setPages((n)'), 'an updater must be pure')
  assert.ok(more.includes('setPages(next)'))
})

test('A9: a fling turns the way it was flung', () => {
  const pager = source('components/HorizontalPager.tsx')
  assert.match(pager, /if \(fast\) next = e\.velocityX < 0 \? index \+ 1 : index - 1/)
})

/* --------------------------------------------------------------- A8, A10 */

test('A8: zoomed images pan to their displayed edges and re-clamp on rotation', () => {
  const img = source('renderers/ImageRenderer.tsx')
  assert.ok(img.includes('const fit = Math.min(width / imgW.value, height / imgH.value)'))
  assert.ok(img.includes('onLoad={handleLoad}'))
  assert.match(img, /useEffect\(\(\) => \{\s*clampPan\(scale\.value\)\s*\}, \[clampPan, scale\]\)/)
})

test('A10: the search total counts name and group-title matches once each', () => {
  const db = source('storage/db.ts')
  assert.ok(db.includes("OR f.groupId IN (SELECT id FROM groups WHERE title LIKE ? ESCAPE '\\\\')"))
  const loop = db.slice(db.indexOf('for (const row of byGroup)'), db.indexOf('return { files: rows.map(toEntry), total }'))
  assert.ok(!loop.includes('total += 1'), 'counting only the fetched rows undercounts past the LIMIT')
})

/* ------------------------------------------------------------- P1, P2 */

test('P1: the search triggers fire on a change of name only, and old ones are replaced', () => {
  const db = source('storage/db.ts')
  assert.ok(!/CREATE TRIGGER[^\n]*AFTER UPDATE ON files/.test(db), 'any update re-indexed both FTS tables')
  assert.equal((db.match(/AFTER UPDATE OF name ON files/g) ?? []).length, 4)
  assert.ok(db.includes('DROP TRIGGER IF EXISTS files_fts_update'))
  assert.ok(db.includes('DROP TRIGGER IF EXISTS files_tri_update'))
})

test('P2: the shelf watches a version, not every file', () => {
  const sel = source('store/selectors.ts')
  const shelf = sel.slice(sel.indexOf('export function useContinueReading'))
  assert.ok(shelf.includes('useLibrary((s) => s.shelfVersion)'))
  assert.ok(!shelf.includes('useLibrary((s) => s.filesById)'))
  const store = source('store/library.ts')
  const marked = store.slice(store.indexOf('markOpened: (times, titles = {}) =>'), store.indexOf('recordSizes: (sizes) =>'))
  assert.ok(marked.includes('shelfVersion: s.shelfVersion + 1'), 'a reader closing is what moves the shelf')
})

/* -------------------------------------------------------------- C6, C7 */

test('C6: a native crash is offered once, and an old one is not dug up', () => {
  const now = 10_000_000_000
  const scrub = (s: string) => s.replace(/\/data\/\S+/g, '<path>')
  const exit = { reason: 'native-crash' as const, at: now - 60_000, description: 'signal 6 in /data/app/x/lib.so' }

  const first = nativeExitRecord(exit, undefined, now, scrub)
  assert.ok(first)
  assert.equal(first.where, 'native')
  assert.equal(first.name, 'NativeCrash')
  assert.equal(first.message, 'signal 6 in <path>')

  // Already considered.
  assert.equal(nativeExitRecord(exit, exit.at, now, scrub), null)
  // Newer than what was seen.
  assert.ok(nativeExitRecord(exit, exit.at - 1, now, scrub))
  // First launch with the feature: a crash from last month is not offered.
  assert.equal(nativeExitRecord({ ...exit, at: now - 30 * 86_400_000 }, undefined, now, scrub), null)
  assert.equal(nativeExitRecord(null, undefined, now, scrub), null)
  // An empty description still says what happened.
  assert.match(nativeExitRecord({ ...exit, description: '' }, undefined, now, scrub)!.message, /native code/)
})

test('C6: the native module is optional and reporting it can never break launch', () => {
  const mod = source('../modules/exit-info/src/index.ts')
  assert.ok(mod.includes("requireOptionalNativeModule<ExitInfoNative>('ExitInfo')"))
  const log = source('ui/crashLog.ts')
  const fn = log.slice(log.indexOf('function reportPreviousCrash'))
  assert.ok(fn.indexOf('lastAbnormalExit()') < fn.indexOf('} catch {'), 'read inside a try')
  // A JS record wins: the same crash is not offered twice.
  assert.ok(fn.indexOf('pendingReport = native') < fn.indexOf('pendingReport = parseCrashRecord(raw)'))

  const kt = source('../modules/exit-info/android/src/main/java/expo/modules/exitinfo/ExitInfoModule.kt')
  assert.ok(kt.includes('Build.VERSION_CODES.R'), 'getHistoricalProcessExitReasons is API 30+')
  assert.ok(kt.includes('REASON_CRASH_NATIVE') && kt.includes('nameOf(it.reason) != null') && /else -> null/.test(kt))
})

test('C7: a deleted group takes its reader bookmark with it, once past undo', () => {
  const removal = source('store/pendingRemoval.ts')
  assert.ok(removal.includes('if (!useLibrary.getState().groups.some((g) => g.id === groupId)) forgetLastInGroup(groupId)'))
  const reader = source('screens/ReaderScreen.tsx')
  assert.ok(!reader.includes('lastInGroup.'), 'one key builder, in store/lastInGroup.ts')
})
