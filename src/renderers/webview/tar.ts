/**
 * A tar reader, for CBT comics (AUDIT5 X3).
 *
 * Tar stores files uncompressed, one after another, each behind a 512-byte
 * header. Listing an archive is reading headers, and reading an entry is a
 * `subarray`, so nothing is copied and no worker is needed. ustar long names
 * (`prefix` + `name`) and GNU `././@LongLink` and pax `path=` records are
 * understood, since comic tools write all three.
 *
 * Bounds are checked on every header: a size that runs past the end of the
 * data ends the listing rather than reading out of range.
 *
 * A listing reads headers only, wherever the archive is, so a comic on disk is
 * listed without being read (AUDIT7 R5).
 *
 * No imports, so the tests run it directly.
 */

/** Random access to an archive on disk. */
export interface TarSource {
  readonly size: number
  readAt(offset: number, length: number): Uint8Array
}

export interface TarEntry {
  name: string
  offset: number
  size: number
}

const BLOCK = 512
/** What `isTar` needs to see. */
export const TAR_HEADER_BYTES = BLOCK
/** Far more than any comic; a tar has no index, so each entry is another read. */
const MAX_ENTRIES = 20_000
/** Long names and pax records. A path is never near this. */
const MAX_RECORD_BYTES = 64 * 1024

/** Whether bytes look like a tar archive: the ustar magic, or a valid header checksum. */
export function isTar(bytes: Uint8Array): boolean {
  if (bytes.length < BLOCK) return false
  const magic = ascii(bytes, 257, 5)
  if (magic === 'ustar') return true
  // Pre-POSIX tar has no magic; its header checksum still identifies it.
  return checksumOk(bytes, 0)
}

export function listTar(archive: Uint8Array | TarSource): TarEntry[] {
  const source: TarSource =
    archive instanceof Uint8Array
      ? { size: archive.length, readAt: (offset, length) => archive.subarray(offset, offset + length) }
      : archive
  const out: TarEntry[] = []
  let at = 0
  let longName: string | null = null
  for (let n = 0; n < MAX_ENTRIES && at + BLOCK <= source.size; n++) {
    const header = source.readAt(at, BLOCK)
    if (header.length < BLOCK) break
    // Two zero blocks end the archive; one is enough to stop.
    if (header[0] === 0 && isZeroBlock(header, 0)) break
    if (!checksumOk(header, 0)) break
    const size = octal(header, 124, 12)
    const type = String.fromCharCode(header[156] || 0x30)
    const dataStart = at + BLOCK
    if (size < 0 || dataStart + size > source.size) break

    if (type === 'L' || type === 'x') {
      if (size > MAX_RECORD_BYTES) break
      const record = utf8(source.readAt(dataStart, size))
      if (type === 'L') {
        // GNU long name: the next entry's name is this entry's data.
        longName = record.replace(/\0+$/, '')
      } else {
        longName = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(record)?.[1] ?? longName
      }
    } else {
      const prefix = ascii(header, 345, 155)
      const base = ascii(header, 0, 100)
      const name = longName ?? (prefix && ascii(header, 257, 5) === 'ustar' ? `${prefix}/${base}` : base)
      longName = null
      // Regular files only: '0', or NUL in old archives.
      if ((type === '0' || type === '\0' || type === '7') && name) out.push({ name, offset: dataStart, size })
    }
    at = dataStart + Math.ceil(size / BLOCK) * BLOCK
  }
  return out
}

/** An entry's bytes: a view, not a copy. */
export function readTarEntry(bytes: Uint8Array, entry: TarEntry): Uint8Array {
  return bytes.subarray(entry.offset, entry.offset + entry.size)
}

function ascii(bytes: Uint8Array, at: number, len: number): string {
  let s = ''
  for (let i = at; i < at + len && i < bytes.length; i++) {
    if (bytes[i] === 0) break
    s += String.fromCharCode(bytes[i])
  }
  // Names are UTF-8 in practice; re-decode when any byte is high.
  return /[\x80-\xff]/.test(s) ? utf8(bytes.subarray(at, at + s.length)) : s
}

function utf8(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i]
    let cp = b
    let extra = 0
    if (b >= 0xf0) { cp = b & 7; extra = 3 } else if (b >= 0xe0) { cp = b & 15; extra = 2 } else if (b >= 0xc0) { cp = b & 31; extra = 1 }
    i++
    for (let k = 0; k < extra && i < bytes.length; k++, i++) cp = (cp << 6) | (bytes[i] & 63)
    out += String.fromCodePoint(cp > 0x10ffff ? 0xfffd : cp)
  }
  return out
}

function octal(bytes: Uint8Array, at: number, len: number): number {
  // GNU base-256 for sizes over 8 GB: far past any limit here, so refused.
  if (bytes[at] & 0x80) return -1
  const text = ascii(bytes, at, len).trim()
  if (!text) return 0
  return /^[0-7]+$/.test(text) ? parseInt(text, 8) : -1
}

function checksumOk(bytes: Uint8Array, at: number): boolean {
  const stored = octal(bytes, at + 148, 8)
  if (stored < 0) return false
  let sum = 0
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : bytes[at + i]
  return sum === stored
}

function isZeroBlock(bytes: Uint8Array, at: number): boolean {
  for (let i = 0; i < BLOCK; i++) if (bytes[at + i] !== 0) return false
  return true
}
