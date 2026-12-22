import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { runOnFakeDevice } from './support/device.ts'
import { hooks, newPhone, phone, phoneStubs } from './support/phone.ts'

/*
 * "Add files", through the shipped code (AUDIT7 D10), and a library that will not
 * open (D9).
 */

let picked: { uri: string; name: string; size?: number }[] = []

runOnFakeDevice({
  ...phoneStubs,
  expo: { requireOptionalNativeModule: () => null },
  'react-native': { InteractionManager: { runAfterInteractions: () => ({ cancel() {} }) } },
  'expo-document-picker': { getDocumentAsync: async () => ({ canceled: false, assets: picked }) },
  'storage/lifecycle': { resetAllCaches() {}, forgetFileEverywhere() {} },
})

const { importFiles } = await import('../storage/files.ts')
const { useLibrary } = await import('../store/library.ts')

const pick = (dir: string, name: string, bytes: string) => {
  const uri = join(phone.cache, `${dir}-${name}`)
  writeFileSync(uri, bytes)
  picked.push({ uri, name, size: bytes.length })
}
const here = [{ id: 'old', name: 'notes.pdf', size: 5 }] as never[]
const checks = (more: object = {}) => ({
  existing: () => here,
  confirmDuplicates: async () => false,
  control: { cancelled: false },
  ...more,
})

beforeEach(() => {
  newPhone()
  picked = []
})

test('D10: a different file with the same name is added; only the real duplicate is skipped', async () => {
  pick('a', 'notes.pdf', 'same!')
  pick('b', 'notes.pdf', 'a different document')
  const asked: string[][] = []
  const result = await importFiles('g', 0, checks({ confirmDuplicates: async (n: string[]) => (asked.push(n), false) }))
  assert.deepEqual(asked, [['notes.pdf']])
  assert.deepEqual(result.duplicates, ['notes.pdf'])
  assert.deepEqual(result.entries.map((e) => [e.name, e.size]), [['notes.pdf', 20]])
  assert.deepEqual(readdirSync(phone.cache), [], 'the picker’s copies are gone, kept or not')
})

test('D10: "Add again" keeps both', async () => {
  pick('a', 'notes.pdf', 'same!')
  const result = await importFiles('g', 0, checks({ confirmDuplicates: async () => true }))
  assert.equal(result.entries.length, 1)
})

test('D10: no room is found out before copying, and says so', async () => {
  pick('a', 'one.pdf', 'x'.repeat(1000))
  phone.freeSpace = 200 * 1024 * 1024
  await assert.rejects(importFiles('g', 0, checks()), { name: 'ImportLimitError' })
  assert.deepEqual(readdirSync(phone.library), [])
})

test('D10: progress is per file, and a cancel takes back what was copied', async () => {
  for (const n of ['1', '2', '3']) pick(n, `${n}.pdf`, 'pdf')
  const steps: string[] = []
  const control = { cancelled: false, onProgress: (n: number, of: number | null) => void steps.push(`${n}/${of}`) }
  hooks.beforeCopy = () => void (control.cancelled = steps.length === 2)
  await assert.rejects(importFiles('g', 0, checks({ control })), { name: 'ImportCancelled' })
  assert.deepEqual(steps, ['1/3', '2/3'])
  assert.deepEqual(readdirSync(phone.library), [])
  assert.deepEqual(readdirSync(phone.cache), [])
})

test('D9: the board is told the library did not open, and a retry opens it', async () => {
  phone.index = {
    groups: [{ id: 'g', title: 'Books', order: 0 }],
    files: [{ id: 'a', name: 'a.pdf', storedName: 'a.pdf', format: 'pdf', groupId: 'g', orderInGroup: 0, addedAt: 1 }],
  }
  phone.indexError = new Error('unable to open database file')
  await useLibrary.getState().load()
  let s = useLibrary.getState()
  assert.deepEqual([s.openFailed, s.loaded, s.groups.length], [true, false, 0], 'no starter group is invented')

  phone.indexError = null
  await useLibrary.getState().load()
  s = useLibrary.getState()
  assert.deepEqual([s.openFailed, s.loaded, s.fileCount], [false, true, 1])
})
