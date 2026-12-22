import type { Library } from '../types'

/**
 * What a backup carries besides the files and their index (AUDIT7 D6): where
 * each file was left, exactly, and how the app was set up.
 *
 * Both live in MMKV, which is not in the archive. `lastScroll` and
 * `lastProgress` travel on the entries, but for a book `lastScroll` is a pixel
 * offset in one phone's layout, and the text position the reader really returns
 * to was left behind. So a new phone opened books at the wrong place, and on the
 * same phone the old text position won over the restored one.
 *
 * Kept beside `groups` and `files` in `library.json`, never inside an entry:
 * older versions of the app read those two and ignore the rest, so a new backup
 * still restores there.
 */
export interface Place {
  /** Character offset into the document's text (`getAnchor`). */
  anchor?: number
  zoom?: number
  /** A zoomed image's pan, as fractions of the window. */
  pan?: { x: number; y: number }
}

/** Each part as its own store saved it; the store checks it when it loads. */
export interface BackupSettings {
  appearance?: unknown
  reader?: unknown
  reading?: unknown
}

export interface BackupExtras {
  places: Record<string, Place>
  settings: BackupSettings | null
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/**
 * Reads the extras out of a backup's parsed index. Never throws.
 *
 * A bad value is dropped, where `validateLibrary` refuses the whole backup. The
 * index decides which paths are written and which rows exist, so a wrong one is
 * a danger. A wrong zoom only means one file opens unzoomed, which is no reason
 * to refuse someone their library.
 */
export function readExtras(raw: unknown, library: Library): BackupExtras {
  const root = isRecord(raw) ? raw : {}
  const from = isRecord(root.places) ? root.places : {}
  const places: Record<string, Place> = {}
  // By the index's ids, so nothing is written for a file the backup lacks.
  for (const { id } of library.files) {
    const p = Object.hasOwn(from, id) ? from[id] : undefined
    if (!isRecord(p)) continue
    const place: Place = {}
    if (finite(p.anchor) && p.anchor > 0) place.anchor = Math.round(p.anchor)
    if (finite(p.zoom) && p.zoom > 0 && p.zoom <= 100) place.zoom = p.zoom
    if (isRecord(p.pan) && finite(p.pan.x) && finite(p.pan.y)) place.pan = { x: p.pan.x, y: p.pan.y }
    if (Object.keys(place).length) places[id] = place
  }
  const s = isRecord(root.settings) ? root.settings : null
  return { places, settings: s && { appearance: s.appearance, reader: s.reader, reading: s.reading } }
}
