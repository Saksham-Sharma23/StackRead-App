import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { zipSync, strToU8 } from 'fflate'

import { runOnFakeDevice } from './support/device.ts'
import { hooks, newPhone, phone, phoneStubs } from './support/phone.ts'
import type { FileEntry, Library } from '../types.ts'

/*
 * The journey, not the pieces (AUDIT7 A4): back up with the code that ships,
 * change phone, restore, and compare everything. 862 tests passed while a
 * restore damaged every EPUB, because each part was tested apart from the others.
 */

runOnFakeDevice({ ...phoneStubs, 'store/pro': { useIsPro: () => false } })

const { exportLibrary, importLibraryArchive } = await import('../storage/backup.ts')
const { loadLibrary } = await import('../storage/library.ts')
const scroll = await import('../store/scroll.ts')
const { useAppearance } = await import('../store/appearance.ts')
const { useReaderSettings } = await import('../store/readerSettings.ts')
const { useReadingPrefs } = await import('../store/readingPrefs.ts')

const file = (id: string, ext: string, more: Partial<FileEntry> = {}): FileEntry => ({
  id,
  name: `${id} title.${ext}`,
  storedName: `${id}.${ext}`,
  format: ext === 'epub' ? 'epub' : 'pdf',
  groupId: 'g',
  orderInGroup: 0,
  addedAt: 1,
  ...more,
})

/** An EPUB is itself a ZIP: the kind a restore used to damage. */
const epub = zipSync({ 'mimetype': [strToU8('application/epub+zip'), { level: 0 }], 'ch1.xhtml': strToU8('<p>One</p>'.repeat(5000)) })
const pdf = Uint8Array.from({ length: 700_000 }, (_, i) => (i * 31) % 251)

function put(library: Library, bytes: Record<string, Uint8Array>): void {
  phone.index = library
  for (const [name, data] of Object.entries(bytes)) writeFileSync(join(phone.library, name), data)
}

const stored = () => readdirSync(phone.library).sort()
const yes = async () => true

/** Takes the archive off the phone, as the share sheet does, and starts on another. */
async function toNewPhone(uri: string): Promise<string> {
  const kept = readFileSync(uri)
  newPhone()
  scroll.forgetAllScroll()
  const at = join(phone.cache, 'picked.zip')
  writeFileSync(at, kept)
  return at
}

beforeEach(() => {
  newPhone()
  scroll.forgetAllScroll()
  useAppearance.getState().reset()
  useReaderSettings.getState().reset()
  useReadingPrefs.getState().restore(null)
})

const LIBRARY: Library = {
  groups: [{ id: 'g', title: 'Books', order: 0 }],
  files: [file('book', 'epub', { thumb: 'book.thumb.jpg' }), file('paper', 'pdf', { orderInGroup: 1 })],
}
const BYTES = { 'book.epub': epub, 'book.thumb.jpg': strToU8('jpeg'), 'paper.pdf': pdf }

test('a library moves to a new phone whole: every byte, every place, every setting', async () => {
  put(LIBRARY, BYTES)
  scroll.setScroll('book', 5120)
  scroll.setProgress('book', 70)
  scroll.setAnchor('book', 140_200)
  scroll.setZoom('paper', 2.5)
  scroll.setPan('paper', 0.25, -0.1)
  useAppearance.getState().set('look', 'classic')
  useReaderSettings.getState().set('fontSize', 22)
  useReadingPrefs.getState().toggle('tapZones')

  const steps: number[] = []
  const made = await exportLibrary(await loadLibrary(), { cancelled: false, onProgress: (n) => steps.push(n) })
  assert.deepEqual([made.fileCount, made.missing.length, steps], [2, 0, [1, 2]])

  const archive = await toNewPhone(made.uri)
  useAppearance.getState().reset()
  useReaderSettings.getState().reset()
  useReadingPrefs.getState().restore(null)

  const progress: string[] = []
  const result = await importLibraryArchive(archive, yes, {
    cancelled: false,
    onProgress: (n, total) => progress.push(`${n}/${total}`),
    onFinishing: () => progress.push('finishing'),
  })
  assert.deepEqual(result, { files: 2, groups: 1 })
  assert.deepEqual(progress, ['1/2', '2/2', 'finishing'], 'covers are not counted as files')

  for (const [name, data] of Object.entries(BYTES)) {
    assert.ok(readFileSync(join(phone.library, name)).equals(Buffer.from(data)), `${name} is byte for byte the same`)
  }
  const { files } = await loadLibrary()
  assert.deepEqual(files.map((f) => [f.id, f.name, f.lastProgress]), [['book', 'book title.epub', 70], ['paper', 'paper title.pdf', undefined]])
  assert.deepEqual(
    [scroll.getScroll('book'), scroll.getProgress('book'), scroll.getAnchor('book')],
    [5120, 70, 140_200],
  )
  assert.equal(scroll.getZoom('paper'), 2.5)
  assert.deepEqual(scroll.getPan('paper'), { x: 0.25, y: -0.1 })
  assert.equal(useAppearance.getState().look, 'classic')
  assert.equal(useReaderSettings.getState().fontSize, 22)
  assert.equal(useReadingPrefs.getState().tapZones, true)
  // And after a restart: they were saved, not only set.
  assert.equal(JSON.parse(String(phone.kv.get('readerSettings'))).fontSize, 22)
})

test('on the same phone, the restored place wins over the one left since', async () => {
  put(LIBRARY, BYTES)
  scroll.setAnchor('book', 1000)
  scroll.setProgress('book', 10)
  const { uri } = await exportLibrary(await loadLibrary())

  scroll.setAnchor('book', 90_000)
  scroll.setPdfPosition('paper', { page: 9, offset: 0, width: 1, height: 1 } as never)
  scroll.setProgress('paper', 55)
  await importLibraryArchive(uri, yes)

  assert.equal(scroll.getAnchor('book'), 1000)
  assert.equal(scroll.getProgress('paper'), 0, 'unread in the backup, so unread again')
  assert.equal(scroll.getPdfPosition('paper'), null)
})

test('B2: positions of files the restore drops do not stay behind', async () => {
  put(LIBRARY, BYTES)
  const { uri } = await exportLibrary(await loadLibrary())
  put({ ...LIBRARY, files: [...LIBRARY.files, file('later', 'pdf', { orderInGroup: 2 })] }, { 'later.pdf': pdf })
  scroll.setProgress('later', 40)
  await importLibraryArchive(uri, yes)
  assert.deepEqual([...phone.kv.keys()].filter((k) => k.includes('later')), [])
  assert.ok(!stored().includes('later.pdf'))
})

test('an older backup, with no places or settings, restores and keeps this phone’s settings', async () => {
  const old = zipSync({
    'library.json': strToU8(JSON.stringify({ ...LIBRARY, files: [{ ...LIBRARY.files[1], lastScroll: 7 }] })),
    'files/paper.pdf': [pdf, { level: 0 }],
  })
  const at = join(phone.cache, 'old.zip')
  writeFileSync(at, old)
  useReaderSettings.getState().set('fontSize', 25)
  await importLibraryArchive(at, yes)
  assert.equal(scroll.getScroll('paper'), 7)
  assert.equal(useReaderSettings.getState().fontSize, 25)
})

test('nonsense in the places or settings is dropped, not trusted, and not fatal', async () => {
  const at = join(phone.cache, 'odd.zip')
  writeFileSync(
    at,
    zipSync({
      'library.json': strToU8(
        JSON.stringify({
          ...LIBRARY,
          files: [LIBRARY.files[1]],
          places: { paper: { anchor: 'x', zoom: -4, pan: { x: null } }, stranger: { anchor: 5 }, __proto__: { zoom: 3 } },
          settings: { reader: { fontSize: 9999 }, appearance: 'none', reading: [] },
        }),
      ),
      'files/paper.pdf': pdf,
    }),
  )
  await importLibraryArchive(at, yes)
  assert.equal(scroll.getZoom('paper'), 1)
  assert.equal(phone.kv.has('loc:stranger'), false)
  assert.equal(useReaderSettings.getState().fontSize, 30, 'clamped to what the reader offers')
  assert.equal(useAppearance.getState().look, 'folio')
})

test('D7: cancelled while copying in, the library is exactly as it was', async () => {
  put(LIBRARY, BYTES)
  const { uri } = await exportLibrary(await loadLibrary())
  const archive = await toNewPhone(uri)
  const mine: Library = { groups: [{ id: 'm', title: 'Mine', order: 0 }], files: [file('mine', 'pdf', { groupId: 'm' })] }
  put(mine, { 'mine.pdf': pdf })
  scroll.setAnchor('mine', 77)

  for (const when of ['unpacking', 'copying'] as const) {
    const control = { cancelled: false, onProgress: () => void (control.cancelled ||= when === 'unpacking') }
    let copies = 0
    hooks.beforeCopy = () => void (control.cancelled ||= ++copies === 2)
    await assert.rejects(importLibraryArchive(archive, yes, control), { name: 'ImportCancelled' }, when)
    assert.deepEqual(stored(), ['mine.pdf'], `${when}: nothing left behind`)
    assert.deepEqual(phone.index, mine)
    assert.equal(scroll.getAnchor('mine'), 77)
  }
})

test('a copy that fails part way also leaves the library as it was', async () => {
  put(LIBRARY, BYTES)
  const { uri } = await exportLibrary(await loadLibrary())
  const archive = await toNewPhone(uri)
  hooks.beforeCopy = (name) => {
    if (name === 'paper.pdf') throw new Error('EIO')
  }
  await assert.rejects(importLibraryArchive(archive, yes), /EIO/)
  assert.deepEqual(stored(), [])
})

test('D8: a backup says which files it could not include, and cannot be made of none', async () => {
  put(LIBRARY, BYTES)
  rmSync(join(phone.library, 'paper.pdf'))
  const made = await exportLibrary(await loadLibrary())
  assert.equal(made.fileCount, 1)
  assert.deepEqual(made.missing.map((f) => f.id), ['paper'])

  rmSync(join(phone.library, 'book.epub'))
  await assert.rejects(exportLibrary(await loadLibrary()), /could be found/)
  assert.ok(!readdirSync(phone.cache).some((n) => n !== made.uri.split(/[\\/]/).pop() && n.endsWith('.zip')), 'no useless archive')
})

test('a cancelled backup leaves no partial file', async () => {
  put(LIBRARY, BYTES)
  const control = { cancelled: false, onProgress: () => void (control.cancelled = true) }
  await assert.rejects(exportLibrary(await loadLibrary(), control), { name: 'ImportCancelled' })
  assert.deepEqual(readdirSync(phone.cache), [])
})

test('D9: an index that will not open is an error, never an empty library', async () => {
  put(LIBRARY, BYTES)
  phone.indexError = new Error('disk I/O error')
  await assert.rejects(loadLibrary(), /disk I\/O/)
  // So neither can a backup of it be made, which would replace a good one.
  await assert.rejects(exportLibrary(), /disk I\/O/)
  phone.indexError = null
  assert.equal((await loadLibrary()).files.length, 2, 'and trying again reads it')
})

