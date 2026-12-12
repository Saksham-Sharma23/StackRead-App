/**
 * Which backup files in the cache are old enough to delete
 * ([AUDIT5 A9](../../AUDIT5.md)).
 *
 * Every export writes a whole-library zip to the cache and hands it to the
 * share sheet, and nothing used to delete it. Android clears an app's cache
 * only under storage pressure, so each backup left a full copy of the library
 * behind.
 *
 * It cannot be deleted the moment the share sheet returns: on Android that
 * happens as soon as a target is chosen, while Drive or an email app may
 * still be reading the file, and a large upload can take a long time. A day
 * is far past any upload, and still bounds what is left over to the backups
 * of the last day.
 *
 * The age comes from the timestamp in the file's own name, which the export
 * wrote, rather than the filesystem's modification time, whose units differ
 * across platforms (see `diskCache.ts`). No imports, so the tests run it
 * directly.
 */

/** How long an export copy is kept for its share target to finish with it. */
export const EXPORT_COPY_MAX_AGE_MS = 24 * 60 * 60 * 1000

/**
 * `stackread-YYYYMMDD-HHMMSS.zip`, or the older minute-resolution
 * `stackread-YYYYMMDD-HHMM.zip`. Nothing else in the cache matches.
 */
const EXPORT_NAME = /^stackread-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})?\.zip$/

/** The local time an export copy was made, from its name; null if it is not one. */
export function exportCopyTime(name: string): number | null {
  const m = EXPORT_NAME.exec(name)
  if (!m) return null
  const [, y, mo, d, h, mi, s] = m
  const time = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s ?? 0)).getTime()
  return Number.isFinite(time) ? time : null
}

/** The names among `names` that are export copies older than `maxAgeMs`. */
export function staleExportCopies(names: readonly string[], now: number, maxAgeMs = EXPORT_COPY_MAX_AGE_MS): string[] {
  return names.filter((name) => {
    const made = exportCopyTime(name)
    return made !== null && now - made > maxAgeMs
  })
}

/** `YYYYMMDD-HHMMSS`, local time: an export copy's name stamp. */
export function exportStamp(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return (
    `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}` +
    `-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
  )
}

/**
 * `stackread-share-YYYYMMDD-HHMMSS`: a directory holding one file copied under
 * its display name for the share sheet (AUDIT5 D1). Same age rule as an export
 * copy, for the same reason: the receiving app may still be reading it.
 */
const SHARE_DIR = /^stackread-share-(\d{8}-\d{6})$/

/** The share directories among `names` older than `maxAgeMs`. */
export function staleShareDirs(names: readonly string[], now: number, maxAgeMs = EXPORT_COPY_MAX_AGE_MS): string[] {
  return names.filter((name) => {
    const m = SHARE_DIR.exec(name)
    if (!m) return false
    const made = exportCopyTime(`stackread-${m[1]}.zip`)
    return made !== null && now - made > maxAgeMs
  })
}

/**
 * A display name that is safe as a file name, keeping the real extension.
 *
 * The library stores files under generated ids, so a shared copy is named
 * after the display name instead, or the receiving app would show
 * `V1StGXR8_Z5jdHi6B-myT.pdf`. Path separators and the characters Android
 * file systems refuse are replaced, and the stored file's extension is
 * appended when a rename dropped it.
 */
export function shareFileName(displayName: string, storedName: string): string {
  const ext = storedName.includes('.') ? storedName.slice(storedName.lastIndexOf('.') + 1).toLowerCase() : ''
  let base = displayName.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 120)
  if (!base || base === '.' || base === '..') base = 'document'
  const hasExt = ext && base.toLowerCase().endsWith(`.${ext}`)
  return hasExt || !ext ? base : `${base}.${ext}`
}

/**
 * Whether a file modified at `modified` is past `maxAgeMs`, for files that
 * carry no date in their name: the picker's own copies in
 * `cache/DocumentPicker/` (AUDIT5 A9).
 *
 * Every importer deletes its copy now, but copies left by restores made before
 * that fix stay until Android clears the cache, which it does only under
 * pressure. `modificationTime` is seconds on some platforms and milliseconds
 * on others (see `diskCache.ts`); a value below 1e12 is read as seconds. An
 * unknown time is never stale: a file is kept rather than guessed at.
 */
export function isStaleByTime(modified: number | null | undefined, now: number, maxAgeMs = EXPORT_COPY_MAX_AGE_MS): boolean {
  if (typeof modified !== 'number' || !Number.isFinite(modified) || modified <= 0) return false
  const ms = modified < 1e12 ? modified * 1000 : modified
  return now - ms > maxAgeMs
}
