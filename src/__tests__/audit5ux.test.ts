import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { containsPattern, planSearch } from '../storage/searchQuery.ts'
import { shareFileName, staleShareDirs, exportStamp } from '../storage/exportCopies.ts'
import { describe } from '../components/errorText.ts'
import { cardLabel } from '../components/cardLabel.ts'
import { useSelection } from '../store/selection.ts'

/*
 * AUDIT5 D1–D11: the pure parts behaviourally, the component wiring by
 * structure, as elsewhere in this suite.
 */

function source(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
}

/* ------------------------------------------------------------ D4 search */

test('D4: substrings of three or more characters use the trigram index', () => {
  assert.deepEqual(planSearch('book', true), { kind: 'trigram', match: '"book"' })
  assert.deepEqual(planSearch('hand book', true), { kind: 'trigram', match: '"hand" "book"' })
  assert.deepEqual(planSearch('東京物語', true), { kind: 'trigram', match: '"東京物語"' })
})

test('D4: short queries keep the word-prefix index, and short CJK queries scan names', () => {
  assert.deepEqual(planSearch('ab', true), { kind: 'prefix', match: '"ab"*' })
  assert.deepEqual(planSearch('東京', true), { kind: 'like', pattern: '%東京%' })
  // Without a trigram tokenizer, everything falls back to the old behaviour.
  assert.deepEqual(planSearch('book', false), { kind: 'prefix', match: '"book"*' })
  assert.deepEqual(planSearch('   ', true), { kind: 'none' })
})

test('D4: quotes and LIKE wildcards are escaped, never interpreted', () => {
  assert.deepEqual(planSearch('a"b c', true), { kind: 'prefix', match: '"a""b" "c"*' })
  assert.equal(containsPattern('50%_off\\'), '%50\\%\\_off\\\\%')
})

test('D4: the trigram index cannot break writes when the tokenizer is missing', () => {
  const db = source('storage/db.ts')
  const block = db.slice(db.indexOf("for (const tokenize of ['trigram remove_diacritics 1', 'trigram'])"))
  // Table and triggers in one batch inside the try: no triggers without a table.
  const table = block.indexOf('CREATE VIRTUAL TABLE IF NOT EXISTS files_tri')
  const trigger = block.indexOf('CREATE TRIGGER IF NOT EXISTS files_tri_insert')
  const caught = block.indexOf('} catch (err) {')
  assert.ok(table > 0 && table < trigger && trigger < caught)
  assert.ok(block.includes('trigramReady = true'))
  assert.match(source('screens/LibraryScreen.tsx'), /const SEARCH_THRESHOLD = 1$/m, 'search is always there')
})

/* -------------------------------------------------------- D1 file mgmt */

test('D1: a shared copy is named after the file, safely, with its real extension', () => {
  assert.equal(shareFileName('Thesis draft.pdf', 'V1StGXR8.pdf'), 'Thesis draft.pdf')
  assert.equal(shareFileName('Thesis draft', 'V1StGXR8.pdf'), 'Thesis draft.pdf', 'a rename that dropped it')
  assert.equal(shareFileName('a/b:c*?.epub', 'x.epub'), 'a_b_c__.epub')
  assert.equal(shareFileName('..', 'x.txt'), 'document.txt')
})

test('D1: share copies are swept by the export rule', () => {
  const now = new Date(2026, 11, 12, 12, 0, 0).getTime()
  const old = `stackread-share-${exportStamp(new Date(now - 30 * 3600_000))}`
  const fresh = `stackread-share-${exportStamp(new Date(now - 3600_000))}`
  assert.deepEqual(staleShareDirs([old, fresh, 'stackread-prepared'], now), [old])
  assert.ok(source('storage/backup.ts').includes('staleShareDirs(dirs, now)'))
})

test('D1: selection toggles per file and clears completely', () => {
  const s = useSelection.getState()
  s.start('a')
  assert.ok(useSelection.getState().active)
  useSelection.getState().toggle('b')
  useSelection.getState().toggle('a')
  assert.deepEqual([...useSelection.getState().ids], ['b'])
  useSelection.getState().clear()
  assert.equal(useSelection.getState().active, false)
  assert.equal(useSelection.getState().ids.size, 0)
})

test('D1: rename, share, info, progress, select and reorder are in the file menu', () => {
  const board = source('screens/LibraryScreen.tsx')
  const menu = board.slice(board.indexOf('const fileActions = useCallback'), board.indexOf('const removeSelected'))
  for (const key of ["key: 'rename'", "key: 'share'", "key: 'info'", "key: 'progress'", "key: 'select'", "key: 'left'", "key: 'right'"]) {
    assert.ok(menu.includes(key), key)
  }
  // A card's type comes from the stored file, so a rename cannot change it (E1).
  assert.ok(source('components/FileCard.tsx').includes('badgeOf(file.storedName)'))
  assert.doesNotMatch(source('components/FileCard.tsx'), /badgeOf\(file\.name\)/)
  // Multi-select removes as one undoable batch.
  assert.ok(board.includes("queueGroupRemoval(entries, `Removed ${count(entries.length, 'file')}`"))
})

/* ------------------------------------------------------ D2, D10 groups */

test('D2, D10: groups can be renamed, moved and sorted from their menu; the last one explains itself', () => {
  const board = source('screens/LibraryScreen.tsx')
  const menu = board.slice(board.indexOf('const groupActions = useCallback'))
  for (const key of ["key: 'rename'", "key: 'up'", "key: 'down'", "key: 'sortName'", "key: 'sortAdded'"]) {
    assert.ok(menu.includes(key), key)
  }
  assert.ok(menu.includes("'Keep at least one group'"))
  assert.doesNotMatch(menu, /disabled: groups\.length <= 1/, 'no silent grey-out')

  const store = source('store/library.ts')
  assert.ok(store.includes('moveGroup: (groupId, delta) =>') && store.includes('sortGroup: (groupId, by) =>'))
})

/* ---------------------------------------------------------- D3 import */

test('D3: oversized files and duplicates are dealt with at import', () => {
  const files = source('storage/files.ts')
  const fn = files.slice(files.indexOf('export async function importFiles'))
  assert.ok(fn.indexOf('MAX_PREPARE_BYTES[formatOf(asset.name)]') < fn.indexOf('copyIntoLibrary('))
  assert.ok(fn.indexOf('checks.confirmDuplicates(') < fn.indexOf('copyIntoLibrary('))
})

/* ----------------------------------------------------- D5, D8 reader */

test('D5, D8: keep-awake and rotation lock are held only while the reader is open', () => {
  const reader = source('screens/ReaderScreen.tsx')
  assert.ok(reader.includes("mod.activateKeepAwakeAsync(KEEP_AWAKE_TAG)") && reader.includes('mod.deactivateKeepAwake(KEEP_AWAKE_TAG)'))
  assert.ok(reader.includes('SO.lockAsync(lock)') && reader.includes('SO.unlockAsync()'))
  // Lazily imported: a binary without the modules loses the feature, not the reader.
  assert.doesNotMatch(reader, /^import .*expo-keep-awake/m)
  assert.doesNotMatch(reader, /^import .*expo-screen-orientation/m)
})

test('D8: group switch returns to the last file read there; tap zones and go-to-page jump by page', () => {
  const reader = source('screens/ReaderScreen.tsx')
  const sw = reader.slice(reader.indexOf('const switchGroup'), reader.indexOf('const fileActions'))
  // Read through the shared bookmark module since AUDIT6 C7, which also lets a
  // deleted group's key be cleared; what matters is that the switch reads it.
  assert.ok(sw.includes('getLastInGroup(nextGroupId)'))
  assert.ok(sw.includes('setIndex(at >= 0 ? at : 0)'))
  assert.ok(reader.includes('usePageNav.getState().requestJump(t.current.id, target)'))
  assert.ok(reader.includes("key: 'goto'"))
  // The tap carries its x (the zones need it); y joined it so a WebView page
  // can click what is under the finger (store/readerTap).
  assert.match(source('components/HorizontalPager.tsx'), /if \(onTap\) runOnJS\(onTap\)\(e\.x\b/)
})

/* ---------------------------------------------------------- D6 errors */

test('D6: errors read as plain words', () => {
  assert.equal(describe('Error: This file is missing from the library').title, 'This file is missing')
  assert.equal(describe('Error: end of central directory not found').title, 'Couldn’t open this file')
  assert.doesNotMatch(describe('Error: end of central directory not found').body, /central directory/)
  const big = describe('This file is too large to display (90 MB, limit 40 MB)')
  assert.equal(big.body, 'This file is too large to display (90 MB, limit 40 MB)', 'our own words pass through')
  assert.ok(source('renderers/WebViewRenderer.tsx').includes('<ErrorView theme={theme} file={file} message={error} onRetry={retryOpen} />'))
  assert.ok(source('renderers/PdfRenderer.tsx').includes('<ErrorView'))
})

/* ---------------------------------------------------------- D7 tables */

test('D7: wide tables fade at the edge, hint once, and a sheet can fit its columns', () => {
  const viewer = source('renderers/webview/viewerHtml.ts') + source('renderers/webview/viewer/viewer.js')
  assert.ok(viewer.includes("box.classList.toggle('sr-overflow', wide)"))
  assert.ok(viewer.includes("hint.textContent = 'Drag with two fingers to scroll wide tables sideways'"))
  assert.ok(viewer.includes("fitButton.textContent = 'Fit columns'"))
  assert.ok(viewer.includes('markTableEnd(target)'), 'the fade follows the two-finger pan')
})

/* ----------------------------------------------------------- D9 images */

test('D9: image zoom follows the fingers, and the pan only joins once zoomed', () => {
  const img = source('renderers/ImageRenderer.tsx')
  assert.ok(img.includes('tx.value = focusX.value - ratio * (focusX.value - savedTx.value)'))
  assert.ok(img.includes('const fx = e.x - width / 2'), 'double-tap zooms where it lands')
  assert.ok(/\.manualActivation\(true\)\s*\n\s*\.onTouchesMove\(\(_e, state\) => \{\s*if \(scale\.value > 1\.01\) state\.activate\(\)\s*else state\.fail\(\)/.test(img), 'B1')
  assert.ok(img.includes('setPan(file.id'))
  assert.ok(source('store/scroll.ts').includes('panKey(fileId),'), 'forgotten with the file')
})

/* ----------------------------------------------------------- D11 a11y */

test('D11: cards say what they are and how far in, and their text is capped', () => {
  assert.equal(cardLabel('PDF', 'Thesis.pdf', 42.4), 'PDF, Thesis.pdf, 42 percent read')
  assert.equal(cardLabel('EPUB', 'Book', 100), 'EPUB, Book, finished')
  assert.equal(cardLabel('MD', 'notes', 0), 'MD, notes')
  const card = source('components/FileCard.tsx')
  assert.ok(card.includes('accessibilityLabel={cardLabel(badge.label, title, progress)}'))
  assert.ok(card.includes('maxFontSizeMultiplier={CARD_FONT_SCALE}'))
  assert.ok(source('looks/layout.tsx').includes('accessibilityLabel={cardLabel(c.format, c.title, c.progress)}'))
  assert.ok(source('components/AddTile.tsx').includes('accessibilityRole="button"'))
  // The file and group names in the reader's bar, each a button (AUDIT7 U13).
  assert.equal((source('looks/readerTitle.tsx').match(/accessibilityRole="button"/g) ?? []).length, 2)
})

/* -------------------------------------------------- E3 Classic is a skin */

test('E3: the screens render each chrome slot once, with Classic as a skin', () => {
  for (const path of ['screens/LibraryScreen.tsx', 'screens/ReaderScreen.tsx', 'components/GroupRow.tsx']) {
    const code = source(path)
    // No structural branch on the look: `skin ? <A/> : <B/>` was the duplication.
    assert.doesNotMatch(code, /\{skin \? \(/, `${path} still branches its structure on the look`)
    assert.doesNotMatch(code, /skin\?\.(Card|Sheet|Search)/, `${path} still falls back per slot`)
  }
  assert.ok(source('screens/LibraryScreen.tsx').includes('const slots = useSkin() ?? CLASSIC_BOARD'))
  assert.ok(source('screens/ReaderScreen.tsx').includes('const slots = skin ?? CLASSIC_READER'))

  // The rename field exists once.
  assert.equal((source('components/GroupRow.tsx').match(/<TextInput/g) ?? []).length, 1)
})

test('E3: Classic fills every slot the screens use, and its reader half stays out of the board', () => {
  const board = source('looks/classicBoard.tsx')
  for (const slot of ['headerStyle', 'BoardHeader', 'Empty', 'NewGroup', 'GroupHeader', 'groupTitle', 'Card', 'AddTile']) {
    assert.match(board, new RegExp(`^  ${slot}[,:]`, 'm'), `CLASSIC_BOARD.${slot}`)
  }
  const reader = source('looks/classicReader.tsx')
  for (const slot of ['ReaderTop', 'ReaderBottom']) {
    assert.match(reader, new RegExp(`^  ${slot}:`, 'm'), `CLASSIC_READER.${slot}`)
  }
  // The board is in the startup bundle; the reader's chrome must not be.
  assert.doesNotMatch(source('screens/LibraryScreen.tsx'), /classicReader/)
  // Imports only: the board's comment names its reader half on purpose.
  assert.doesNotMatch(board, /^import .*(classicReader|sheets|PageDots)/m)
  /*
   * The sheets are not slots any more (AUDIT7 A2): there is one of each, for
   * every look, so there is nothing for a look to fill or forget.
   */
  assert.match(source('screens/ReaderScreen.tsx'), /<JumpSheet[\s\S]*<GroupSheet[\s\S]*<DisplaySheet/)
  assert.doesNotMatch(source('looks/skin.ts'), /^  (Sheet|Search|JumpSheet|GroupSheet|DisplaySheet)\??:/m)
})
