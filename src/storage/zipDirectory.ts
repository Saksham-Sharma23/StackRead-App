import { Inflate, strFromU8 } from 'fflate'

/**
 * Reads a ZIP from storage by its index, one entry at a time.
 *
 * ## Why not fflate's streaming `Unzip`
 *
 * A ZIP written as a stream stores an entry's length *after* its data, and that
 * is how our own backups were written until AUDIT7 D5 (`ZipPassThrough`). A reader going front
 * to back therefore has to guess where a stored entry ends, by looking for the
 * signature that starts the next record. An EPUB, a comic, a Word file or a
 * ZIP is itself full of those signatures, so the guess was wrong for exactly
 * those files: a restore cut them short or ran them together, and reported
 * success (AUDIT7 D1, D2).
 *
 * The central directory at the end of every ZIP records each entry's position,
 * length and checksum. Reading that first removes the guess, and gives two
 * things the stream could not:
 *
 *  - a file cut short has no directory, so it is refused before anything is
 *    written (AUDIT7 D3);
 *  - every entry is checked against its recorded length and CRC-32, so damage
 *    is an error rather than a book that will not open next month.
 *
 * Free of device APIs, so the tests run it on real archives. Nothing here holds
 * an entry, or the archive, in memory whole.
 */

/** Random access to the archive's bytes. */
export interface ZipSource {
  readonly size: number
  /** Bytes from `offset`; may return fewer than asked, none only at the end. */
  readAt(offset: number, length: number): Uint8Array
}

export interface ZipEntry {
  name: string
  /** 0 is stored, 8 is deflated; `extractEntry` refuses anything else. */
  method: number
  encrypted: boolean
  crc: number
  compressedSize: number
  size: number
  /** Where the entry's local header starts. */
  offset: number
}

/** The archive, or one entry in it, is damaged or uses something unsupported. */
export class ZipReadError extends Error {
  constructor(detail: string) {
    super(`zip: ${detail}`)
    this.name = 'ZipReadError'
  }
}

/** More entries than the caller allows. */
export class ZipTooManyEntriesError extends ZipReadError {
  constructor() {
    super('too many entries')
    this.name = 'ZipTooManyEntriesError'
  }
}

/** The part of `expo-file-system`'s `FileHandle` this needs. */
interface SeekableHandle {
  offset: number | null
  readBytes(length: number): Uint8Array
}

/** A `ZipSource` over an open file. The caller closes the handle. */
export function handleSource(handle: SeekableHandle, size: number): ZipSource {
  return {
    size,
    readAt(offset, length) {
      handle.offset = offset
      return handle.readBytes(length)
    },
  }
}

const EOCD = 0x06054b50
const EOCD_BYTES = 22
const ZIP64_LOCATOR = 0x07064b50
const ZIP64_LOCATOR_BYTES = 20
const ZIP64_EOCD = 0x06064b50
const ZIP64_EOCD_BYTES = 56
const DIRECTORY_ENTRY = 0x02014b50
const DIRECTORY_ENTRY_BYTES = 46
const LOCAL_HEADER = 0x04034b50
const LOCAL_HEADER_BYTES = 30
/** An archive comment is at most this long, so the record is at most this far in. */
const MAX_COMMENT_BYTES = 0xffff
/** The value of a 32-bit field whose real value is in a ZIP64 record. */
const IN_ZIP64 = 0xffffffff
const FOUR_GB = 0x100000000

/**
 * The directory is held in memory while it is parsed. A backup of 100,000 files
 * needs about 15 MB; far past this is not an archive anyone made to be read.
 */
const MAX_DIRECTORY_BYTES = 64 * 1024 * 1024

/** Read per step for stored entries: 256 KB keeps one step short on a phone. */
const STORED_CHUNK_BYTES = 256 * 1024
/**
 * Read per step for compressed ones. Smaller, because deflate can expand about
 * a thousand times and fflate returns a step's output in one piece: this is
 * what bounds the memory a crafted entry can claim.
 */
const DEFLATED_CHUNK_BYTES = 64 * 1024

/** Exactly `length` bytes from `offset`, however the source hands them out. */
export function readExactly(source: ZipSource, offset: number, length: number): Uint8Array {
  if (offset < 0 || length < 0 || offset + length > source.size) throw new ZipReadError('read past the end')
  const first = source.readAt(offset, length)
  if (first.length === length) return first
  const out = new Uint8Array(length)
  let at = 0
  let part = first
  for (;;) {
    if (part.length === 0) throw new ZipReadError('file ended early')
    out.set(part, at)
    at += part.length
    if (at >= length) return out
    part = source.readAt(offset + at, length - at)
  }
}

const viewOf = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

/** A 64-bit little-endian field. Exact up to 2^53, far past any file. */
const u64 = (view: DataView, at: number): number => view.getUint32(at, true) + view.getUint32(at + 4, true) * FOUR_GB

interface DirectoryPlace {
  start: number
  bytes: number
  /** Offsets were written modulo 4 GB; see `locateDirectory`. */
  wrapped: boolean
}

/**
 * Finds the directory.
 *
 * It must end exactly where the end record starts. That is what refuses a
 * truncated archive whose last whole entry is itself a ZIP: the tail then holds
 * a perfectly good end record, but it belongs to the inner file, and its
 * directory is not where the outer archive's would be.
 */
function locateDirectory(source: ZipSource): DirectoryPlace {
  const tailBytes = Math.min(source.size, EOCD_BYTES + MAX_COMMENT_BYTES)
  const tailStart = source.size - tailBytes
  const tail = readExactly(source, tailStart, tailBytes)
  const view = viewOf(tail)

  for (let at = tailBytes - EOCD_BYTES; at >= 0; at--) {
    if (view.getUint32(at, true) !== EOCD) continue
    if (at + EOCD_BYTES + view.getUint16(at + 20, true) > tailBytes) continue

    const end = tailStart + at
    const bytes = view.getUint32(at + 12, true)
    const start = view.getUint32(at + 16, true)
    const count = view.getUint16(at + 10, true)

    if (bytes === IN_ZIP64 || start === IN_ZIP64 || count === 0xffff) {
      const zip64 = locateZip64(source, end)
      if (zip64) return zip64
    }

    /*
     * fflate writes no ZIP64 records, so in a backup over 4 GB the offsets it
     * wrote have wrapped round. The directory still ends at the end record, so
     * its true start is known, and being off by a whole number of 4 GB is what
     * identifies the case. Entry offsets are unwrapped in `readDirectory`.
     */
    const actual = end - bytes
    const shift = actual - start
    if (actual >= 0 && shift >= 0 && shift % FOUR_GB === 0) return { start: actual, bytes, wrapped: shift > 0 }

    // Some tools add the ZIP64 records to every archive, needed or not. They sit
    // between the directory and this record, so the check above cannot pass.
    const zip64 = locateZip64(source, end)
    if (zip64) return zip64
  }
  throw new ZipReadError('no usable directory; the file is damaged or incomplete')
}

function locateZip64(source: ZipSource, end: number): DirectoryPlace | null {
  if (end < ZIP64_LOCATOR_BYTES + ZIP64_EOCD_BYTES) return null
  const locator = viewOf(readExactly(source, end - ZIP64_LOCATOR_BYTES, ZIP64_LOCATOR_BYTES))
  if (locator.getUint32(0, true) !== ZIP64_LOCATOR) return null
  const recordAt = u64(locator, 8)
  if (recordAt + ZIP64_EOCD_BYTES > source.size) return null
  const record = viewOf(readExactly(source, recordAt, ZIP64_EOCD_BYTES))
  if (record.getUint32(0, true) !== ZIP64_EOCD) return null
  const bytes = u64(record, 40)
  const start = u64(record, 48)
  return start + bytes === recordAt ? { start, bytes, wrapped: false } : null
}

/** Every entry in the archive, in directory order. Throws `ZipReadError`. */
export function readDirectory(source: ZipSource, maxEntries: number): ZipEntry[] {
  const place = locateDirectory(source)
  if (place.bytes > MAX_DIRECTORY_BYTES) throw new ZipTooManyEntriesError()
  const raw = readExactly(source, place.start, place.bytes)
  const view = viewOf(raw)
  const entries: ZipEntry[] = []

  // Read to the end of the directory rather than by the recorded count, which
  // is 16 bits and wraps at 65,536 entries.
  let at = 0
  let base = 0
  let previous = 0
  while (at < raw.length) {
    if (at + DIRECTORY_ENTRY_BYTES > raw.length || view.getUint32(at, true) !== DIRECTORY_ENTRY) {
      throw new ZipReadError('bad directory entry')
    }
    if (entries.length >= maxEntries) throw new ZipTooManyEntriesError()

    const flags = view.getUint16(at + 8, true)
    const nameBytes = view.getUint16(at + 28, true)
    const extraBytes = view.getUint16(at + 30, true)
    const nameAt = at + DIRECTORY_ENTRY_BYTES
    const extraAt = nameAt + nameBytes
    const next = extraAt + extraBytes + view.getUint16(at + 32, true)
    if (next > raw.length) throw new ZipReadError('bad directory entry')

    const entry: ZipEntry = {
      // Bit 11 marks UTF-8; without it, the bytes are read one to one.
      name: strFromU8(raw.subarray(nameAt, extraAt), (flags & 0x800) === 0),
      method: view.getUint16(at + 10, true),
      encrypted: (flags & 1) !== 0,
      crc: view.getUint32(at + 16, true),
      compressedSize: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      offset: view.getUint32(at + 42, true),
    }
    if (entry.size === IN_ZIP64 || entry.compressedSize === IN_ZIP64 || entry.offset === IN_ZIP64) {
      applyZip64Extra(entry, view, extraAt, extraAt + extraBytes)
    }
    if (place.wrapped) {
      // Written in order, so an offset going backwards has passed another 4 GB.
      if (entry.offset + base < previous) base += FOUR_GB
      entry.offset += base
      previous = entry.offset
    }
    entries.push(entry)
    at = next
  }
  return entries
}

/** Replaces the fields marked `IN_ZIP64`, which are stored in this order. */
function applyZip64Extra(entry: ZipEntry, view: DataView, from: number, to: number): void {
  for (let at = from; at + 4 <= to; ) {
    const id = view.getUint16(at, true)
    const end = at + 4 + view.getUint16(at + 2, true)
    if (id === 0x0001 && end <= to) {
      let field = at + 4
      const take = (current: number): number => {
        if (current !== IN_ZIP64 || field + 8 > end) return current
        const value = u64(view, field)
        field += 8
        return value
      }
      entry.size = take(entry.size)
      entry.compressedSize = take(entry.compressedSize)
      entry.offset = take(entry.offset)
      return
    }
    at = end
  }
}

/** Where an entry's data begins. Its length from there is checked to be in the file. */
function dataStart(source: ZipSource, entry: ZipEntry): number {
  const header = viewOf(readExactly(source, entry.offset, LOCAL_HEADER_BYTES))
  if (header.getUint32(0, true) !== LOCAL_HEADER) throw new ZipReadError('bad local header')
  // Name and extra lengths are the local header's own; they may differ from the
  // directory's.
  const start = entry.offset + LOCAL_HEADER_BYTES + header.getUint16(26, true) + header.getUint16(28, true)
  if (start + entry.compressedSize > source.size) throw new ZipReadError('entry runs past the archive')
  return start
}

/** An entry's bytes as they are in the archive, still compressed; or the first `length` of them. */
export function rawEntry(source: ZipSource, entry: ZipEntry, length = Infinity): Uint8Array {
  return readExactly(source, dataStart(source, entry), Math.min(length, entry.compressedSize))
}

/**
 * Streams one entry's contents to `write`, then checks them.
 *
 * `step` is awaited before each read: yield there, or throw to stop. Throws
 * `ZipReadError` if the entry is damaged, in which case what was written is not
 * the file and the caller must discard it. Anything `write` or `step` throws
 * passes through unchanged.
 */
export async function extractEntry(
  source: ZipSource,
  entry: ZipEntry,
  write: (chunk: Uint8Array) => void,
  step: () => Promise<void>,
): Promise<void> {
  if (entry.encrypted) throw new ZipReadError('entry is encrypted')
  if (entry.method !== 0 && entry.method !== 8) throw new ZipReadError(`compression method ${entry.method}`)

  let at = dataStart(source, entry)
  const end = at + entry.compressedSize

  let size = 0
  let crc = 0xffffffff
  const emit = (chunk: Uint8Array): void => {
    if (chunk.length === 0) return
    size += chunk.length
    // Checked as it arrives, so an entry that lies about its size stops here
    // rather than after filling the disk.
    if (size > entry.size) throw new ZipReadError('entry is larger than recorded')
    crc = updateCrc(crc, chunk)
    write(chunk)
  }

  if (entry.method === 0) {
    while (at < end) {
      await step()
      const chunk = readExactly(source, at, Math.min(STORED_CHUNK_BYTES, end - at))
      at += chunk.length
      emit(chunk)
    }
  } else {
    const inflate = new Inflate((chunk) => emit(chunk))
    while (at < end) {
      await step()
      const chunk = readExactly(source, at, Math.min(DEFLATED_CHUNK_BYTES, end - at))
      at += chunk.length
      try {
        inflate.push(chunk, at >= end)
      } catch (err) {
        // fflate's own errors carry a numeric code; `emit`'s pass through.
        if (typeof (err as { code?: unknown }).code === 'number') throw new ZipReadError('bad compressed data')
        throw err
      }
    }
  }

  if (size !== entry.size) throw new ZipReadError('entry is shorter than recorded')
  if ((crc ^ 0xffffffff) >>> 0 !== entry.crc) throw new ZipReadError('checksum does not match')
}

const CRC_TABLE = /* @__PURE__ */ (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

/** One more chunk of a CRC-32, before its final inversion. fflate has this but does not export it. */
export function updateCrc(crc: number, chunk: Uint8Array): number {
  let c = crc
  for (let i = 0; i < chunk.length; i++) c = CRC_TABLE[(c ^ chunk[i]) & 0xff] ^ (c >>> 8)
  return c
}

/**
 * How long work may hold the JS thread before yielding: under one frame, so the
 * busy indicator keeps moving.
 */
const SLICE_MS = 12

/** A `step` that yields only once its time slice is used, not on every call. */
export function timeSliced(pause: () => Promise<void>): () => Promise<void> {
  let since = Date.now()
  return async () => {
    if (Date.now() - since < SLICE_MS) return
    await pause()
    since = Date.now()
  }
}
