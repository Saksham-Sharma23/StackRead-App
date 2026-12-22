import { Directory, File, FileMode, Paths, type FileHandle } from 'expo-file-system'
import { strToU8 } from 'fflate'

import type { FileEntry, Library } from '../types'
import { LIBRARY_DIR, RESTORE_STAGING_DIR, ensureLibraryDir } from './paths'
import { readLibrary } from './db'
import {
  MAX_ARCHIVE_ENTRIES,
  MAX_INDEX_BYTES,
  NO_RESTORE_SPACE,
  RestoreLimitError,
  openBackup,
  restorableLibrary,
  stageBackup,
  type StagedFile,
} from './restoreArchive'
import { handleSource, timeSliced } from './zipDirectory'
import { createZip } from './zipWriter'
import { exportStamp, isStaleByTime, staleExportCopies, staleShareDirs } from './exportCopies'
import { formatBytes } from './formats'
import { flushLibrarySave, loadLibrary, replaceLibrary } from './library'
import {
  forgetFile,
  getAnchor,
  getPan,
  getProgress,
  getScroll,
  getZoom,
  setAnchor,
  setPan,
  setProgress,
  setScroll,
  setZoom,
} from '../store/scroll'
import { applySettings, currentSettings } from '../store/backupSettings'
import type { BackupExtras, Place } from './backupExtras'
import { ImportCancelled } from './bulkImportRules'

/** Shared between a backup or restore and the overlay: cancel, and hear about progress. */
export interface TransferControl {
  cancelled: boolean
  onProgress?: (done: number, total: number) => void
  /** Past the point where it can be cancelled. */
  onFinishing?: () => void
}

/**
 * Export and import the whole library as a single `.zip`.
 *
 * Copying files into app storage makes the library self-contained, but it also
 * means an uninstall takes it with it. This is the escape hatch: everything —
 * the index and every stored file — round-trips through one archive the user
 * controls.
 */

/*
 * There is deliberately no size cap on export any more.
 *
 * There used to be one — 400MB — because the whole archive was assembled in
 * memory with `zipSync` before being written, so a large library simply ran the
 * process out of memory. The cap was a guess at where that would happen, and it
 * was already past what a mid-range phone tolerates.
 *
 * `exportLibrary` copies one chunk at a time, so peak memory is one chunk
 * whatever the library holds, and `zipWriter.ts` writes archives past 4 GB
 * properly (AUDIT7 D5). There is nothing left for a cap to protect against
 * except free disk space, which the filesystem reports far more accurately than
 * a constant here could.
 */

export interface ExportResult {
  uri: string
  /** Files in the archive. */
  fileCount: number
  /** Files in the library whose copy on this phone is gone, so they are not in it (AUDIT7 D8). */
  missing: FileEntry[]
  bytes: number
}

/**
 * Bytes copied per step of an export: 256 KB, as for a restore, so that reading,
 * checksumming and writing one stays short enough for the busy indicator to move.
 */
const EXPORT_CHUNK_BYTES = 256 * 1024

/**
 * Free space a restore or an export always leaves untouched: the system, other
 * apps and this app's own database and caches need room after it finishes.
 */
const DISK_RESERVE_BYTES = 200 * 1024 * 1024

/** Free space, or Infinity where the platform cannot say — never a reason to refuse. */
function availableDiskSpace(): number {
  try {
    const free = Paths.availableDiskSpace
    return typeof free === 'number' && Number.isFinite(free) && free > 0 ? free : Infinity
  } catch {
    return Infinity
  }
}

/**
 * Deletes backup copies the share sheet has long finished with
 * ([AUDIT5 A9](../../AUDIT5.md)). See `exportCopies.ts` for why not at once.
 *
 * Run before each export and when the board loads. Never throws: a copy that
 * cannot be deleted now is deleted next time, or by the OS.
 */
export function discardOldExports(now = Date.now()): void {
  try {
    const names = Paths.cache
      .list()
      .filter((item): item is File => item instanceof File)
      .map((file) => file.name)
    for (const name of staleExportCopies(names, now)) {
      try {
        new File(Paths.cache, name).delete()
      } catch {
        // Next time.
      }
    }
    // And the copies made for "Share" (storage/shareFile.ts), by the same rule.
    const dirs = Paths.cache
      .list()
      .filter((item): item is Directory => item instanceof Directory)
      .map((dir) => dir.name)
    for (const name of staleShareDirs(dirs, now)) {
      try {
        new Directory(Paths.cache, name).delete()
      } catch {
        // Next time.
      }
    }
    /*
     * And the document picker's own copies (expo-document-picker writes them to
     * `cache/DocumentPicker/`). Every import deletes its copy now; these are
     * the ones left by restores made before that fix. Only a day old or more,
     * so an import running right now never loses its file.
     */
    const picked = new Directory(Paths.cache, 'DocumentPicker')
    if (picked.exists) {
      for (const item of picked.list()) {
        if (!(item instanceof File)) continue
        try {
          if (isStaleByTime(item.modificationTime, now)) item.delete()
        } catch {
          // Next time.
        }
      }
    }
  } catch {
    // An unreadable cache directory has nothing of ours to clean.
  }
}

/**
 * Deletes the picker's copy of a backup once a restore is done with it, or
 * was cancelled ([AUDIT5 A9](../../AUDIT5.md)).
 *
 * The picker copies the whole backup into the cache, and nothing deleted it,
 * so every restore left a library-sized file behind. Only a file in this
 * app's cache is touched; a `content://` original never is.
 */
export function discardPickedBackup(uri: string): void {
  if (!uri.startsWith(Paths.cache.uri)) return
  try {
    const copy = new File(uri)
    if (copy.exists) copy.delete()
  } catch {
    // The OS reclaims the cache.
  }
}

/**
 * Roughly how many bytes an export will write: the files and their covers.
 *
 * Our backups store rather than compress, so the archive is the sum of what
 * goes into it plus a little framing. `size` is recorded at import; older
 * entries are stat-ed.
 */
function exportBytes(library: Library): number {
  let total = 0
  for (const file of library.files) {
    let size = file.size
    if (size === undefined) {
      try {
        size = new File(LIBRARY_DIR, file.storedName).size ?? 0
      } catch {
        size = 0
      }
    }
    // A cover is tens of kilobytes; this bounds it without a stat each.
    total += size + (file.thumb ? 64 * 1024 : 0)
  }
  return total
}

/**
 * Stamps each entry with its reading position, for transport.
 *
 * ## Why the archive needs this at all
 *
 * Positions, zoom and progress live in MMKV, because they are written on every
 * scroll settle and MMKV is synchronous and JSI-backed — putting them in the
 * debounced, journalled index would be a row write per frame. That split is
 * right, and it has one consequence nobody had closed: **MMKV is not in the
 * archive.** An export carried `library.json` and the file bytes, so restoring
 * a backup on a new phone reopened every book at page one, with every card at
 * 0%. For a reading app that is the most valuable thing after the files.
 *
 * So the position is copied into the entry here, at the one moment it has to
 * leave MMKV, and read back out on restore. `lastScroll` existed in the type
 * and the schema for exactly this and had no writer until now — it was carried
 * through the column, both INSERTs and the diff comparator while nothing ever
 * assigned it.
 *
 * Read from MMKV rather than from the loaded rows deliberately: MMKV is the
 * live source of truth, and the row's copy is only ever as fresh as the last
 * export.
 */
async function withPositions(library: Library): Promise<Library> {
  return {
    groups: library.groups,
    files: library.files.map((file) => {
      const scroll = getScroll(file.id)
      const progress = getProgress(file.id)
      // Zero is the default for a file never opened, and writing it would grow
      // every archive with fields that mean "no position". Omitted instead, so
      // an unread file round-trips as unread.
      return {
        ...file,
        ...(scroll ? { lastScroll: scroll } : {}),
        ...(progress ? { lastProgress: progress } : {}),
      }
    }),
  }
}

/** Where each file was left, beyond what the entry carries (AUDIT7 D6). Files at their start are omitted. */
function currentPlaces(library: Library): Record<string, Place> {
  const places: Record<string, Place> = {}
  for (const { id } of library.files) {
    const anchor = getAnchor(id)
    const zoom = getZoom(id)
    const pan = getPan(id)
    const place: Place = {
      ...(anchor ? { anchor } : {}),
      ...(zoom !== 1 ? { zoom } : {}),
      ...(pan.x || pan.y ? { pan } : {}),
    }
    if (Object.keys(place).length) places[id] = place
  }
  return places
}

/**
 * Makes the restored places the only ones (AUDIT7 D6, B2).
 *
 * Every file of the old and the new library is forgotten first. An id keeps its
 * meaning across a backup, so a position left on this phone would otherwise win
 * over the restored one, and those of files the restore drops would stay in
 * storage for good.
 */
function restorePlaces(previous: Library, library: Library, places: BackupExtras['places']): void {
  for (const { id } of previous.files) forgetFile(id)
  for (const file of library.files) {
    forgetFile(file.id)
    if (typeof file.lastScroll === 'number') setScroll(file.id, file.lastScroll)
    if (typeof file.lastProgress === 'number') setProgress(file.id, file.lastProgress)
    const { anchor, zoom, pan } = places[file.id] ?? {}
    if (anchor) setAnchor(file.id, anchor)
    if (zoom) setZoom(file.id, zoom)
    if (pan) setPan(file.id, pan.x, pan.y)
  }
}

/**
 * Builds the archive in the cache directory and returns its URI.
 *
 * The caller is expected to hand this to the share sheet — writing directly to
 * Downloads would need broad storage permissions we otherwise never ask for.
 */
export async function exportLibrary(current?: Library, control?: TransferControl): Promise<ExportResult> {
  ensureLibraryDir()

  /*
   * What to back up: the library as it is *now*.
   *
   * This read the database, which lags memory by up to one debounce — and by
   * everything since the last good save when saving is failing, which is
   * precisely when the "back up your library" advice is given
   * ([AUDIT4 C4](../../docs/history/AUDIT4.md)). The board passes its in-memory library;
   * the database is the fallback, flushed first so it is as current as it can
   * be.
   */
  flushLibrarySave()
  const library = await withPositions(current ?? (await loadLibrary()))

  /*
   * Room first ([AUDIT5 A9](../../AUDIT5.md)). Without a check, a library
   * larger than the free space failed partway with a raw write error and left
   * a partial zip behind. Old copies are cleared before measuring, since
   * they are what most often fills the cache.
   */
  discardOldExports()
  const needed = exportBytes(library)
  const free = availableDiskSpace()
  if (free - DISK_RESERVE_BYTES < needed) {
    throw new Error(
      `There isn’t enough free space to build this backup. It needs about ${formatBytes(needed)}` +
        (Number.isFinite(free) ? `, and ${formatBytes(Math.max(0, free - DISK_RESERVE_BYTES))} is available.` : '.'),
    )
  }

  const index = strToU8(JSON.stringify({ ...library, places: currentPlaces(library), settings: currentSettings() }))
  if (index.length > MAX_INDEX_BYTES || library.files.length * 2 >= MAX_ARCHIVE_ENTRIES) {
    throw new Error('This library has too many files for one backup.')
  }

  // To the second: two backups in the same minute shared a name, and the
  // second overwrote the first while its share target might still be reading.
  const out = new File(Paths.cache, `stackread-${exportStamp(new Date())}.zip`)
  if (out.exists) out.delete()
  out.create({ overwrite: true })

  /*
   * One chunk is read, checksummed and written before the next is read
   * ([AUDIT4 C4](../../docs/history/AUDIT4.md)): nothing queues, so peak memory
   * is one chunk whatever the size of the file or the library.
   */
  const writer = out.open(FileMode.WriteOnly)
  const slice = timeSliced(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
  const step = async () => {
    if (control?.cancelled) throw new ImportCancelled()
    await slice()
  }
  const missing: FileEntry[] = []
  let written = 0
  try {
    const zip = createZip(writer)

    /** False when this phone no longer has the file. */
    const addFile = async (storedName: string): Promise<boolean> => {
      const source = new File(LIBRARY_DIR, storedName)
      if (!source.exists) return false
      const reader = source.open(FileMode.ReadOnly)
      try {
        await zip.add(`files/${storedName}`, source.size, () => reader.readBytes(EXPORT_CHUNK_BYTES), step)
      } finally {
        reader.close()
      }
      return true
    }

    // The index travels with the files so a restore needs nothing else.
    let rest = index
    await zip.add('library.json', index.length, () => {
      const chunk = rest.subarray(0, EXPORT_CHUNK_BYTES)
      rest = rest.subarray(EXPORT_CHUNK_BYTES)
      return chunk
    }, step)

    for (const [i, file] of library.files.entries()) {
      if (!(await addFile(file.storedName))) missing.push(file)
      if (file.thumb) await addFile(file.thumb)
      control?.onProgress?.(i + 1, library.files.length)
    }
    // A backup of nothing would look like one of everything.
    if (missing.length && missing.length === library.files.length) {
      throw new Error('None of your files could be found on this phone, so there is nothing to back up.')
    }
    written = zip.finish()
  } catch (err) {
    // A partial archive is no use to anyone, and it is as big as what fitted.
    writer.close()
    try {
      out.delete()
    } catch {
      // `discardOldExports` takes it next time.
    }
    throw err
  }
  writer.close()

  return { uri: out.uri, fileCount: library.files.length - missing.length, missing, bytes: written }
}

export interface ImportResult {
  files: number
  groups: number
}

/**
 * Restores a previously exported archive, **replacing** the current library.
 *
 * Destructive by design: merging two libraries would need id-collision handling
 * and a conflict policy, which is a much bigger feature than "get my files
 * back". Callers must confirm before calling.
 *
 * `confirmMissing` is asked when the index lists files that neither the backup
 * nor this device has (AUDIT7 D3). Answering no returns null with nothing
 * changed; answering yes restores the library without them.
 */
export async function importLibraryArchive(
  archiveUri: string,
  confirmMissing: (missing: FileEntry[], total: number) => Promise<boolean>,
  control?: TransferControl,
): Promise<ImportResult | null> {
  const archive = new File(archiveUri)
  if (!archive.exists) throw new Error('Backup file not found')

  ensureLibraryDir()

  /*
   * Stage, check, copy, commit ([AUDIT4 C3](../../docs/history/AUDIT4.md)).
   *
   * Nothing in the library directory is touched until the whole archive has
   * unpacked into staging, with every file's length and checksum verified. Then:
   *
   *  - a staged name that is a **live** file belonging to a *different* entry
   *    aborts the restore before anything is copied;
   *  - one belonging to the *same* entry is left alone — library copies never
   *    change, so the live bytes are the backup's bytes;
   *  - everything else is copied in, one file at a time.
   *
   * `replaceLibrary` remains the single commit point. A kill before it leaves
   * the previous library intact, plus files no index references, which the
   * age-guarded prune reclaims.
   */
  let library: Library
  let extras: BackupExtras
  const written = new Set<string>()
  try {
    const restored = await unpackArchive(archive, confirmMissing, control)
    if (!restored) return null
    ;({ library, extras } = restored)
    await commitStagedFiles(library, written, control)
  } finally {
    clearStaging()
  }

  /*
   * Commit, then reclaim.
   *
   * `replaceLibrary` is the commit point and everything before it is additive,
   * so this is the first irreversible line in the function. Up to here a kill
   * leaves the previous library entirely intact.
   */

  // A restore replaces the library wholesale rather than editing it, so the
  // rows are written directly instead of being diffed against what was there.
  const previous = readLibrary()
  replaceLibrary(library)

  /*
   * Reading positions and settings, in the same step as the rows.
   *
   * MMKV is the live source of truth — every renderer reads `getScroll` on
   * mount and nothing consults `lastScroll` — so restoring the rows alone would
   * leave every book opening at page one.
   *
   * After the rows, so a commit that fails leaves the old library with its own
   * positions. Nothing can draw in between: this is one synchronous step, and
   * the board re-reads the library only once this function has returned, so its
   * first frame already has the progress to show.
   */
  restorePlaces(previous, library, extras.places)
  applySettings(extras.settings)

  /*
   * Reclaim what the previous library left behind.
   *
   * Deliberately **after** the commit, and deliberately by manifest rather than
   * by wiping the directory first. Everything the archive wrote is already on
   * disk and the index now describes it, so this is pure housekeeping — a kill
   * here costs disk space, not files, and `pruneOrphans` would finish the job
   * on its own within the day.
   *
   * `written` is what this restore actually produced, so an entry the archive
   * did not carry is not mistaken for an orphan and deleted out from under an
   * index that still references it.
   */
  pruneToManifest(library, written)

  return { files: library.files.length, groups: library.groups.length }
}

/**
 * Copies the archive's files into the staging directory, returning its index.
 * Null when the backup lacks files and the user chose not to go on.
 *
 * ## Why this does not clear the library first
 *
 * Nothing is deleted here. Entries are streamed into `RESTORE_STAGING_DIR`,
 * outside the library: until `commitStagedFiles` and then `replaceLibrary`
 * run, the old index and every file it references are untouched. A kill at
 * any point leaves the previous library whole
 * ([AUDIT2 §1.1](../../docs/history/AUDIT2.md), [AUDIT4 C3](../../docs/history/AUDIT4.md)).
 *
 * ## Why staging is copied in, not renamed into place
 *
 * A rename would need a directory moved onto a destination that does not
 * exist, which Android's `moveSync` refuses with `NoSuchFileException` even
 * just after `create()` ([DETAIL.md §6.3](../../DETAIL.md)). Do not build the
 * path that protects the whole library on that operation.
 *
 * Additive-then-commit reaches the same guarantee — no window in which the
 * library is neither the old one nor the new one — using only writes and one
 * transactional index update, both of which this platform does reliably.
 *
 * ## Read by index, not as a stream
 *
 * The archive's own directory says where each file starts and ends
 * (`zipDirectory.ts`). This used to read front to back and find the ends by
 * signature, which damaged every file that is itself a ZIP — EPUB, CBZ, DOCX —
 * and reported success (AUDIT7 D1). It also means the library index is checked,
 * and compared with what the backup holds, before anything is written at all.
 */
async function unpackArchive(
  archive: File,
  confirmMissing: (missing: FileEntry[], total: number) => Promise<boolean>,
  control?: TransferControl,
): Promise<{ library: Library; extras: BackupExtras } | null> {
  // A fresh staging directory: anything left by an interrupted restore is stale.
  clearStaging()

  /*
   * How much this restore may write ([AUDIT4 D4](../../docs/history/AUDIT4.md)).
   *
   * Free space less a reserve, so a restore can never fill the device — a phone
   * with no free storage misbehaves far beyond this app. Checked up front
   * against the archive's own size (what is staged is at least that, since our
   * backups store rather than compress), and again as every chunk is written.
   */
  const diskBudget = availableDiskSpace() - DISK_RESERVE_BYTES
  if (diskBudget < (archive.size ?? 0)) throw new RestoreLimitError(NO_RESTORE_SPACE)

  const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
  const reader = archive.open(FileMode.ReadOnly)
  try {
    const source = handleSource(reader, reader.size ?? archive.size ?? 0)
    const { library: index, stored, missing, extras } = await openBackup(source, pause)

    const kept = namesAlreadyHere(index)
    const lost = missing.filter((f) => !kept.has(f.storedName))
    if (lost.length) {
      if (lost.length === index.files.length) {
        throw new Error('This backup holds none of the files it lists, so nothing was changed.')
      }
      if (!(await confirmMissing(lost, index.files.length))) return null
    }
    const library = restorableLibrary(index, (name) => stored.has(name) || kept.has(name))

    RESTORE_STAGING_DIR.create({ intermediates: true })
    await stageBackup(
      source,
      { library, stored },
      {
        create: stagedFile,
        budget: diskBudget,
        pause,
        cancelled: () => control?.cancelled ?? false,
        onFile: control?.onProgress,
      },
    )
    return { library, extras }
  } finally {
    reader.close()
  }
}

/** One file being written into staging — never the library: see `importLibraryArchive`. */
function stagedFile(name: string): StagedFile {
  const target = new File(RESTORE_STAGING_DIR, name)
  target.create({ overwrite: true })
  const handle: FileHandle = target.open(FileMode.WriteOnly)
  return {
    write: (chunk) => handle.writeBytes(chunk),
    close: () => handle.close(),
  }
}

/**
 * Moves the staged files into the library, refusing any that would replace a
 * live file belonging to a different entry. Adds every name the restored index
 * may rely on to `written`. Throws before copying anything if there is a
 * conflict.
 *
 * Copy-then-delete per file rather than a move: Android's `moveSync` cannot be
 * trusted with a destination that does not exist yet (DETAIL.md §6.3). Deleting
 * each staged file once copied keeps the extra disk the restore needs to about
 * one file.
 *
 * Each copy runs off the JS thread and is awaited. They were `copySync` in one
 * loop, which held the thread for the whole library: with several gigabytes
 * Android offered to close the app (AUDIT7 D7).
 *
 * Cancelled or failed, it takes back what it had copied, so the library folder
 * is left as it was.
 */
async function commitStagedFiles(library: Library, written: Set<string>, control?: TransferControl): Promise<void> {
  const owners = (lib: Library): Map<string, string> => {
    const map = new Map<string, string>()
    for (const f of lib.files) {
      map.set(f.storedName, f.id)
      if (f.thumb) map.set(f.thumb, f.id)
    }
    return map
  }
  const live = owners(readLibrary())
  const restored = owners(library)
  const staged = RESTORE_STAGING_DIR.list().filter((item): item is File => item instanceof File)

  // Check everything before copying anything, so a refusal changes nothing.
  for (const item of staged) {
    const liveOwner = live.get(item.name)
    if (liveOwner !== undefined && liveOwner !== restored.get(item.name)) {
      throw new Error('This backup conflicts with files already in your library, so nothing was changed.')
    }
  }

  const added: File[] = []
  try {
    for (const item of staged) {
      if (control?.cancelled) throw new ImportCancelled()
      const target = new File(LIBRARY_DIR, item.name)
      if (live.has(item.name) && target.exists) {
        // The same entry's own file: identical bytes, already in place.
        written.add(item.name)
        continue
      }
      // Not referenced by the live index: an orphan at most, safe to replace.
      if (target.exists) target.delete()
      added.push(target)
      await item.copy(target)
      written.add(item.name)
      item.delete()
    }
    if (control?.cancelled) throw new ImportCancelled()
  } catch (err) {
    for (const target of added) {
      try {
        if (target.exists) target.delete()
      } catch {
        // No index row refers to it; the prune takes it.
      }
    }
    throw err
  }
  control?.onFinishing?.()
}

/**
 * Stored names the index lists that this device already holds, for the same
 * entry. A backup lacking one of these has lost nothing: `commitStagedFiles`
 * and `pruneToManifest` leave the live file be.
 */
function namesAlreadyHere(index: Library): Set<string> {
  const live = new Map(readLibrary().files.map((f) => [f.id, f]))
  const names = new Set<string>()
  for (const file of index.files) {
    const own = live.get(file.id)
    if (!own) continue
    for (const name of [file.storedName, file.thumb]) {
      if (!name || (name !== own.storedName && name !== own.thumb)) continue
      if (new File(LIBRARY_DIR, name).exists) names.add(name)
    }
  }
  return names
}

/** Removes the staging directory, whatever state it is in. Never throws. */
function clearStaging(): void {
  try {
    if (RESTORE_STAGING_DIR.exists) RESTORE_STAGING_DIR.delete()
  } catch {
    // Left for the next restore, which clears it before starting.
  }
}

/**
 * Deletes library files the freshly committed index does not reference.
 *
 * The counterpart to not clearing the directory up front. `pruneOrphans` would
 * eventually do this, but it is throttled to once a day and refuses to run on
 * an empty library, so leaving it to chance would mean a restore silently
 * doubling the app's storage until tomorrow.
 *
 * Failures are swallowed per entry: this runs *after* the commit, so anything
 * it cannot delete is wasted space rather than a broken restore, and the daily
 * prune gets another attempt at it.
 */
function pruneToManifest(library: Library, written: Set<string>): void {
  const keep = new Set<string>(written)
  for (const file of library.files) {
    keep.add(file.storedName)
    if (file.thumb) keep.add(file.thumb)
  }

  try {
    for (const item of LIBRARY_DIR.list()) {
      // The legacy JSON index and its backup are read during migration and are
      // skipped by `pruneOrphans` for the same reason.
      if (item.name.startsWith('library.json')) continue
      if (keep.has(item.name)) continue
      try {
        item.delete()
      } catch {
        // Leave it; the daily prune will try again.
      }
    }
  } catch {
    // A directory listing that fails is not a reason to fail a restore that has
    // already committed.
  }
}
