import { strToU8 } from 'fflate'

import { updateCrc } from './zipDirectory.ts'

/**
 * Writes a ZIP of stored files, of any size, a chunk at a time.
 *
 * ## Why not fflate's `Zip`
 *
 * It has no ZIP64. Past 4 GB the positions it writes wrap round to zero, and
 * past 65,535 entries the count does, with no error either time (AUDIT7 D5): a
 * library of scans or comics reaches 4 GB easily, and the backup looked fine
 * until something other than this app tried to read it.
 *
 * It also puts each file's length after its data, because it writes a stream.
 * This writes to a file, so it goes back and fills the length in, and a reader
 * never has to guess where a file ends.
 *
 * Nothing is compressed: books, comics and photographs already are.
 *
 * Free of device APIs, so the tests run it.
 */

/** Where the archive goes: a file open for writing, positioned at will. */
export interface ZipSink {
  offset: number | null
  writeBytes(bytes: Uint8Array): void
}

const LOCAL_HEADER = 0x04034b50
const DIRECTORY_ENTRY = 0x02014b50
const ZIP64_EOCD = 0x06064b50
const ZIP64_LOCATOR = 0x07064b50
const EOCD = 0x06054b50
/** A 32-bit field holding this has its real value in a ZIP64 record. */
const IN_ZIP64 = 0xffffffff
const FOUR_GB = 0x100000000
/** Versions "needed to extract": 2.0, and 4.5 for ZIP64. */
const PLAIN = 20
const LARGE = 45
/** Names are UTF-8. */
const UTF8_NAMES = 0x800
/** Directory bytes gathered per write. */
const DIRECTORY_CHUNK_BYTES = 256 * 1024

interface Written {
  name: Uint8Array
  crc: number
  size: number
  offset: number
}

export interface ZipWriter {
  /**
   * Adds one file. `next` returns its next bytes, and none at the end; `size`
   * is how long it is expected to be. `step` is awaited before each chunk:
   * yield there, or throw to stop.
   */
  add(name: string, size: number, next: () => Uint8Array, step: () => Promise<void>): Promise<void>
  /** Writes the directory. Returns where the archive ends. */
  finish(): number
}

/** An archive starting where the sink is: at the beginning, for a new file. */
export function createZip(sink: ZipSink, date = new Date()): ZipWriter {
  const entries: Written[] = []
  const stamp = dosTime(date)
  let end = sink.offset ?? 0

  const write = (bytes: Uint8Array): void => {
    sink.writeBytes(bytes)
    end += bytes.length
  }

  return {
    async add(name, expected, next, step) {
      const nameBytes = strToU8(name)
      const offset = end
      // Decided before the data, since the header's own length depends on it.
      const large = expected >= IN_ZIP64

      const header = record(30 + nameBytes.length + (large ? 20 : 0))
      header.u32(LOCAL_HEADER)
      header.u16(large ? LARGE : PLAIN)
      header.u16(UTF8_NAMES)
      header.u16(0)
      header.u32(stamp)
      // CRC and lengths: filled in below, once the data has been read.
      header.u32(0)
      header.u32(large ? IN_ZIP64 : 0)
      header.u32(large ? IN_ZIP64 : 0)
      header.u16(nameBytes.length)
      header.u16(large ? 20 : 0)
      header.bytes(nameBytes)
      if (large) {
        header.u16(1)
        header.u16(16)
      }
      write(header.out)

      let size = 0
      let crc = IN_ZIP64
      for (;;) {
        await step()
        const chunk = next()
        if (!chunk.length) break
        crc = updateCrc(crc, chunk)
        size += chunk.length
        write(chunk)
      }
      crc = (crc ^ IN_ZIP64) >>> 0
      if (size >= IN_ZIP64 && !large) throw new Error('zip: a file grew past 4 GB while it was being added')

      const checked = record(large ? 4 : 12)
      checked.u32(crc)
      if (!large) {
        checked.u32(size)
        checked.u32(size)
      }
      sink.offset = offset + 14
      sink.writeBytes(checked.out)
      if (large) {
        const lengths = record(16)
        lengths.u64(size)
        lengths.u64(size)
        sink.offset = offset + 30 + nameBytes.length + 4
        sink.writeBytes(lengths.out)
      }
      sink.offset = end

      entries.push({ name: nameBytes, crc, size, offset })
    },

    finish() {
      const start = end
      let held: Uint8Array[] = []
      let heldBytes = 0
      const flush = (): void => {
        const block = new Uint8Array(heldBytes)
        let at = 0
        for (const part of held) {
          block.set(part, at)
          at += part.length
        }
        write(block)
        held = []
        heldBytes = 0
      }

      for (const entry of entries) {
        const bigSize = entry.size >= IN_ZIP64
        const bigOffset = entry.offset >= IN_ZIP64
        // Only the fields that need it, in this order: size twice, then place.
        const extra = (bigSize ? 16 : 0) + (bigOffset ? 8 : 0)
        const line = record(46 + entry.name.length + (extra ? 4 + extra : 0))
        line.u32(DIRECTORY_ENTRY)
        line.u16(extra ? LARGE : PLAIN)
        line.u16(extra ? LARGE : PLAIN)
        line.u16(UTF8_NAMES)
        line.u16(0)
        line.u32(stamp)
        line.u32(entry.crc)
        line.u32(bigSize ? IN_ZIP64 : entry.size)
        line.u32(bigSize ? IN_ZIP64 : entry.size)
        line.u16(entry.name.length)
        line.u16(extra ? 4 + extra : 0)
        line.u16(0) // comment
        line.u16(0) // disk
        line.u16(0) // internal attributes
        line.u32(0) // external attributes
        line.u32(bigOffset ? IN_ZIP64 : entry.offset)
        line.bytes(entry.name)
        if (extra) {
          line.u16(1)
          line.u16(extra)
          if (bigSize) {
            line.u64(entry.size)
            line.u64(entry.size)
          }
          if (bigOffset) line.u64(entry.offset)
        }
        held.push(line.out)
        heldBytes += line.out.length
        if (heldBytes >= DIRECTORY_CHUNK_BYTES) flush()
      }
      if (heldBytes) flush()

      const bytes = end - start
      const count = entries.length
      const large = count >= 0xffff || start >= IN_ZIP64 || bytes >= IN_ZIP64
      if (large) {
        const at = end
        const big = record(56 + 20)
        big.u32(ZIP64_EOCD)
        big.u64(44)
        big.u16(LARGE)
        big.u16(LARGE)
        big.u32(0)
        big.u32(0)
        big.u64(count)
        big.u64(count)
        big.u64(bytes)
        big.u64(start)
        big.u32(ZIP64_LOCATOR)
        big.u32(0)
        big.u64(at)
        big.u32(1)
        write(big.out)
      }
      const last = record(22)
      last.u32(EOCD)
      last.u16(0)
      last.u16(0)
      last.u16(large ? 0xffff : count)
      last.u16(large ? 0xffff : count)
      last.u32(large ? IN_ZIP64 : bytes)
      last.u32(large ? IN_ZIP64 : start)
      last.u16(0)
      write(last.out)
      return end
    },
  }
}

/** A fixed-length little-endian record, filled front to back. */
function record(length: number) {
  const out = new Uint8Array(length)
  const view = new DataView(out.buffer)
  let at = 0
  return {
    out,
    u16(value: number) {
      view.setUint16(at, value, true)
      at += 2
    },
    u32(value: number) {
      view.setUint32(at, value, true)
      at += 4
    },
    u64(value: number) {
      view.setUint32(at, value % FOUR_GB, true)
      view.setUint32(at + 4, Math.floor(value / FOUR_GB), true)
      at += 8
    },
    bytes(value: Uint8Array) {
      out.set(value, at)
      at += value.length
    },
  }
}

/** MS-DOS time and date, as one field. The format starts in 1980. */
function dosTime(d: Date): number {
  const year = Math.min(127, Math.max(0, d.getFullYear() - 1980))
  const date = (year << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)
  return ((date << 16) | time) >>> 0
}
