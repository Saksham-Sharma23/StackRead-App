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
 * No imports, so the tests run it directly.
 */

export interface TarEntry {
  name: string
  offset: number
  size: number
}

const BLOCK = 512

/** Whether bytes look like a tar archive: the ustar magic, or a valid header checksum. */
export function isTar(bytes: Uint8Array): boolean {
  if (bytes.length < BLOCK) return false
  const magic = ascii(bytes, 257, 5)
  if (magic === 'ustar') return true
  // Pre-POSIX tar has no magic; its header checksum still identifies it.
  return checksumOk(bytes, 0)
}

export function listTar(bytes: Uint8Array): TarEntry[] {
  const out: TarEntry[] = []
  let at = 0
  let longName: string | null = null
  while (at + BLOCK <= bytes.length) {
    // Two zero blocks end the archive; one is enough to stop.
    if (bytes[at] === 0 && isZeroBlock(bytes, at)) break
    if (!checksumOk(bytes, at)) break
    const size = octal(bytes, at + 124, 12)
    const type = String.fromCharCode(bytes[at + 156] || 0x30)
    const dataStart = at + BLOCK
    if (size < 0 || dataStart + size > bytes.length) break

    if (type === 'L') {
      // GNU long name: the next entry's name is this entry's data.
      longName = utf8(bytes.subarray(dataStart, dataStart + size)).replace(/\0+$/, '')
    } else if (type === 'x') {
      const path = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(utf8(bytes.subarray(dataStart, dataStart + size)))
      if (path) longName = path[1]
    } else {
      const prefix = ascii(bytes, at + 345, 155)
      const base = ascii(bytes, at + 0, 100)
      const name = longName ?? (prefix && ascii(bytes, at + 257, 5) === 'ustar' ? `${prefix}/${base}` : base)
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
