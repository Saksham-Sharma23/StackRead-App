import { test } from 'node:test'
import assert from 'node:assert/strict'
import { strFromU8, strToU8, unzipSync } from 'fflate'

import { extractEntry, readDirectory, type ZipSource } from '../storage/zipDirectory.ts'
import { createZip, type ZipSink } from '../storage/zipWriter.ts'

/*
 * Backups of any size are written as real ZIPs (AUDIT7 D5): ZIP64 records past
 * 4 GB and past 65,535 entries, plain ones below, and every length in place
 * rather than after the data.
 */

const noStep = async () => {}

/** A file that remembers what was written where, so 5 GB of nothing costs nothing. */
function sparseFile(start = 0): ZipSink & ZipSource {
  const pieces: { at: number; bytes: Uint8Array }[] = []
  let size = start
  return {
    offset: start,
    get size() {
      return size
    },
    writeBytes(bytes) {
      const at = this.offset!
      const over = pieces.find((p) => at >= p.at && at + bytes.length <= p.at + p.bytes.length)
      if (over) over.bytes.set(bytes, at - over.at)
      else pieces.push({ at, bytes: bytes.slice() })
      this.offset = at + bytes.length
      size = Math.max(size, this.offset)
    },
    readAt(offset, length) {
      const out = new Uint8Array(Math.max(0, Math.min(length, size - offset)))
      for (const p of pieces) {
        const from = Math.max(p.at, offset)
        const to = Math.min(p.at + p.bytes.length, offset + out.length)
        if (from < to) out.set(p.bytes.subarray(from - p.at, to - p.at), from - offset)
      }
      return out
    },
  }
}

/** Hands out `bytes` a little at a time, as a file is read. */
function inPieces(bytes: Uint8Array, size = 700): () => Uint8Array {
  let at = 0
  return () => bytes.subarray(at, (at += size))
}

async function build(file: ZipSink, entries: [string, Uint8Array, number?][]): Promise<void> {
  const zip = createZip(file)
  for (const [name, bytes, declared] of entries) await zip.add(name, declared ?? bytes.length, inPieces(bytes), noStep)
  zip.finish()
}

async function readBack(source: ZipSource): Promise<Record<string, Uint8Array>> {
  const out: Record<string, Uint8Array> = {}
  for (const entry of readDirectory(source, 100_000)) {
    const parts: Uint8Array[] = []
    await extractEntry(source, entry, (c) => void parts.push(c.slice()), noStep)
    out[entry.name] = new Uint8Array(Buffer.concat(parts))
  }
  return out
}

const noise = (n: number, seed: number) => new Uint8Array(n).map((_, i) => (i * i * seed + (i >> 3)) % 251)
const GB = 1024 ** 3

test('an ordinary backup is a plain ZIP that other tools read', async () => {
  const file = sparseFile()
  const inner = noise(5000, 3)
  await build(file, [['library.json', strToU8('{"a":1}')], ['files/x.epub', inner], ['files/empty.txt', new Uint8Array(0)], ['files/Página – 日本.txt', strToU8('é')]])
  const whole = file.readAt(0, file.size)

  const other = unzipSync(whole)
  assert.deepEqual(Object.keys(other), ['library.json', 'files/x.epub', 'files/empty.txt', 'files/Página – 日本.txt'])
  assert.deepEqual(other['files/x.epub'], inner)
  assert.equal(strFromU8(other['library.json']), '{"a":1}')
  assert.deepEqual(await readBack(file), other)

  // Lengths and checksum are in the header, not after the data: a reader that
  // goes front to back never has to guess where a file ends (D1's cause).
  const header = new DataView(whole.buffer)
  assert.equal(header.getUint16(6, true) & 8, 0, 'no "length follows" flag')
  assert.equal(header.getUint32(18, true), 7)
  assert.notEqual(header.getUint32(14, true), 0)
})

test('an empty library is still a valid archive', async () => {
  const file = sparseFile()
  await build(file, [])
  assert.deepEqual(readDirectory(file, 10), [])
})

test('files past 4 GB keep their real place', async () => {
  const file = sparseFile(5 * GB)
  await build(file, [['one', noise(3000, 5)], ['two', noise(100, 7)]])
  const entries = readDirectory(file, 10)
  assert.deepEqual(entries.map((e) => e.offset), [5 * GB, 5 * GB + 33 + 3000])
  assert.deepEqual(await readBack(file), { one: noise(3000, 5), two: noise(100, 7) })
})

test('a file recorded as over 4 GB carries 64-bit lengths, filled in afterwards', async () => {
  const file = sparseFile()
  // The header is laid out from the size the file system gives; the lengths in
  // it are what was actually read.
  await build(file, [['huge', noise(2000, 9), 5 * GB], ['after', strToU8('next')]])
  const extra = new DataView(file.readAt(34, 20).buffer)
  assert.equal(extra.getUint16(0, true), 1)
  assert.equal(extra.getBigUint64(4, true), 2000n)
  assert.equal(extra.getBigUint64(12, true), 2000n)
  assert.deepEqual(await readBack(file), { huge: noise(2000, 9), after: strToU8('next') })
})

test('a backup of more than 65,535 files counts them all', async () => {
  // Flat, not sparse: looking up where each fill-in goes would take longer than
  // everything else here.
  const flat = new Uint8Array(12_000_000)
  const sink: ZipSink = {
    offset: 0,
    writeBytes(bytes) {
      flat.set(bytes, this.offset!)
      this.offset! += bytes.length
    },
  }
  const zip = createZip(sink)
  const one = strToU8('x')
  for (let i = 0; i < 66_000; i++) await zip.add(`files/${i}`, 1, inPieces(one), noStep)
  const size = zip.finish()
  const source: ZipSource = { size, readAt: (offset, length) => flat.slice(offset, Math.min(offset + length, size)) }

  const entries = readDirectory(source, 100_000)
  assert.equal(entries.length, 66_000)
  assert.equal(entries[65_999].name, 'files/65999')
  // And by the count in the ZIP64 record, which is what other tools trust.
  const tail = new DataView(flat.buffer, size - 98, 98)
  assert.equal(tail.getUint32(0, true), 0x06064b50)
  assert.equal(tail.getBigUint64(32, true), 66_000n)
})

test('a file that fails to read stops the export', async () => {
  const zip = createZip(sparseFile())
  await assert.rejects(zip.add('a', 10, () => { throw new Error('disk') }, noStep), /disk/)
})
