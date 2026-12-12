import UTIF from 'utif2'

import { encodePng } from './png.ts'

/**
 * Multi-page TIFF → page images (AUDIT5 X3).
 *
 * Neither Android's image decoders nor the WebView draw TIFF, so pages are
 * decoded here (utif2: uncompressed, PackBits, LZW, Deflate, CCITT fax G3/G4,
 * JPEG) and re-encoded as PNG, which the viewer shows like a comic page.
 * Listing the pages reads only the directory; each page is decoded when it is
 * delivered, one at a time, so a 200-page fax holds one page in memory, not
 * 200.
 *
 * Decoding runs on the JS thread: utif2 cannot run on a worklet runtime. A
 * page is one synchronous step, a few hundred milliseconds for an A4 scan.
 * Pages over `MAX_PAGE_PIXELS` are refused, as the comic path refuses pages
 * that would take the WebView down.
 */

/** 40 megapixels: an A4 page scanned at 600 dpi is 35. */
export const MAX_PAGE_PIXELS = 40_000_000

export interface TiffPage {
  width: number
  height: number
  /** Index into the file's directories. */
  index: number
}

type Ifd = ReturnType<typeof UTIF.decode>[number]

export interface TiffDocument {
  pages: TiffPage[]
  /** PNG bytes for one page, or null when it cannot be decoded or is too large. */
  render(page: TiffPage): Uint8Array | null
}

export function openTiff(bytes: Uint8Array): TiffDocument {
  // utif2 wants an ArrayBuffer of exactly the file.
  const buffer = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? (bytes.buffer as ArrayBuffer)
    : (bytes.slice().buffer as ArrayBuffer)
  let ifds: Ifd[]
  try {
    ifds = UTIF.decode(buffer)
  } catch {
    throw new Error('This TIFF could not be read')
  }
  const pages: TiffPage[] = []
  ifds.forEach((ifd, index) => {
    const width = Number((ifd.t256 as number[] | undefined)?.[0] ?? 0)
    const height = Number((ifd.t257 as number[] | undefined)?.[0] ?? 0)
    // NewSubfileType bit 0: a reduced-size copy of another page, not a page.
    const subfile = Number((ifd.t254 as number[] | undefined)?.[0] ?? 0)
    if (width > 0 && height > 0 && !(subfile & 1)) pages.push({ width, height, index })
  })
  if (!pages.length) throw new Error('This TIFF has no pages')

  return {
    pages,
    render(page) {
      if (page.width * page.height > MAX_PAGE_PIXELS) return null
      try {
        const ifd = ifds[page.index]
        UTIF.decodeImage(buffer, ifd)
        const rgba = UTIF.toRGBA8(ifd)
        const png = encodePng(ifd.width, ifd.height, rgba)
        // The decoded pixels are the large part; drop them with the page.
        ;(ifd as { data?: Uint8Array }).data = new Uint8Array(0)
        return png
      } catch {
        return null
      }
    },
  }
}
