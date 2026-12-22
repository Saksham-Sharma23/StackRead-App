import { beforeEach, mock, test } from 'node:test'
import assert from 'node:assert/strict'

import { runOnFakeDevice } from './support/device.ts'
import { EDGE_SPEED, EDGE_ZONE, edgePull, edgeScroll, landingSlot } from '../ui/dragEdge.ts'
import type { FileEntry, Group } from '../types.ts'

/*
 * A way back from "Start over" (AUDIT7 U11), a document's own title on its card
 * (U12), and dragging a card further than the screen (U14). The shipped stores.
 */

const kv = new Map<string, string | number>()
runOnFakeDevice({
  'storage/files': { deleteFromLibrary() {}, schedulePruneOrphans() {}, scheduleSizeBackfill() {} },
  'storage/lifecycle': { forgetFileEverywhere() {}, resetAllCaches() {} },
  'storage/library': {
    loadLibrary: async () => ({ groups: [], files: [] }),
    scheduleSave() {},
    flushLibrarySave: () => true,
    onSaveHealthChange: () => () => {},
  },
  'storage/mmkv': {
    PENDING_REMOVAL_KEY: 'pendingRemoval',
    ...Object.fromEntries(
      ['scroll', 'zoom', 'pan', 'progress', 'location', 'pdfPosition'].map((k) => [`${k}Key`, (id: string) => `${k}:${id}`]),
    ),
    storage: {
      // By type, as MMKV answers: a number asked of a text key is not there.
      getString: (k: string) => (typeof kv.get(k) === 'string' ? kv.get(k) : undefined),
      getNumber: (k: string) => (typeof kv.get(k) === 'number' ? kv.get(k) : undefined),
      set: (k: string, v: string | number) => void kv.set(k, v),
      remove: (k: string) => void kv.delete(k),
      getAllKeys: () => [...kv.keys()],
      contains: (k: string) => kv.has(k),
    },
  },
})

const scroll = await import('../store/scroll.ts')
const { UNDO_NOTICE_MS, useUndoNotice } = await import('../store/undoNotice.ts')
const { useLibrary } = await import('../store/library.ts')
const { noteDocumentTitle, takeDocumentTitles } = await import('../store/documentTitles.ts')
const { titleOf, usableTitle } = await import('../looks/text.ts')

mock.timers.enable({ apis: ['setTimeout'] })

const lib = () => useLibrary.getState()
const notices = () => useUndoNotice.getState()
const file = (id: string, over: Partial<FileEntry> = {}): FileEntry =>
  ({ id, groupId: 'g', name: `${id}.epub`, storedName: `${id}.epub`, format: 'epub', orderInGroup: 0, addedAt: 1, ...over })

beforeEach(() => {
  for (const n of notices().notices) notices().dismiss(n.id)
  takeDocumentTitles()
  const files = [file('a'), file('b')]
  useLibrary.setState({
    groups: [{ id: 'g', title: 'g', order: 0 } as Group],
    filesById: Object.fromEntries(files.map((f) => [f.id, f])),
    groupOrder: { g: files.map((f) => f.id) },
  })
})

test('starting over can be undone, to the same place', () => {
  scroll.setProgress('a', 62)
  scroll.setProgress('b', 30)
  const before = new Map(kv)
  const putBack = scroll.forgetFileUndoably('a')
  assert.equal(scroll.getProgress('a'), 0)
  assert.equal(scroll.getProgress('b'), 30, 'another file is untouched')
  putBack()
  assert.equal(scroll.getProgress('a'), 62)
  assert.deepEqual(new Map([...kv].sort()), new Map([...before].sort()))
})

test('a notice goes by itself, and undoing it runs once', () => {
  let undone = 0
  const offer = (label: string) => notices().offer({ id: 'a', label, undo: () => void undone++ })
  offer('first')
  mock.timers.tick(UNDO_NOTICE_MS - 1)
  // The same file again: one notice, and its full time.
  offer('second')
  assert.deepEqual(notices().notices.map((n) => n.label), ['second'])
  mock.timers.tick(UNDO_NOTICE_MS - 1)
  notices().undo('a')
  notices().undo('a')
  assert.equal(undone, 1)
  assert.equal(notices().notices.length, 0)

  offer('third')
  mock.timers.tick(UNDO_NOTICE_MS)
  assert.equal(notices().notices.length, 0)
  assert.equal(undone, 1)
})

test('a title that says nothing is not used', () => {
  for (const raw of [undefined, '', ' ', 'Untitled', 'document1', 'Unknown', 'x']) assert.equal(usableTitle(raw), '', String(raw))
  assert.equal(usableTitle('  Pride\n and   Prejudice '), 'Pride and Prejudice')
  assert.ok(usableTitle('word '.repeat(200)).length <= 200)
})

test('a new file takes its document’s title when the reader closes', () => {
  noteDocumentTitle('a', 'Pride and Prejudice')
  assert.equal(titleOf(lib().filesById.a), 'A', 'not while it is open: that would reload the page')
  lib().markOpened({ a: 5 }, takeDocumentTitles())
  assert.equal(titleOf(lib().filesById.a), 'Pride and Prejudice')
  assert.equal(lib().filesById.a.name, 'a.epub', 'the file keeps its own name')
  assert.deepEqual(takeDocumentTitles(), {}, 'handed over once')
})

test('a name the user knows does not change under them', () => {
  // Renamed: their name stands, whatever the document says.
  lib().renameFile('a', 'My copy.epub')
  lib().markOpened({ a: 5 }, { a: 'Something else' })
  assert.equal(titleOf(lib().filesById.a), 'My copy')

  // Already opened before titles were read.
  lib().markOpened({ b: 5 })
  lib().markOpened({ b: 6 }, { b: 'Something else' })
  assert.equal(titleOf(lib().filesById.b), 'B')
})

test('a renamed file loses the document’s title', () => {
  lib().markOpened({ a: 5 }, { a: 'Pride and Prejudice' })
  lib().renameFile('a', 'Book club.epub')
  assert.equal(titleOf(lib().filesById.a), 'Book club')
})

test('a card held at the edge scrolls the row, and stops at its ends', () => {
  assert.equal(edgePull(200, 0, 400), 0, 'the middle does nothing')
  assert.equal(edgePull(0, 0, 400), -1)
  assert.equal(edgePull(400, 0, 400), 1)
  assert.equal(edgePull(500, 0, 400), 1, 'past the edge is no faster')
  assert.equal(edgePull(400 - EDGE_ZONE / 2, 0, 400), 0.5)
  assert.equal(edgePull(30, 24, 400), -(EDGE_ZONE - 6) / EDGE_ZONE, 'measured from the row, not the screen')

  assert.equal(edgeScroll(100, 1, 1000, 5000, 400), 100 + EDGE_SPEED)
  assert.equal(edgeScroll(100, -1, 1000, 5000, 400), 0)
  assert.equal(edgeScroll(4590, 1, 1000, 5000, 400), 4600)
  assert.equal(edgeScroll(0, 1, 1000, 300, 400), 0, 'a row that fits does not move')
})

test('the card lands where the finger and the row took it, in its own group', () => {
  assert.equal(landingSlot(2, 144 * 3 + 20, 144, 30), 5)
  assert.equal(landingSlot(2, -144 * 9, 144, 30), 0)
  assert.equal(landingSlot(2, 144 * 90, 144, 30), 29)
})
