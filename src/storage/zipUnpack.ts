import { incomingFileName } from './incomingName.ts'
import {
  ImportCancelled,
  ImportLimitError,
  MAX_IMPORT_FILES,
  NO_SPACE,
  baseName,
  verdictFor,
} from './bulkImportRules.ts'
import { extractEntry, readDirectory, timeSliced, type ZipEntry, type ZipSource } from './zipDirectory.ts'

/**
 * The core of "Import ZIP as group": which entries to keep, written as they
 * inflate, within the limits.
 *
 * Entries are found through the archive's directory (`zipDirectory.ts`), not by
 * reading it as a stream: that damaged nested ZIPs — EPUBs, comics, Office
 * files — in archives that store them without sizes up front (AUDIT7 D2). An
 * archive cut short has no directory, so it is refused whole.
 *
 * Storage is passed in (`ZipIo`), so the whole path — a ZIP bomb, `../` names,
 * a truncated archive — runs in the Node tests against real archives;
 * `storage/bulkImport.ts` supplies the device's files.
 *
 * Bounded three ways against a hostile archive: the byte budget, checked on
 * every chunk, so a bomb stops at free space; the file count
 * (`MAX_IMPORT_FILES`); and names — only an entry's last path segment is kept,
 * as display metadata, and where the bytes land is the caller's choice
 * (`<id>.<ext>` in the library), so `../../x` points nowhere.
 */

/** Somewhere one entry's bytes go. */
export interface ZipTarget {
  write(chunk: Uint8Array): void
  close(): void
  /** Deletes what was written. Must not throw. */
  remove(): void
}

export interface ZipIo<T extends ZipTarget> {
  /** The archive. */
  source: ZipSource
  /** A target for an entry with this display name. May throw; that entry fails. */
  create(name: string): T
  /** Bytes the unpacked files may use in total. */
  budget: number
  cancelled(): boolean
  onEntry?(written: number): void
  /** Yields to the UI between chunks. */
  pause(): Promise<void>
}

export interface Unpacked<T> {
  /** Path inside the ZIP (for ordering), display name, and where it went. */
  written: { path: string; name: string; target: T }[]
  unsupported: number
  failed: number
  overLimit: number
}

const UNREADABLE = 'This ZIP couldn’t be read. It may be damaged or incomplete.'

/** Counted, not kept: past `MAX_IMPORT_FILES` an entry costs only its listing. */
const MAX_LISTED_ENTRIES = 200_000

/**
 * Unpacks the supported entries. Throws `ImportCancelled` or `ImportLimitError`
 * after removing everything it wrote; otherwise returns only complete files.
 */
export async function unpackZipEntries<T extends ZipTarget>(io: ZipIo<T>): Promise<Unpacked<T>> {
  const written: Unpacked<T>['written'] = []
  let unpackedBytes = 0
  let accepted = 0
  let unsupported = 0
  let failed = 0
  let overLimit = 0

  const stopIfCancelled = () => {
    if (io.cancelled()) throw new ImportCancelled()
  }
  const yieldToUi = timeSliced(() => io.pause())
  const step = async () => {
    stopIfCancelled()
    await yieldToUi()
    // Again: the Cancel button is pressed while we yield.
    stopIfCancelled()
  }

  let entries: ZipEntry[]
  try {
    entries = readDirectory(io.source, MAX_LISTED_ENTRIES)
  } catch {
    throw new ImportLimitError(UNREADABLE)
  }

  try {
    for (const entry of entries) {
      if (entry.name.endsWith('/')) continue
      const verdict = verdictFor(entry.name)
      if (verdict === 'junk') continue
      if (verdict === 'unsupported') {
        unsupported += 1
        continue
      }
      if (accepted >= MAX_IMPORT_FILES) {
        overLimit += 1
        continue
      }
      accepted += 1
      await step()

      const name = incomingFileName(baseName(entry.name), null)
      let target: T
      try {
        target = io.create(name)
      } catch {
        failed += 1
        continue
      }

      try {
        await extractEntry(
          io.source,
          entry,
          (chunk) => {
            unpackedBytes += chunk.length
            if (unpackedBytes > io.budget) throw new ImportLimitError(NO_SPACE)
            target.write(chunk)
          },
          step,
        )
        // An empty file has no chunks, and a target may only exist once written.
        if (entry.size === 0) target.write(new Uint8Array(0))
        target.close()
      } catch (err) {
        try {
          target.close()
        } catch {
          // Already closed.
        }
        target.remove()
        if (err instanceof ImportLimitError || err instanceof ImportCancelled) throw err
        // One bad entry (corrupt data, encryption) costs that file, not the import.
        failed += 1
        continue
      }
      written.push({ path: entry.name, name, target })
      io.onEntry?.(written.length)
    }
    stopIfCancelled()
  } catch (err) {
    for (const w of written) w.target.remove()
    throw err
  }

  return { written, unsupported, failed, overLimit }
}
