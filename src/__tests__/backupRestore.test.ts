import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Zip, ZipDeflate, ZipPassThrough, strFromU8, strToU8, unzipSync, zipSync } from 'fflate'

import {
  RestoreLimitError,
  openBackup,
  restorableLibrary,
  stageBackup,
  type OpenedBackup,
} from '../storage/restoreArchive.ts'
import {
  ZipReadError,
  extractEntry,
  handleSource,
  readDirectory,
  type ZipSource,
} from '../storage/zipDirectory.ts'

/*
 * The restore half of `storage/backup.ts`.
 *
 * Restore is the last line of defence for a user's library, and until R1 it was
 * the most dangerous code in the app: it decompressed the entire archive into
 * memory, deleted `LIBRARY_DIR`, and only then wrote the files
 * ([AUDIT2 §1.1](../../docs/history/AUDIT2.md)).
 *
 * This file used to *mirror* the reading half, because `backup.ts` pulls in
 * `expo-file-system`. The mirror passed while the restore damaged every EPUB,
 * comic and Office file (AUDIT7 D1): none of its samples was itself a ZIP. The
 * reading half now lives in `restoreArchive.ts`, free of device APIs, so these
 * tests run the code that ships.
 *
 * What they cannot prove is the commit on a real phone: that a process kill
 * mid-restore is survivable remains a device check.
 */

const noPause = async () => {}

function memorySource(bytes: Uint8Array, maxRead = Infinity): ZipSource {
  return {
    size: bytes.length,
    // A copy, and possibly a short one, as a file handle gives.
    readAt: (offset, length) => bytes.slice(offset, offset + Math.min(length, maxRead)),
  }
}

/** Mirrors the streaming construction in `exportLibrary`. */
function buildArchive(entries: [string, Uint8Array][], Entry: typeof ZipPassThrough | typeof ZipDeflate = ZipPassThrough): Uint8Array {
  const chunks: Uint8Array[] = []
  const zip = new Zip((err, chunk) => {
    if (err) throw err
    chunks.push(chunk)
  })
  for (const [name, bytes] of entries) {
    const entry = new Entry(name)
    zip.add(entry)
    // In pieces, as the export pushes them.
    const half = bytes.length >> 1
    if (half) entry.push(bytes.slice(0, half), false)
    entry.push(bytes.slice(half), true)
  }
  zip.end()
  return new Uint8Array(Buffer.concat(chunks))
}

function file(id: string, ext = 'epub', extra: Record<string, unknown> = {}) {
  return {
    id,
    name: `${id}.${ext}`,
    storedName: `${id}.${ext}`,
    format: ext,
    groupId: 'g',
    orderInGroup: 0,
    size: 1,
    addedAt: 1,
    ...extra,
  }
}

const indexOf = (files: unknown[]): Uint8Array =>
  strToU8(JSON.stringify({ groups: [{ id: 'g', title: 'G', order: 0, createdAt: 1 }], files }))

const noise = (n: number, seed = 31) => new Uint8Array(n).map((_, i) => (i * i * seed + (i >> 3)) % 251)

/** A real EPUB-shaped ZIP: stored mimetype, compressed text, a stored picture. */
const epub = (seed: number) =>
  zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8('<container/>'),
    'OEBPS/ch1.xhtml': strToU8(`<p>chapter ${seed}</p>`.repeat(4000)),
    'OEBPS/plate.jpg': [noise(300_000, seed), { level: 0 }],
  })

async function restore(archive: Uint8Array, options: { budget?: number; maxRead?: number } = {}) {
  const source = memorySource(archive, options.maxRead)
  const opened = await openBackup(source, noPause)
  const files = new Map<string, Uint8Array>()
  let open = 0
  let peakOpen = 0
  let largestWrite = 0
  await stageBackup(source, opened, {
    budget: options.budget ?? Infinity,
    pause: noPause,
    create: (name) => {
      const parts: Uint8Array[] = []
      open += 1
      peakOpen = Math.max(peakOpen, open)
      return {
        write: (chunk) => {
          largestWrite = Math.max(largestWrite, chunk.length)
          parts.push(chunk.slice())
        },
        close: () => {
          open -= 1
          files.set(name, new Uint8Array(Buffer.concat(parts)))
        },
      }
    },
  })
  return { ...opened, files, peakOpen, largestWrite, stillOpen: open }
}

const same = (a: Uint8Array | undefined, b: Uint8Array) => a !== undefined && Buffer.from(a).equals(b)

/* ==================== AUDIT7 D1 ==================== */

test('D1: files that are ZIPs themselves restore byte for byte', async () => {
  const books: [string, Uint8Array][] = [
    ['a', epub(7)],
    ['b', epub(13)],
    ['c', epub(29)],
  ]
  const pdf = noise(500_000)
  const archive = buildArchive([
    ['library.json', indexOf([...books.map(([id]) => file(id)), file('p', 'pdf')])],
    ...books.map(([id, bytes]): [string, Uint8Array] => [`files/${id}.epub`, bytes]),
    ['files/p.pdf', pdf],
  ])

  for (const maxRead of [Infinity, 10_007]) {
    const { files, missing } = await restore(archive, { maxRead })
    assert.equal(missing.length, 0)
    for (const [id, bytes] of books) assert.ok(same(files.get(`${id}.epub`), bytes), `${id}.epub differs`)
    assert.ok(same(files.get('p.pdf'), pdf))
  }
  // And what came out opens.
  const { files } = await restore(archive)
  assert.match(strFromU8(unzipSync(files.get('b.epub')!)['OEBPS/ch1.xhtml']), /^<p>chapter 13/)
})

test('D1: a backup inside a backup is one file, not the backup', async () => {
  const inner = buildArchive([['library.json', indexOf([])]])
  const archive = buildArchive([
    ['library.json', indexOf([file('z', 'zip', { format: 'archive' })])],
    ['files/z.zip', inner],
  ])
  const { library, files } = await restore(archive)
  assert.equal(library.files.length, 1)
  assert.ok(same(files.get('z.zip'), inner))
})

test('D1: a damaged file stops the restore instead of passing as whole', async () => {
  const book = epub(7)
  const archive = buildArchive([['library.json', indexOf([file('a')])], ['files/a.epub', book]])
  const at = Buffer.from(archive).indexOf(Buffer.from(book.subarray(20_000, 20_032)))
  assert.ok(at > 0)
  archive[at] ^= 0xff
  await assert.rejects(restore(archive), /damaged or incomplete, so nothing was changed/)
})

/* ==================== AUDIT7 D3 ==================== */

test('D3: a backup cut short anywhere is refused before anything is written', async () => {
  const a = epub(7)
  const archive = buildArchive([
    ['library.json', indexOf([file('a'), file('b')])],
    ['files/a.epub', a],
    ['files/b.epub', epub(13)],
  ])
  const endOfA = Buffer.from(archive).indexOf(Buffer.from(a)) + a.length
  const cuts = {
    // The tail is then a.epub's own, perfectly good, end record.
    'right after a.epub': endOfA,
    // Its data descriptor: exactly between two entries, which raised no error.
    'between two entries': endOfA + 16,
    'inside b.epub': endOfA + 5000,
    'inside the directory': archive.length - 60,
    'one byte short': archive.length - 1,
  }
  for (const [where, at] of Object.entries(cuts)) {
    await assert.rejects(openBackup(memorySource(archive.slice(0, at)), noPause), /damaged or incomplete/, where)
  }
})

test('D3: files the index lists and the archive lacks are named', async () => {
  const archive = buildArchive([
    ['library.json', indexOf([file('a'), file('b'), file('c')])],
    ['files/a.epub', epub(7)],
    ['files/c.epub', epub(29)],
  ])
  const { missing } = await openBackup(memorySource(archive), noPause)
  assert.deepEqual(missing.map((f) => f.name), ['b.epub'])
})

test('D3: what cannot be restored is left out, and a lost cover is only redrawn', () => {
  const library = {
    groups: [],
    files: [file('a', 'pdf', { thumb: 'a.thumb.jpg' }), file('b'), file('c', 'pdf', { thumb: 'c.thumb.jpg' })],
  } as unknown as OpenedBackup['library']
  const have = new Set(['a.pdf', 'a.thumb.jpg', 'c.pdf'])
  const out = restorableLibrary(library, (name) => have.has(name))
  assert.deepEqual(out.files.map((f) => [f.id, f.thumb]), [['a', 'a.thumb.jpg'], ['c', undefined]])
})

test('D3: the user is asked before staging, and the commit waits for the answer', () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
  const backup = read('storage/backup.ts')
  const ask = backup.indexOf('if (!(await confirmMissing(lost, index.files.length))) return null')
  assert.ok(ask > 0 && ask < backup.indexOf('RESTORE_STAGING_DIR.create('), 'asked before anything is written')

  const board = read('screens/useBoardTransfers.ts')
  assert.ok(board.includes('importLibraryArchive(asset.uri, confirmMissingFiles, control)'))
  assert.ok(/onDismiss: \(\) => resolve\(false\)/.test(board), 'dismissing the question keeps the library')
})

/* ==================== what already held ==================== */

test('every entry is recovered byte for byte, stored or deflated', async () => {
  const payload = noise(4096)
  // Bytes that a stringifying bug would mangle: invalid UTF-8 and a NUL.
  payload[0] = 0x00
  payload[1] = 0xff
  const entries: [string, Uint8Array][] = [
    ['library.json', indexOf([file('abc', 'pdf', { thumb: 'abc.thumb.jpg' }), file('nil', 'pdf')])],
    ['files/abc.pdf', payload],
    ['files/abc.thumb.jpg', new Uint8Array([1, 2, 3])],
    ['files/nil.pdf', new Uint8Array(0)],
  ]
  // Our own exports store, but a backup repacked by a desktop tool is deflated.
  for (const Entry of [ZipPassThrough, ZipDeflate]) {
    const { files } = await restore(buildArchive(entries, Entry))
    assert.deepEqual([...files.keys()].sort(), ['abc.pdf', 'abc.thumb.jpg', 'nil.pdf'])
    assert.ok(same(files.get('abc.pdf'), payload))
    assert.ok(same(files.get('abc.thumb.jpg'), new Uint8Array([1, 2, 3])))
    assert.equal(files.get('nil.pdf')?.length, 0, 'an empty file is still created')
  }
})

test('one file is open at a time and none is held whole, whatever the library size', async () => {
  const names = Array.from({ length: 40 }, (_, i) => `f${i}`)
  const { files, peakOpen, stillOpen, largestWrite } = await restore(
    buildArchive([
      ['library.json', indexOf([...names, 'big'].map((n) => file(n, 'pdf')))],
      ...names.map((n, i): [string, Uint8Array] => [`files/${n}.pdf`, new Uint8Array(1024).fill(i)]),
      ['files/big.pdf', noise(2_000_000)],
    ]),
  )
  assert.equal(files.size, 41)
  assert.equal(peakOpen, 1)
  assert.equal(stillOpen, 0)
  assert.ok(largestWrite <= 256 * 1024, `wrote ${largestWrite} bytes at once`)
})

test('an archive with no index, or a malformed one, is refused', async () => {
  const open = (index?: string) =>
    openBackup(
      memorySource(buildArchive([...(index === undefined ? [] : [['library.json', strToU8(index)] as [string, Uint8Array]]), ['files/a.pdf', noise(9)]])),
      noPause,
    )
  await assert.rejects(open(), /not a StackRead backup/)
  await assert.rejects(open('not json at all'), /index is unreadable/)
  await assert.rejects(open('{"groups":[]}'), /index is invalid/)
})

test('a crafted archive cannot write outside the library directory', async () => {
  const archive = buildArchive([
    ['library.json', indexOf([file('ok', 'pdf')])],
    ['files/../../evil.txt', noise(3)],
    ['files/nested/evil.txt', noise(3)],
    ['files/', new Uint8Array(0)],
    ['files/ok.pdf', noise(4)],
  ])
  const { stored, files } = await restore(archive)
  assert.deepEqual([...stored.keys()], ['ok.pdf'], 'only the flat, in-directory entry survives')
  assert.deepEqual([...files.keys()], ['ok.pdf'])
})

test('running out of room stops the restore and says so', async () => {
  const archive = buildArchive([['library.json', indexOf([file('a', 'pdf')])], ['files/a.pdf', noise(600_000)]])
  await assert.rejects(restore(archive, { budget: 300_000 }), (e: unknown) => e instanceof RestoreLimitError)
})

/* ==================== the reader itself ==================== */

test('the directory reader refuses too many entries, and lying sizes', async () => {
  const many = zipSync(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}`, strToU8('x')])))
  assert.throws(() => readDirectory(memorySource(many), 11), /too many entries/)
  assert.equal(readDirectory(memorySource(many), 12).length, 12)

  // A bomb whose directory claims it is small stops at the claimed size.
  const bomb = memorySource(zipSync({ 'b.txt': new Uint8Array(20_000_000) }))
  const [entry] = readDirectory(bomb, 10)
  let written = 0
  await assert.rejects(
    extractEntry(bomb, { ...entry, size: 1000 }, (c) => void (written += c.length), noPause),
    (e: unknown) => e instanceof ZipReadError,
  )
  assert.equal(written, 0)
})

test('an archive comment and Unicode names are read', async () => {
  const zip = zipSync({ 'Página 1 – 日本.txt': strToU8('hola') }, { comment: '' })
  const comment = strToU8('made by a tool')
  const out = new Uint8Array(zip.length + comment.length)
  out.set(zip)
  out.set(comment, zip.length)
  new DataView(out.buffer).setUint16(zip.length - 2, comment.length, true)
  assert.equal(readDirectory(memorySource(out), 10)[0].name, 'Página 1 – 日本.txt')
})

/**
 * An archive of over 4 GB without the 4 GB: each entry's bytes sit at their
 * real offsets, and everything between reads as zeros.
 */
function sparse(size: number, pieces: [number, Uint8Array][]): ZipSource {
  return {
    size,
    readAt(offset, length) {
      const out = new Uint8Array(Math.max(0, Math.min(length, size - offset)))
      for (const [at, bytes] of pieces) {
        const from = Math.max(at, offset)
        const to = Math.min(at + bytes.length, offset + out.length)
        if (from < to) out.set(bytes.subarray(from - at, to - at), from - offset)
      }
      return out
    },
  }
}

function localAndCentral(name: string, zip64Offset?: number) {
  const zip = zipSync({ [name]: strToU8(`data of ${name}`) }, { level: 0 })
  const cd = new DataView(zip.buffer).getUint32(zip.length - 6, true)
  const local = zip.slice(0, cd)
  let central = zip.slice(cd, zip.length - 22)
  if (zip64Offset !== undefined) {
    const extra = new Uint8Array(12)
    const v = new DataView(extra.buffer)
    v.setUint16(0, 1, true)
    v.setUint16(2, 8, true)
    v.setBigUint64(4, BigInt(zip64Offset), true)
    central = new Uint8Array(Buffer.concat([central, extra]))
    const c = new DataView(central.buffer)
    c.setUint16(30, 12, true)
    c.setUint32(42, 0xffffffff, true)
  }
  return { local, central }
}

const GB = 1024 ** 3

async function readAll(source: ZipSource) {
  const out: Record<string, string> = {}
  for (const entry of readDirectory(source, 10)) {
    let text = ''
    await extractEntry(source, entry, (c) => void (text += strFromU8(c)), noPause)
    out[entry.name] = text
  }
  return out
}

test('a backup over 4 GB reads back, though fflate wrote its offsets wrapped', async () => {
  const at = [0, 3 * GB, 5 * GB, 8.5 * GB]
  const parts = at.map((offset, i) => {
    const p = localAndCentral(`f${i}`)
    new DataView(p.central.buffer).setUint32(42, offset % 2 ** 32, true)
    return { offset, ...p }
  })
  const start = 10 * GB
  const directory = new Uint8Array(Buffer.concat(parts.map((p) => p.central)))
  const end = new Uint8Array(22)
  const v = new DataView(end.buffer)
  v.setUint32(0, 0x06054b50, true)
  v.setUint16(10, 4, true)
  v.setUint32(12, directory.length, true)
  v.setUint32(16, start % 2 ** 32, true)
  const source = sparse(start + directory.length + 22, [
    ...parts.map((p): [number, Uint8Array] => [p.offset, p.local]),
    [start, directory],
    [start + directory.length, end],
  ])
  assert.deepEqual(await readAll(source), { f0: 'data of f0', f1: 'data of f1', f2: 'data of f2', f3: 'data of f3' })
})

test('ZIP64 archives, which other tools write past 4 GB, read too', async () => {
  const p = localAndCentral('big', 5 * GB)
  const start = 6 * GB
  const tail = new Uint8Array(56 + 20 + 22)
  const v = new DataView(tail.buffer)
  v.setUint32(0, 0x06064b50, true)
  v.setBigUint64(40, BigInt(p.central.length), true)
  v.setBigUint64(48, BigInt(start), true)
  v.setUint32(56, 0x07064b50, true)
  v.setBigUint64(64, BigInt(start + p.central.length), true)
  v.setUint32(76, 0x06054b50, true)
  v.setUint16(86, 0xffff, true)
  v.setUint32(88, 0xffffffff, true)
  v.setUint32(92, 0xffffffff, true)
  const source = sparse(start + p.central.length + tail.length, [
    [5 * GB, p.local],
    [start, p.central],
    [start + p.central.length, tail],
  ])
  assert.deepEqual(await readAll(source), { big: 'data of big' })
})

test('a file handle is read at the offset asked for', () => {
  const bytes = noise(100)
  const handle = {
    offset: 0 as number | null,
    readBytes(n: number) {
      const out = bytes.slice(this.offset ?? 0, (this.offset ?? 0) + n)
      this.offset = (this.offset ?? 0) + out.length
      return out
    },
  }
  const source = handleSource(handle, bytes.length)
  assert.ok(same(source.readAt(90, 20), bytes.subarray(90)))
  assert.ok(same(source.readAt(3, 4), bytes.subarray(3, 7)))
})
