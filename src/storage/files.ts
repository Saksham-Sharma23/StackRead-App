import { InteractionManager } from 'react-native'
import { noteError } from '../ui/crashLog'
import * as DocumentPicker from 'expo-document-picker'
import { Directory, File, Paths } from 'expo-file-system'
import { nanoid } from 'nanoid/non-secure'

import * as Incoming from '../../modules/incoming-files/src'
import type { FileEntry } from '../types'
import { MAX_PREPARE_BYTES, extensionOf, formatBytes, formatOf, isKnownExtension } from './formats'
import { storage, LAST_FULL_SAVE_KEY, LAST_PRUNE_KEY } from './mmkv'
import { isOldEnoughToPrune } from './pruneGuard'
import { canReceive, findExisting } from './incomingName'
import { DISK_HEADROOM_BYTES, ImportCancelled, ImportLimitError, NO_SPACE, type ImportControl } from './bulkImportRules'
import { LIBRARY_DIR, centredThumbFile, ensureLibraryDir, storedFile, thumbFile } from './paths'

/**
 * Import: pick files, then **copy** them into app-managed storage.
 *
 * Copying (rather than referencing the original `content://` URI) mirrors the
 * desktop app and is what makes the library self-contained: it cannot break
 * because the user moved, renamed or deleted the original, and it does not
 * depend on a SAF permission grant surviving a reboot.
 *
 * `nanoid/non-secure` is deliberate — these ids are not security-sensitive, and
 * the secure variant would drag in a crypto polyfill for no benefit.
 */

export interface ImportResult {
  entries: FileEntry[]
  /** Files the user picked whose extension we have no format for. */
  skipped: string[]
  /** Files over the size the reader can open, as "name (size, limit)" (AUDIT5 D3). */
  tooLarge: string[]
  /** Duplicates the user chose not to add again. */
  duplicates: string[]
  cancelled: boolean
}

/**
 * What `importFiles` needs to know about the library, passed in rather than
 * imported, because the library store imports this module.
 */
export interface ImportChecks {
  /** Files already in the library, for the duplicate check. */
  existing: () => Iterable<FileEntry>
  /** Asked once, with every duplicate's name; true adds them anyway. */
  confirmDuplicates: (names: string[]) => Promise<boolean>
  /** Cancel, and progress, once the files are picked. */
  control: ImportControl
}

/**
 * Opens the system picker and copies every accepted file into the library.
 *
 * Note we pass a wildcard type rather than a MIME allow-list. Android picker
 * filters unevenly across vendors and a strict list silently hides files the
 * app can actually open (a `.md` served as `application/octet-stream`, say).
 * We filter by extension after the fact instead, which is predictable.
 *
 * ## One copy, off the JS thread
 *
 * This used to ask the picker for a cache copy (`copyToCacheDirectory`), then
 * `copySync` that into the library — two full copies on disk, the second on
 * the JS thread, so a large PDF froze the import overlay mid-spin, and the
 * cache copy was never deleted. Now the picker hands back its `content://` URI
 * and the native copier from "Open with" (`modules/incoming-files`) writes it
 * straight into the library on a background thread: one copy, nothing left
 * behind.
 *
 * A dev client built before that module existed falls back to the cache copy,
 * copied asynchronously and deleted once it is in the library.
 */
export async function importFiles(
  groupId: string,
  startOrder: number,
  checks: ImportChecks,
): Promise<ImportResult> {
  // Decided before picking: the picker's own option chooses which URI comes back.
  const nativeCopy = Incoming.isAvailable()
  const result = await DocumentPicker.getDocumentAsync({
    type: '*/*',
    multiple: true,
    copyToCacheDirectory: !nativeCopy,
  })

  if (result.canceled) return { entries: [], skipped: [], tooLarge: [], duplicates: [], cancelled: true }

  ensureLibraryDir()

  const entries: FileEntry[] = []
  const skipped: string[] = []
  const tooLarge: string[] = []
  const duplicates: string[] = []
  let order = startOrder

  /*
   * Problems found now rather than at open time (AUDIT5 D3).
   *
   * A file over its format's `MAX_PREPARE_BYTES` used to be copied in, get a
   * card, and only fail with "too large to display" when tapped. And the picker
   * never checked for duplicates, so adding a PDF twice made two cards and two
   * copies on disk, while "Open with" already caught it. A duplicate is asked
   * about rather than refused: the same paper in two reading lists is a real
   * use, since a file belongs to one group.
   */
  const assets = result.assets.filter((asset) => {
    const limit = MAX_PREPARE_BYTES[formatOf(asset.name)]
    if (limit !== undefined && asset.size !== undefined && asset.size !== null && asset.size > limit) {
      tooLarge.push(`${asset.name} (${formatBytes(asset.size)}, limit ${formatBytes(limit)})`)
      discardPickerCopy(asset.uri)
      return false
    }
    return true
  })
  const existing = [...checks.existing()]
  const repeated = assets.filter((a) => canReceive(a.name) && findExisting(existing, a.name, a.size ?? null))
  /*
   * The files themselves, never their names (AUDIT7 D10). Skipping by name also
   * dropped a different `notes.pdf` picked together with the one already here.
   */
  const refused = new Set<(typeof assets)[number]>()
  if (repeated.length && !(await checks.confirmDuplicates(repeated.map((a) => a.name)))) {
    for (const asset of repeated) {
      refused.add(asset)
      duplicates.push(asset.name)
      discardPickerCopy(asset.uri)
    }
  }
  const accepted = assets.filter((a) => !refused.has(a))

  // Room for all of them first, as for a folder or a ZIP: a full disk breaks the
  // library's own writes.
  const needed = accepted.reduce((sum, a) => sum + (canReceive(a.name) ? (a.size ?? 0) : 0), 0)
  if (needed > Paths.availableDiskSpace - DISK_HEADROOM_BYTES) {
    for (const asset of accepted) discardPickerCopy(asset.uri)
    throw new ImportLimitError(NO_SPACE)
  }

  /** A cancel takes back everything this import copied, as a folder import does. */
  const stopIfCancelled = () => {
    if (!checks.control.cancelled) return
    for (const entry of entries) deleteFromLibrary(entry)
    for (const asset of accepted) discardPickerCopy(asset.uri)
    throw new ImportCancelled()
  }

  for (const [i, asset] of accepted.entries()) {
    stopIfCancelled()
    checks.control.onProgress?.(i + 1, accepted.length)
    /*
     * Openable, not merely known ([AUDIT5 A14](../../AUDIT5.md)). TIFF is
     * listed in the format table, unsupported, so it passed a known-extension
     * check: it was copied in, got a card marked "soon", and could never be
     * opened. "Open with" and folder or ZIP imports already refused it; this is
     * now the same rule as theirs.
     */
    if (!canReceive(asset.name)) {
      skipped.push(asset.name)
      discardPickerCopy(asset.uri)
      continue
    }

    try {
      entries.push(await copyIntoLibrary(asset.uri, asset.name, groupId, order))
      order += 1
    } catch (err) {
      /*
       * The extension, never the name ([AUDIT4 D6](../../docs/history/AUDIT4.md)). Document
       * titles are personal, logcat is readable over a cable, and crash
       * reporting will upload whatever lands here. The error object stays
       * development-only too: a file-system error carries the cached copy's
       * path, and that copy keeps the original filename.
       */
      console.warn(
        `[stackread] failed to import a .${extensionOf(asset.name) || '?'} file`,
        __DEV__ ? err : undefined,
      )
      noteError(err, `import:.${extensionOf(asset.name) || '?'}`)
      skipped.push(asset.name)
    } finally {
      discardPickerCopy(asset.uri)
    }
  }

  stopIfCancelled()
  return { entries, skipped, tooLarge, duplicates, cancelled: false }
}

/**
 * Deletes the picker's cache copy of a file, if that is what `uri` is.
 *
 * Only a file inside the app's cache directory is ours to delete. A
 * `content://` URI is the user's original, reached through its provider, and
 * is never touched.
 */
function discardPickerCopy(uri: string): void {
  if (!uri.startsWith(Paths.cache.uri)) return
  try {
    const copy = new File(uri)
    if (copy.exists) copy.delete()
  } catch {
    // The OS reclaims the cache directory on its own.
  }
}

/**
 * Copies one file into the library dir under a generated id, returning its entry.
 * The original filename is kept only as display metadata.
 *
 * Never on the JS thread: a `content://` source goes through the native copier
 * on a background thread, and anything else through `File.copy`, which is
 * asynchronous. A copy that fails leaves no partial file in the library.
 */
export async function copyIntoLibrary(
  sourceUri: string,
  originalName: string,
  groupId: string,
  orderInGroup: number,
): Promise<FileEntry> {
  const slot = newLibrarySlot(originalName)
  try {
    if (sourceUri.startsWith('content://') && Incoming.isAvailable()) {
      await Incoming.copyTo(sourceUri, slot.target.uri)
    } else {
      await new File(sourceUri).copy(slot.target)
    }
  } catch (err) {
    try {
      if (slot.target.exists) slot.target.delete()
    } catch {
      // An orphan here is collected by the next prune.
    }
    throw err
  }
  return libraryEntry(slot, originalName, groupId, orderInGroup)
}

/** Where a new file will live in the library: its id, extension and path. */
export interface LibrarySlot {
  id: string
  ext: string
  target: File
}

/**
 * Allocates a library path for a file about to be copied in, after checking
 * its extension. Split from `copyIntoLibrary` so a copy can happen elsewhere —
 * files received from other apps are copied on a native background thread
 * (`storage/incoming`) — without a second copy of the checks below.
 */
export function newLibrarySlot(originalName: string): LibrarySlot {
  ensureLibraryDir()

  /*
   * Enforced here, not assumed from the caller ([AUDIT4 D7](../../docs/history/AUDIT4.md)).
   *
   * This function builds a filesystem path out of `ext` — `extensionOf` returns
   * everything after the last dot, unvalidated, so `x.../../evil` would carry
   * separators into it. `importFiles` happens to filter on `isKnownExtension`
   * first, but this is exported, and a precondition kept in the caller is the
   * shape of bug DETAIL.md §6.3 records. A known extension is a short
   * alphanumeric key of `FORMATS`, which can never escape the directory.
   */
  if (!isKnownExtension(originalName)) {
    throw new Error(`unsupported extension: .${extensionOf(originalName).slice(0, 16)}`)
  }

  const id = nanoid(12)
  const ext = extensionOf(originalName)
  return { id, ext, target: storedFile(id, ext) }
}

/** The index entry for a file now copied into its slot. */
export function libraryEntry(
  { id, ext, target }: LibrarySlot,
  originalName: string,
  groupId: string,
  orderInGroup: number,
): FileEntry {
  return {
    id,
    name: originalName,
    storedName: `${id}.${ext}`,
    format: formatOf(originalName),
    groupId,
    orderInGroup,
    // Read from the destination, not the source: this is the copy the library
    // owns and the only one whose size stays true.
    size: target.size ?? undefined,
    addedAt: Date.now(),
  }
}

/**
 * Size of a stored file in bytes, or undefined if it cannot be read.
 *
 * Only for entries imported before `FileEntry.size` existed — new imports carry
 * it and never reach here. Synchronous because `File.size` is a stat, and the
 * callers are render paths that cannot await; the result is cached below so a
 * list of twenty files does not stat twenty times per render.
 */
const sizeCache = new Map<string, number | undefined>()

/**
 * Bound on memoized sizes.
 *
 * 200, matching `useSnippet`'s `MAX_CACHED`: both are per-file memoizations
 * fed by the same scrolling board, so a shared number keeps their working sets
 * aligned rather than having one hold entries the other has already dropped.
 *
 * `forgetSize` and `clearSizeCache` already cover deletion and restore; this
 * covers ordinary growth, which is otherwise unbounded — one entry per file
 * ever rendered, for the life of the process.
 *
 * Oldest-first rather than least-recently-used. An LRU would need a `delete`
 * and re-`set` on every read to keep insertion order meaningful, which is real
 * work on a render path this sits on; a stale eviction here costs one `stat`.
 */
const MAX_CACHED_SIZES = 200

export function fileSize(entry: { id: string; storedName: string }): number | undefined {
  // `has` rather than a truthiness check on `get`: `undefined` is a cached
  // value here — it means "this file could not be read" — and must not be
  // mistaken for a miss, or an unreadable file re-stats on every render.
  if (sizeCache.has(entry.id)) return sizeCache.get(entry.id)

  let size: number | undefined
  try {
    size = new File(LIBRARY_DIR, entry.storedName).size ?? undefined
  } catch {
    // A missing file is not an error here — the row simply shows no size.
    size = undefined
  }

  if (sizeCache.size >= MAX_CACHED_SIZES) {
    const oldest = sizeCache.keys().next().value
    if (oldest !== undefined) sizeCache.delete(oldest)
  }
  sizeCache.set(entry.id, size)
  return size
}

/**
 * Drops one file's memoized size.
 *
 * The cache above is justified by "the library owns its copy, so the bytes
 * never change" — true for a given id, and *not* true across a restore, which
 * writes different bytes under ids the archive preserved. Without this the file
 * menu would report the previous file's size indefinitely.
 *
 * Call it through `forgetFileEverywhere` rather than directly; this exists so
 * that function has something to call.
 */
export function forgetSize(fileId: string): void {
  sizeCache.delete(fileId)
}

/** Drops every memoized size. For a restore, which invalidates all of them. */
export function clearSizeCache(): void {
  sizeCache.clear()
}

/**
 * Deletes a file's bytes and its thumbnail.
 *
 * Only called once the 5-second undo window has elapsed — until then the entry
 * is merely hidden, so an undo costs nothing and touches no disk.
 */
export function deleteFromLibrary(entry: FileEntry): void {
  try {
    const f = new File(LIBRARY_DIR, entry.storedName)
    if (f.exists) f.delete()
  } catch (err) {
    // The id, never a name; the error (which carries a path) in development only.
    console.warn(`[stackread] failed to delete file ${entry.id}`, __DEV__ ? err : undefined)
    noteError(err, 'delete')
  }

  try {
    for (const t of [thumbFile(entry.id), centredThumbFile(entry.id)]) if (t.exists) t.delete()
  } catch {
    // A missing thumbnail is not an error.
  }
}

/**
 * How often orphan cleanup actually runs. Once a day is ample.
 *
 * The cost of skipping it is disk space that is already wasted; the cost of
 * running it is a full directory enumeration before the board can paint. That
 * asymmetry is why this is throttled rather than made faster.
 */
const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000

/**
 * Runs `pruneOrphans` at most once a day, off the startup path.
 *
 * ## Why this is deferred rather than simply called
 *
 * `pruneOrphans` enumerates the entire library directory — at 5,000 files that
 * is ~10,000 entries (files plus thumbnails) walked synchronously on the JS
 * thread, before first paint, on every single launch.
 *
 * `runAfterInteractions` moves it behind the first frames, and the timestamp
 * keeps it from repeating on every cold start. Both matter: deferring alone
 * would still pay the full cost on a device that launches the app often.
 *
 * ## Why it is not removed
 *
 * It is the safety net for a crash between "copy succeeded" and "index saved",
 * which leaves bytes on disk that no entry references. Without it the library
 * directory grows forever. Note that this routine was the *amplifier* in the
 * data-loss incident in DETAIL.md 6.3, not its cause — it behaved correctly on
 * an index that had silently failed to save. Keeping it is right; running it
 * before the app is even interactive is not.
 */
export function schedulePruneOrphans(liveEntries: () => FileEntry[]): void {
  /*
   * An empty library never prunes. This is a safety interlock, not an
   * optimization.
   *
   * "The index says there are no files" and "the index failed to load" are
   * indistinguishable here, and the second one is real: the index is a database
   * now, and a database that cannot be opened yields an empty library exactly
   * like a fresh install does. Pruning on that reading would delete every file
   * on disk because nothing referenced them — which is precisely the
   * [DETAIL.md §6.3](../../DETAIL.md) incident, reached by a new route.
   *
   * The asymmetry decides it. Skipping a prune costs disk space that is already
   * wasted and is reclaimed the moment one file exists again. Running one
   * against a failed load costs the user their entire library. A genuinely
   * empty library also has nothing worth reclaiming: `removeFile` deletes bytes
   * directly, so this routine only ever mops up after a crash mid-import.
   */
  if (!liveEntries().length) return

  const last = storage.getNumber(LAST_PRUNE_KEY) ?? 0
  if (Date.now() - last < PRUNE_INTERVAL_MS) return

  void InteractionManager.runAfterInteractions(async () => {
    try {
      await pruneOrphansChunked(liveEntries)
      // Recorded only on success, so a failed pass is retried next launch
      // rather than being silently skipped for a day.
      storage.set(LAST_PRUNE_KEY, Date.now())
    } catch {
      // Housekeeping must never break startup.
    }
  })
}

/**
 * Removes library files that no entry references any more.
 *
 * Prefer `schedulePruneOrphans` — calling this directly runs a full directory
 * enumeration synchronously on the caller's thread.
 */
export function pruneOrphans(entries: FileEntry[]): number {
  ensureLibraryDir()

  const keep = new Set<string>()
  for (const e of entries) {
    keep.add(e.storedName)
    if (e.thumb) keep.add(e.thumb)
  }

  const lastFullSave = storage.getNumber(LAST_FULL_SAVE_KEY) ?? 0
  let removed = 0
  for (const item of LIBRARY_DIR.list()) {
    const name = item.name
    if (name.startsWith('library.json')) continue
    if (keep.has(name)) continue
    if (!mayDelete(item, lastFullSave)) continue
    try {
      item.delete()
      removed += 1
    } catch {
      // Leave anything we cannot delete; it will be retried next launch.
    }
  }
  return removed
}

/**
 * The age guard on deletion ([AUDIT4 C1](../../docs/history/AUDIT4.md)).
 *
 * An unreferenced file is deleted only if it is older than the last save that
 * left the index matching memory — otherwise it may belong to an entry a
 * failed save never recorded, and deleting it loses the user's file. Anything
 * that is not a plain file, or whose timestamp cannot be read, is kept.
 */
function mayDelete(item: File | Directory, lastFullSave: number): boolean {
  if (!(item instanceof File)) return false
  let modified: number | null = null
  try {
    modified = item.lastModified ?? item.modificationTime ?? null
  } catch {
    modified = null
  }
  return isOldEnoughToPrune(modified, lastFullSave)
}

/**
 * How long the chunked walk may hold the JS thread before yielding.
 *
 * 8 ms is one frame's budget at 120 Hz, which is the rate the board's scroll
 * animation runs at on the devices this targets. A chunk that fits inside one
 * frame cannot drop one; a chunk measured against 60 Hz would drop every other
 * frame on a 120 Hz panel while looking correct on paper.
 *
 * Checked *between* deletions rather than predicted ahead of them: a single
 * `delete` on a large file can overrun on its own, and there is nothing useful
 * to do about that except not start another one.
 */
const PRUNE_SLICE_MS = 8

/**
 * `pruneOrphans`, sliced so it cannot freeze the board.
 *
 * Same result as the synchronous version, reached in `PRUNE_SLICE_MS` bursts
 * with a yield between them. At 10,000 entries the synchronous walk is a
 * multi-second stall — and because the prune is deferred behind
 * `runAfterInteractions`, that stall lands *after* the user has started
 * scrolling, which is the worst possible moment for it.
 *
 * ## Why the entry list is a function
 *
 * Yielding makes the caller's list stale. An import that completes during a
 * yield writes bytes that the `keep` set captured at call time does not know
 * about — and this routine's whole job is deleting files that nothing
 * references, so it would delete the file the user just added. Re-reading live
 * state at each boundary closes that window; the cost is rebuilding a `Set`
 * a handful of times, against deleting a user's file.
 *
 * The empty-library interlock in `schedulePruneOrphans` is re-checked here for
 * the same reason. If the library empties mid-walk — a restore, a clear — the
 * remaining passes must stop rather than treat "nothing is referenced" as
 * "delete everything", which is [DETAIL.md §6.3](../../DETAIL.md) reached by a
 * new route.
 */
async function pruneOrphansChunked(liveEntries: () => FileEntry[]): Promise<number> {
  ensureLibraryDir()

  const keepFrom = (entries: FileEntry[]): Set<string> => {
    const keep = new Set<string>()
    for (const e of entries) {
      keep.add(e.storedName)
      if (e.thumb) keep.add(e.thumb)
    }
    return keep
  }

  // The listing itself is one unavoidable synchronous call — there is no
  // streaming directory API here. Only the per-entry work below is sliced.
  const items = LIBRARY_DIR.list()

  let entries = liveEntries()
  if (!entries.length) return 0
  let keep = keepFrom(entries)

  // Read once: a save landing mid-walk only makes more files deletable, and
  // missing that costs an orphan one more day.
  const lastFullSave = storage.getNumber(LAST_FULL_SAVE_KEY) ?? 0

  let removed = 0
  let sliceStart = Date.now()

  for (const item of items) {
    if (Date.now() - sliceStart >= PRUNE_SLICE_MS) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      entries = liveEntries()
      // Re-checked every slice, not just at the start: see the interlock note above.
      if (!entries.length) return removed
      keep = keepFrom(entries)
      sliceStart = Date.now()
    }

    const name = item.name
    if (name.startsWith('library.json')) continue
    if (keep.has(name)) continue
    if (!mayDelete(item, lastFullSave)) continue
    try {
      item.delete()
      removed += 1
    } catch {
      // Leave anything we cannot delete; it will be retried next launch.
    }
  }
  return removed
}

/**
 * Records `size` on entries imported before it existed
 * ([AUDIT5 A13](../../AUDIT5.md)).
 *
 * Every list that shows a file's size falls back to `fileSize`, a synchronous
 * stat, when the entry has none. Its cache holds 200 entries, evicted oldest
 * first, so in a group of more than 200 older files every render missed and
 * stat-ed them all, on the JS thread, on every swipe. Writing the size once
 * means the fallback is never reached again.
 *
 * After the first frames, in `PRUNE_SLICE_MS` bursts like the orphan prune,
 * and only once per launch whatever it finds. `record` gets every size found
 * in one call, so the index is written once.
 */
export function scheduleSizeBackfill(
  entries: () => FileEntry[],
  record: (sizes: Record<string, number>) => void,
): void {
  if (!entries().some((e) => e.size === undefined)) return

  void InteractionManager.runAfterInteractions(async () => {
    try {
      const sizes: Record<string, number> = {}
      let found = 0
      let sliceStart = Date.now()
      for (const entry of entries()) {
        if (entry.size !== undefined) continue
        try {
          const size = new File(LIBRARY_DIR, entry.storedName).size
          if (typeof size === 'number' && size > 0) {
            sizes[entry.id] = size
            found += 1
          }
        } catch {
          // A missing file keeps no size; the row shows none, as before.
        }
        if (Date.now() - sliceStart >= PRUNE_SLICE_MS) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0))
          sliceStart = Date.now()
        }
      }
      if (found) record(sizes)
    } catch {
      // Housekeeping must never break startup.
    }
  })
}
