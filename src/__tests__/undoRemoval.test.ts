import { test, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'

import { runOnFakeDevice } from './support/device.ts'
import type { FileEntry, Group } from '../types.ts'

/*
 * Undo always brings the file back (AUDIT7 D4).
 *
 * The real stores run here. The fault was between them: the removal store held
 * the entry and un-hid its id, while the library store had dropped it with its
 * group. Each did what its own comments promised.
 */

const kv = new Map<string, string>()
const deleted: string[] = []

runOnFakeDevice({
  'storage/files': {
    deleteFromLibrary: (e: FileEntry) => void deleted.push(e.id),
    schedulePruneOrphans() {},
    scheduleSizeBackfill() {},
  },
  'storage/lifecycle': { forgetFileEverywhere() {}, resetAllCaches() {} },
  'storage/library': {
    loadLibrary: async () => ({ groups: [], files: [] }),
    scheduleSave() {},
    flushLibrarySave: () => true,
    onSaveHealthChange: () => () => {},
  },
  'storage/mmkv': {
    PENDING_REMOVAL_KEY: 'pendingRemoval',
    storage: {
      getString: (k: string) => kv.get(k),
      set: (k: string, v: string) => void kv.set(k, v),
      remove: (k: string) => void kv.delete(k),
    },
  },
})

const { useLibrary } = await import('../store/library.ts')
const { usePendingRemoval } = await import('../store/pendingRemoval.ts')

const group = (id: string, order: number): Group => ({ id, title: id, order }) as Group
const file = (id: string, groupId: string): FileEntry =>
  ({ id, groupId, name: `${id}.pdf`, storedName: `${id}.pdf`, format: 'pdf', addedAt: 1 }) as unknown as FileEntry

const lib = () => useLibrary.getState()
const removal = () => usePendingRemoval.getState()
const visible = (groupId: string) =>
  (lib().groupOrder[groupId] ?? []).filter((id) => lib().filesById[id] && !removal().hiddenIds.has(id))

/** What the board's "Delete group" does. */
function deleteGroup(id: string): string[] {
  const ids = visible(id)
  if (ids.length) removal().queueGroup(ids.map((f) => lib().filesById[f]), 'Removed')
  lib().removeGroup(id)
  return ids
}

mock.timers.enable({ apis: ['setTimeout'] })

beforeEach(() => {
  removal().commitAll()
  deleted.length = 0
  kv.clear()
  const files = ['a', 'b', 'c', 'd'].map((id) => file(id, 'g')).concat(file('z', 'other'))
  useLibrary.setState({
    groups: [group('first', 0), group('g', 1), group('other', 2)],
    filesById: Object.fromEntries(files.map((f) => [f.id, f])),
    groupOrder: { first: [], g: ['a', 'b', 'c', 'd'], other: ['z'] },
    fileCount: files.length,
  })
})

test('undoing one file after its group was deleted brings back the file and the group', () => {
  removal().queue(lib().filesById.b)
  deleteGroup('g')
  assert.equal(lib().filesById.b, undefined, 'the group took the entry with it: the case that lost the file')

  removal().undo('b')
  assert.deepEqual(visible('g'), ['b'])
  assert.deepEqual(lib().groups.map((g) => g.id), ['first', 'g', 'other'], 'the row is back in its place')

  // The rest of the group was deleted on purpose and still goes; `b` stays.
  mock.timers.tick(5000)
  assert.deepEqual(deleted.sort(), ['a', 'c', 'd'])
  assert.deepEqual(visible('g'), ['b'])
  assert.equal(lib().fileCount, 2)
  assert.equal(kv.size, 0, 'nothing left for the next launch to finish')
})

test('both undos, in either order, restore the row exactly', () => {
  for (const order of [['b', 'a'], ['a', 'b']]) {
    removal().queue(lib().filesById.b)
    deleteGroup('g')
    for (const id of order) removal().undo(id)
    assert.deepEqual(visible('g'), ['a', 'b', 'c', 'd'], `undone in the order ${order}`)
    assert.equal(lib().fileCount, 5)
    assert.deepEqual(removal().pending, [])
  }
  mock.timers.tick(5000)
  assert.deepEqual(deleted, [])
})

test('undoing only the group leaves the file removed before it to go', () => {
  removal().queue(lib().filesById.b)
  deleteGroup('g')
  removal().undo('a')
  assert.deepEqual(visible('g'), ['a', 'c', 'd'])
  mock.timers.tick(5000)
  assert.deepEqual(deleted, ['b'])
})

test('a group whose only file was already removed comes back with it', () => {
  removal().queue(lib().filesById.z)
  assert.deepEqual(deleteGroup('other'), [], 'nothing visible, so no undo of its own')
  removal().undo('z')
  assert.deepEqual(visible('other'), ['z'])
})

test('a selection spanning groups survives one of them being deleted', () => {
  removal().queueGroup([lib().filesById.a, lib().filesById.z], 'Removed 2 files')
  deleteGroup('g')
  removal().undo('z')
  assert.deepEqual(visible('g'), ['a'])
  assert.deepEqual(visible('other'), ['z'])
})

test('an ordinary undo changes nothing in the library', () => {
  const before = lib().filesById
  removal().queue(lib().filesById.b)
  removal().undo('b')
  assert.equal(lib().filesById, before)
  assert.deepEqual(visible('g'), ['a', 'b', 'c', 'd'])
})
