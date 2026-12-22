/**
 * A picture's width and height, from the first few kilobytes of its file.
 *
 * Pictures load as the reader comes near them (AUDIT7 R2, R5), so most of a long
 * book is on the page before its pictures are. Each needs its space kept from
 * the start, or the text jumps as they arrive and a saved place is somewhere
 * else on the next open.
 *
 * Null for anything not recognised or not complete enough: the picture still
 * loads, and only its space is unknown until it does.
 *
 * No imports, so the tests run it directly.
 */

export interface ImageSize {
  w: number
  h: number
}

/** Enough for every header but a JPEG's with a large thumbnail or colour profile in it. */
export const IMAGE_HEAD_BYTES = 4 * 1024
/** Where such a JPEG's size is, nearly always. Tried only when the first read was not enough. */
export const IMAGE_HEAD_BYTES_MAX = 96 * 1024

export function imageSize(b: Uint8Array): ImageSize | null {
  const size = readSize(b)
  // Outside this it is not a picture anyone drew, whatever the header says.
  return size && size.w > 0 && size.h > 0 && size.w <= 60_000 && size.h <= 60_000 ? size : null
}

function readSize(b: Uint8Array): ImageSize | null {
  const be16 = (at: number) => (b[at] << 8) | b[at + 1]
  const le16 = (at: number) => b[at] | (b[at + 1] << 8)
  const be32 = (at: number) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0
  const le32 = (at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0
  const is = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) if (b[at + i] !== text.charCodeAt(i)) return false
    return true
  }

  if (b.length < 26) return null
  if (b[0] === 0x89 && is(1, 'PNG')) return { w: be32(16), h: be32(20) }
  if (is(0, 'GIF8')) return { w: le16(6), h: le16(8) }
  if (is(0, 'BM')) return { w: le32(18), h: Math.abs(le32(22) | 0) }

  if (is(0, 'RIFF') && is(8, 'WEBP') && b.length >= 30) {
    if (is(12, 'VP8X')) return { w: 1 + (le32(24) & 0xffffff), h: 1 + ((le32(26) >>> 8) & 0xffffff) }
    if (is(12, 'VP8L')) {
      const bits = le32(21)
      return { w: 1 + (bits & 0x3fff), h: 1 + ((bits >>> 14) & 0x3fff) }
    }
    if (is(12, 'VP8 ')) return { w: le16(26) & 0x3fff, h: le16(28) & 0x3fff }
    return null
  }

  if (b[0] !== 0xff || b[1] !== 0xd8) return null

  // JPEG: segments, each with its length, up to the one that holds the size.
  let sideways = false
  let at = 2
  while (at + 9 < b.length) {
    if (b[at] !== 0xff) return null
    const marker = b[at + 1]
    // Padding before a marker.
    if (marker === 0xff) {
      at++
      continue
    }
    const frame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (frame) {
      const h = be16(at + 5)
      const w = be16(at + 7)
      return sideways ? { w: h, h: w } : { w, h }
    }
    // The browser turns a photo the way its Exif says, which swaps the two.
    if (marker === 0xe1 && is(at + 4, 'Exif')) sideways = exifIsSideways(b, at + 10)
    at += 2 + be16(at + 2)
  }
  return null
}

/** Whether an Exif block (at its TIFF header) turns the picture a quarter turn. */
function exifIsSideways(b: Uint8Array, tiff: number): boolean {
  const little = b[tiff] === 0x49
  const u16 = (at: number) => (little ? b[at] | (b[at + 1] << 8) : (b[at] << 8) | b[at + 1])
  const u32 = (at: number) => (little ? u16(at) + u16(at + 2) * 65536 : u16(at) * 65536 + u16(at + 2))
  const ifd = tiff + u32(tiff + 4)
  if (!(ifd + 2 <= b.length)) return false
  const count = Math.min(u16(ifd), 100)
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12
    if (entry + 12 > b.length) return false
    if (u16(entry) === 0x0112) return u16(entry + 8) >= 5
  }
  return false
}
