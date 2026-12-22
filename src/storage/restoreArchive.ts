import { strFromU8 } from 'fflate'

import type { FileEntry, Library } from '../types'
import { readExtras, type BackupExtras } from './backupExtras.ts'
import { ImportCancelled } from './bulkImportRules.ts'
import { isSafeStoredName, validateLibrary } from './validateLibrary.ts'
import {
  ZipReadError,
  ZipTooManyEntriesError,
  extractEntry,
  readDirectory,
  timeSliced,
  type ZipEntry,
  type ZipSource,
} from './zipDirectory.ts'

/**
 * The part of a restore that reads the backup, kept free of device APIs so the
 * tests run the real thing on real archives. `storage/backup.ts` supplies the
 * files and does the commit.
 *
 * Read in two steps, and nothing is written in the first:
 *
 *  1. `openBackup` reads the ZIP's directory and the library index, and says
 *     which of the index's files the archive does not hold.
 *  2. `stageBackup` copies the files out, checking each one's length and
 *     checksum.
 */

/**
 * Far beyond any real library; refuses an archive built to exhaust the parser.
 * The export checks the same two limits, so it cannot make a backup that this
 * then refuses.
 */
export const MAX_ARCHIVE_ENTRIES = 500_000

/**
 * The one entry assembled in memory. A library of 100,000 files is a few tens
 * of megabytes of JSON; anything past this is not a backup.
 */
export const MAX_INDEX_BYTES = 64 * 1024 * 1024

export const NO_RESTORE_SPACE = 'There isn’t enough free space on this device to restore this backup.'
const DAMAGED = 'This backup could not be read. It is damaged or incomplete, so nothing was changed.'

/** A restore refused for a reason worth telling the user, rather than "unreadable". */
export class RestoreLimitError extends Error {}

export interface OpenedBackup {
  library: Library
  /** The archive's entry for each stored name, files and covers alike. */
  stored: Map<string, ZipEntry>
  /** Files the index lists and the archive does not hold. */
  missing: FileEntry[]
  /** Reading places and settings; empty for a backup made before they were kept. */
  extras: BackupExtras
}

/** Reads and checks the index. Writes nothing. */
export async function openBackup(source: ZipSource, pause: () => Promise<void>): Promise<OpenedBackup> {
  let entries: ZipEntry[]
  try {
    entries = readDirectory(source, MAX_ARCHIVE_ENTRIES)
  } catch (err) {
    if (err instanceof ZipTooManyEntriesError) {
      throw new RestoreLimitError('This backup has more entries than StackRead can restore.')
    }
    throw new Error(DAMAGED)
  }

  let index: ZipEntry | null = null
  const stored = new Map<string, ZipEntry>()
  for (const entry of entries) {
    if (entry.name === 'library.json') index = entry
    if (!entry.name.startsWith('files/')) continue
    const name = entry.name.slice('files/'.length)
    // Never let a crafted archive write outside the library directory.
    // The same rule the index's stored names must pass (`validateLibrary`), so
    // the two inputs reaching the library directory cannot drift apart.
    if (!isSafeStoredName(name)) continue
    stored.set(name, entry)
  }
  if (!index) throw new Error('This is not a StackRead backup')
  if (index.size > MAX_INDEX_BYTES) throw new RestoreLimitError('This backup’s index is too large to restore.')

  // `extractEntry` refuses to write past the recorded size, so this is enough.
  const json = new Uint8Array(index.size)
  let at = 0
  try {
    await extractEntry(
      source,
      index,
      (chunk) => {
        json.set(chunk, at)
        at += chunk.length
      },
      timeSliced(pause),
    )
  } catch {
    throw new Error(DAMAGED)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(strFromU8(json))
  } catch {
    throw new Error('This backup’s index is unreadable')
  }
  /*
   * Field by field, not just "two arrays" ([AUDIT4 D2](../../docs/history/AUDIT4.md)).
   * Stored names become paths, ids become keys, formats pick renderers — the
   * validator rejects the whole archive on the first entry that would misuse
   * any of them, before a single file is written.
   */
  const library = validateLibrary(parsed)

  return {
    library,
    stored,
    missing: library.files.filter((f) => !stored.has(f.storedName)),
    extras: readExtras(parsed, library),
  }
}

/**
 * The library as it can actually be restored: without the files nobody has, and
 * without covers the archive did not carry (those are drawn again).
 *
 * An index row whose file is gone is a card that can never open, so it is left
 * out rather than restored broken. The caller asks first.
 */
export function restorableLibrary(library: Library, has: (storedName: string) => boolean): Library {
  return {
    ...library,
    files: library.files
      .filter((f) => has(f.storedName))
      .map((f) => {
        if (!f.thumb || has(f.thumb)) return f
        const { thumb: _gone, ...rest } = f
        return rest
      }),
  }
}

/** Where one restored file's bytes go. */
export interface StagedFile {
  write(chunk: Uint8Array): void
  close(): void
}

export interface StageIo {
  /** Creates the file, even if nothing is then written to it. */
  create(name: string): StagedFile
  /** Bytes the staged files may use in total. */
  budget: number
  /** Yields to the UI. */
  pause(): Promise<void>
  /** Asked between chunks; true stops with `ImportCancelled`. */
  cancelled?: () => boolean
  /** Files finished so far, of all the files in the library. */
  onFile?: (done: number, total: number) => void
}

/**
 * Copies out every file and cover the library refers to.
 *
 * All or nothing: the first damaged entry, or running out of room, throws, and
 * the caller discards the staging directory. Each chunk goes straight to disk,
 * so memory does not grow with the library or with its largest file
 * ([AUDIT4 D4](../../docs/history/AUDIT4.md)).
 */
export async function stageBackup(
  source: ZipSource,
  { library, stored }: Pick<OpenedBackup, 'library' | 'stored'>,
  io: StageIo,
): Promise<void> {
  const slice = timeSliced(() => io.pause())
  const step = async () => {
    if (io.cancelled?.()) throw new ImportCancelled()
    await slice()
  }
  const documents = new Set(library.files.map((f) => f.storedName))
  let done = 0
  let stagedBytes = 0

  const names = new Set<string>()
  for (const file of library.files) {
    names.add(file.storedName)
    if (file.thumb) names.add(file.thumb)
  }

  for (const name of names) {
    const entry = stored.get(name)
    if (!entry) continue
    await step()

    const target = io.create(name)
    try {
      await extractEntry(
        source,
        entry,
        (chunk) => {
          stagedBytes += chunk.length
          if (stagedBytes > io.budget) throw new RestoreLimitError(NO_RESTORE_SPACE)
          target.write(chunk)
        },
        step,
      )
    } catch (err) {
      if (err instanceof RestoreLimitError || err instanceof ImportCancelled) throw err
      if (err instanceof ZipReadError) throw new Error(DAMAGED)
      // The device refused a read or a write; the backup itself may be fine.
      throw new Error('This backup could not be copied to this device, so nothing was changed.', { cause: err })
    } finally {
      target.close()
    }
    // Covers are not counted: "412 of 415 files" must mean the user's files.
    if (documents.has(name)) io.onFile?.(++done, documents.size)
  }
}
