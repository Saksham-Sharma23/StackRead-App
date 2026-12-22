import { File, FileMode } from 'expo-file-system'

import { LIBRARY_DIR } from './paths'
import { MAX_PREPARE_BYTES } from './formats'
import { openArchive, openStoredArchive, type ArchiveHandle } from '../renderers/webview/offload'
import { findComicCover, findEpubCover, findFb2Cover, type CoverBytes } from './coverSelect'
import { isTar, listTar, TAR_HEADER_BYTES } from '../renderers/webview/tar'
import { peekFile, storedFile } from './storedFile'
import { handleSource, readExactly } from './zipDirectory'

export type { CoverBytes } from './coverSelect'
export { extensionOfPath } from './coverSelect'

/**
 * Extracts a *cover image* from a container format, as raw bytes.
 *
 * Deliberately separate from `renderers/webview/prepare.ts`. That module builds
 * a whole document for display — it unzips everything, sanitises every chapter
 * and base64-encodes every image. A thumbnail needs exactly one image and none
 * of that work, and routing covers through the render pipeline would mean
 * parsing an entire book to draw a 320px card.
 *
 * Everything here returns bytes rather than a URI, so the caller decides where
 * the file lands. `storage/thumbs.ts` writes it beside the file it belongs to,
 * the same as an image thumbnail.
 *
 * Formats that carry no cover return null and the card falls back to its format
 * badge, which is a perfectly good card.
 */

/**
 * Extracts cover bytes for a stored file, or null when it carries none.
 *
 * Only handles zip-based containers. PDF covers are rendered natively by the
 * PDF renderer rather than extracted, because a PDF page is drawn, not stored.
 */
export async function extractCover(
  storedName: string,
  format: CoverFormat,
): Promise<CoverBytes | null> {
  const file = new File(LIBRARY_DIR, storedName)
  if (!file.exists) return null

  /*
   * The same ceiling opening the file uses ([AUDIT4 A1](../../docs/history/AUDIT4.md)).
   *
   * This path runs for every uncovered card on the board, with nothing the user
   * asked for at stake — a book too large to open is too large to read whole
   * into JS for a thumbnail. Returning null records the attempt as failed, so
   * it is not retried on every launch.
   */
  const limit = MAX_PREPARE_BYTES[format]
  if (limit !== undefined && (file.size ?? 0) > limit) return null

  /*
   * Opened as a handle, not unzipped whole ([AUDIT4 A6](../../docs/history/AUDIT4.md)).
   *
   * `findEpubCover` / `findComicCover` request entries by name — container,
   * OPF, the cover image — with sizes checked against the central directory
   * first. This used to decompress every chapter and illustration in the book
   * to keep one image.
   *
   * On the **prefetch** lane: covers are speculative work for cards the user
   * may never open, and on the user lane they queued a book the user did open
   * behind them.
   */
  let archive: ArchiveHandle
  try {
    if (format === 'comic' && isTar(peekFile(file, TAR_HEADER_BYTES))) return await tarCover(file)
    if (format === 'epub' || format === 'comic') {
      archive = await openStoredArchive(storedFile(file), 'prefetch')
    } else {
      /*
       * The formats that are not (only) zips (AUDIT5 X3). An FB2 carries its
       * cover as base64 in the book itself; a TIFF's cover is its first page,
       * decoded.
       */
      const bytes = await file.bytes()
      if (format === 'tiff') return await tiffCover(bytes)
      if (format === 'mobi') return (await import('../renderers/webview/mobi')).mobiCover(bytes)
      if (!isZipBytes(bytes)) return findFb2Cover(latin1(bytes))
      archive = await openArchive(async () => bytes, 'prefetch')
    }
  } catch {
    // A corrupt or non-zip file is not an error here — the card shows a badge.
    return null
  }

  try {
    const read = (names: string[]) => archive.unzip(names)
    if (format === 'fb2') {
      // .fbz: the book inside, then its cover.
      const name = archive.entries.map((e) => e.name).find((n) => /\.fb2$/i.test(n))
      const inner = name ? (await read([name]))[name] : undefined
      return inner ? findFb2Cover(latin1(inner)) : null
    }
    return format === 'epub'
      ? await findEpubCover(archive.entries, read)
      : await findComicCover(archive.entries, read)
  } catch {
    return null
  } finally {
    // One image was all this needed; the worker should not keep the book.
    archive.release()
  }
}

/** The formats `extractCover` can take a cover from. */
export type CoverFormat = 'epub' | 'comic' | 'fb2' | 'tiff' | 'mobi'

/**
 * Largest TIFF page made into a cover, in pixels. Covers are made on the JS
 * thread while the board is on screen, so only pages that decode quickly: a
 * fax page (1728 × 2200) is under it, a 300 dpi colour scan is not, and keeps
 * its badge.
 */
const MAX_TIFF_COVER_PIXELS = 4_000_000

/** The first page of a CBT, from its place in the file. */
async function tarCover(file: File): Promise<CoverBytes | null> {
  const reader = file.open(FileMode.ReadOnly)
  try {
    const source = handleSource(reader, file.size)
    const list = listTar(source)
    const byName = new Map(list.map((e) => [e.name, e]))
    return await findComicCover(
      list.map((e) => ({ name: e.name, originalSize: e.size })),
      async (names) => {
        const out: Record<string, Uint8Array> = {}
        for (const name of names) {
          const entry = byName.get(name)
          if (entry) out[name] = readExactly(source, entry.offset, entry.size)
        }
        return out
      },
    )
  } finally {
    reader.close()
  }
}

async function tiffCover(bytes: Uint8Array): Promise<CoverBytes | null> {
  const { openTiff } = await import('../renderers/webview/tiff')
  const doc = openTiff(bytes)
  const first = doc.pages[0]
  if (!first || first.width * first.height > MAX_TIFF_COVER_PIXELS) return null
  const png = doc.render(first)
  return png ? { bytes: png, ext: 'png' } : null
}

function isZipBytes(bytes: Uint8Array): boolean {
  return bytes[0] === 0x50 && bytes[1] === 0x4b
}

function latin1(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x2000) s += String.fromCharCode(...bytes.subarray(i, i + 0x2000))
  return s
}
