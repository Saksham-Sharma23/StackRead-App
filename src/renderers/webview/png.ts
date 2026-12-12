import { zlibSync } from 'fflate'

/**
 * A minimal PNG encoder, for pages decoded from formats the browser cannot
 * draw (multi-page TIFF, AUDIT5 X3).
 *
 * Picks the smallest colour type the pixels allow: greyscale when every pixel
 * is grey and opaque (scanned documents, fax pages), RGB when opaque, RGBA
 * otherwise. Greyscale rows are stored unfiltered, colour rows with the Sub
 * filter, which is cheap and helps zlib on photographs.
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array, start: number, end: number): number {
  let c = 0xffffffff
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out, 4, 8 + data.length))
  return out
}

export function encodePng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  let grey = true
  let opaque = true
  for (let i = 0; i < width * height * 4 && (grey || opaque); i += 4) {
    if (rgba[i + 3] !== 255) opaque = false
    if (rgba[i] !== rgba[i + 1] || rgba[i] !== rgba[i + 2]) grey = false
  }
  const colourType = grey && opaque ? 0 : opaque ? 2 : 6
  const channels = colourType === 0 ? 1 : colourType === 2 ? 3 : 4
  const stride = width * channels + 1
  const raw = new Uint8Array(stride * height)
  for (let y = 0; y < height; y++) {
    const row = y * stride
    raw[row] = colourType === 0 ? 0 : 1
    for (let x = 0; x < width; x++) {
      const src = (y * width + x) * 4
      const dst = row + 1 + x * channels
      for (let c = 0; c < channels; c++) {
        const value = channels === 1 ? rgba[src] : rgba[src + c]
        // Sub filter: the byte minus the same channel one pixel left.
        raw[dst + c] = colourType === 0 || x === 0 ? value : (value - rgba[src - 4 + c]) & 0xff
      }
    }
  }
  const header = new Uint8Array(13)
  const hv = new DataView(header.buffer)
  hv.setUint32(0, width)
  hv.setUint32(4, height)
  header[8] = 8
  header[9] = colourType
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlibSync(raw, { level: 6 })),
    chunk('IEND', new Uint8Array(0)),
  ]
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}
