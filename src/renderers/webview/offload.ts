import { createWorkletRuntime, runOnRuntimeAsync } from 'react-native-worklets'
import { unzipSync } from 'fflate'

import { handleSource, ZipReadError } from '../../storage/zipDirectory'
import { toBase64 } from './bytes'
import { openZipFile, type OpenSource } from './fileArchive'
import {
  parkArchive,
  readParked,
  releaseParked,
  zipRead,
  type ZipEntryInfo,
} from './zipWorklet'
import { PERF, now, type PrepareTrace } from '../../ui/perf'

export type { ZipEntryInfo } from './zipWorklet'

/**
 * Runs the expensive, purely-computational parts of document preparation on a
 * background thread.
 *
 * ## Why this is needed
 *
 * `prepareFile` is declared `async`, but that only describes *when* its result
 * arrives — not which thread does the work. Unzipping an archive and
 * base64-encoding its images are synchronous loops over byte arrays, so on the
 * JS thread they block everything: the pager's commit, the scroll indicator's
 * seek, every touch handler. `InteractionManager.runAfterInteractions` defers
 * the *start* of that work until animations settle, which stops a prefetch
 * fighting the swipe that triggered it, but a 30MB EPUB parsed afterwards still
 * stalls a reader who has started scrolling.
 *
 * ## Why worklets and not fflate's async API
 *
 * `fflate` ships an async `unzip`, and it looked like the smaller change. It is
 * not usable here: its concurrency comes from Web Workers in the browser and
 * `worker_threads` under Node, and React Native has neither. On this platform
 * it degrades to running the same synchronous code behind a callback — the JS
 * thread blocks exactly as before, now with the appearance of being async,
 * which is worse than the honest version.
 *
 * `react-native-worklets` is already a dependency (Reanimated 4 requires it)
 * and `createWorkletRuntime` gives a real second JS runtime on its own thread.
 * Unzip and base64 are pure functions over byte arrays with no React, no
 * native modules and no shared mutable state, which is precisely the shape a
 * worklet runtime can take.
 *
 * **The unzip itself must be a worklet.** A worklet can only call functions
 * that are worklets too; fflate's `unzipSync` is not, so calling it on the
 * worker threw and every unzip quietly fell back to the JS thread after paying
 * for the copy. The worker side now runs `zipRead` from `zipWorklet.ts`, and
 * fflate is used only in the JS-thread fallbacks below.
 *
 * ## What stays on the JS thread
 *
 * Only the byte-level work moves. Anything touching `expo-file-system`, the
 * XLSX library, or mammoth stays put: those are native modules or heavy
 * imports that are not available on a worklet runtime. The file is read on the
 * JS thread, the bytes are handed across, and the result comes back.
 */

/**
 * The background runtime, created lazily on first use.
 *
 * See the two-lane note below.
 */
type Runtime = ReturnType<typeof createWorkletRuntime>

/**
 * Two runtimes: one for work the user asked for, one for speculation.
 *
 * ## Why one was not enough
 *
 * `prefetch.ts` serialises *prefetches* against each other with a `busy` flag,
 * and deliberately does **not** block a file the user actually opened — the
 * reasoning there is sound: making an open slower because the app guessed you
 * might open something else is the worse trade.
 *
 * But both handed their bytes to a single runtime, which processes in order. So
 * opening a file while a 30MB comic was being prefetched queued the user's own
 * document behind it. The `busy` flag never covered that, because the
 * contention was one level down.
 *
 * Separating them is two lines and one extra JS context. The user's parse now
 * runs immediately regardless of what speculation is in flight, which is the
 * property `prefetch.ts` claims in its own docstring and could not actually
 * deliver.
 *
 * ## Why not a runtime per parse
 *
 * Creating one spins up a JS context, which costs far more than most parses do.
 * Two is the smallest number that removes the head-of-line blocking, and each
 * is still created lazily — someone who only opens PDFs and images pays for
 * neither.
 */
const runtimes: { user: Runtime | null; prefetch: Runtime | null } = {
  user: null,
  prefetch: null,
}

/** Which queue a caller belongs to. */
export type OffloadLane = 'user' | 'prefetch'

function getRuntime(lane: OffloadLane = 'user') {
  if (!runtimes[lane]) {
    runtimes[lane] = createWorkletRuntime(`stackread-parse-${lane}`)
  }
  return runtimes[lane]
}

/**
 * True when the worklet runtime is usable.
 *
 * Guards against a JS-only context — tests under Node, and any environment
 * where the native module is absent. Callers fall back to synchronous work
 * rather than failing, so behaviour is identical and only the thread differs.
 */
export function canOffload(): boolean {
  try {
    return typeof createWorkletRuntime === 'function' && !!getRuntime()
  } catch {
    return false
  }
}

/**
 * How many archives each runtime keeps resident.
 *
 * Two, not one: the book being read and one more — a neighbour being prefetched
 * on the same lane, or the previous book while the next one opens. Each is a
 * whole archive held in native memory on the worker, so this is deliberately
 * small. Losing an archive to eviction costs one disk read and one copy, the
 * same as the pass that parked it.
 */
const MAX_RESIDENT = 2

/**
 * An archive opened for several targeted reads.
 *
 * The EPUB path reads one archive in up to six passes. Before this, each pass
 * was handed the whole file, and each hand-off copied it across the worklet
 * boundary ([AUDIT4 A2](../../../docs/history/AUDIT4.md)). A handle crosses with the bytes
 * once; every later `unzip` sends only names.
 *
 * **It never holds the bytes on the JS side** once they are parked. Callers
 * that keep a handle in a cached document — `loadRest` and `fetchImages` do —
 * therefore keep a key and a way to reload, not the whole book.
 */
export interface ArchiveHandle {
  /** Every entry, from the central directory. Nothing is decompressed for it. */
  readonly entries: ZipEntryInfo[]
  /**
   * Bytes this handle keeps alive on the JS side: 0 when the archive is parked
   * on the worker, the whole file when it fell back to the JS thread. What a
   * cache holding this handle should charge for it.
   */
  readonly jsBytes: number
  /** Decompresses the named entries. Names not in the archive are absent from the result. */
  unzip(names: string[], trace?: PrepareTrace): Promise<Record<string, Uint8Array>>
  /** Lets the worker drop the archive. Later `unzip` calls still work, by reloading. */
  release(): void
  /**
   * The first bytes of an entry, now, for reading a picture's size. Only for an
   * archive read from disk; null when they cannot be had.
   */
  peek?(name: string, length: number): Uint8Array | null
  /** Known, and true, when any entry needs a password. */
  readonly encrypted?: boolean
}

/** The part of `expo-file-system`'s `File` that `openStoredArchive` needs. */
export interface StoredFile {
  readonly size: number | null
  bytes(): Promise<Uint8Array>
  open(): { offset: number | null; readBytes(length: number): Uint8Array; close(): void }
}

/**
 * The largest archive read whole when its index cannot be read. The process
 * survives this much; it is the limit every EPUB had before archives were read
 * from disk.
 */
const MAX_WHOLE_ARCHIVE_BYTES = 100_000_000

/** A stored file as a source of ranges. */
export function openStored(file: StoredFile): OpenSource {
  const handle = file.open()
  return { source: handleSource(handle, file.size ?? 0), close: () => handle.close() }
}

/**
 * Opens an archive in the library without reading it (AUDIT7 R5): its index now,
 * and each entry when it is asked for. See `fileArchive.ts`.
 *
 * A file whose index does not hold up is given to the older path, which reads it
 * whole and is more forgiving, as long as it is small enough to survive that.
 */
export async function openStoredArchive(
  file: StoredFile,
  lane: OffloadLane = 'user',
  trace?: PrepareTrace,
): Promise<ArchiveHandle> {
  let archive: ReturnType<typeof openZipFile>
  try {
    const started = now()
    archive = openZipFile(
      () => openStored(file),
      (zip, names) => unpack(zip, names, lane, trace),
    )
    trace?.read(now() - started)
  } catch (err) {
    if (!(err instanceof ZipReadError)) throw err
    if ((file.size ?? 0) > MAX_WHOLE_ARCHIVE_BYTES) {
      throw new Error('This file is damaged: its table of contents could not be read. Try downloading it again.')
    }
    return openArchive(() => file.bytes(), lane, trace)
  }
  // Nothing is held on either side, so there is nothing to release.
  return { ...archive, jsBytes: 0, release() {} }
}

/** Decompresses a small ZIP on the worker, or here if there is none. */
async function unpack(
  zip: Uint8Array,
  names: string[],
  lane: OffloadLane,
  trace?: PrepareTrace,
): Promise<Record<string, Uint8Array>> {
  if (canOffload()) {
    try {
      const started = now()
      const files = await runOnRuntimeAsync(
        getRuntime(lane),
        (data: Uint8Array) => {
          'worklet'
          return zipRead(data, null, false).files
        },
        zip,
      )
      trace?.unzip(now() - started)
      return files
    } catch {
      // An unusual method, or a runtime failure: the bytes are here already.
    }
  }
  return unzipNamed(zip, names, trace)
}

/** Distinguishes every parked archive, so a reopened file never reads a stale one. */
let parkSeq = 0

/** Keys parked per lane, so `releaseAllArchives` only visits runtimes that exist. */
const parkedLanes = new Set<OffloadLane>()

/**
 * Opens an archive for repeated targeted reads.
 *
 * `load` reads the file. It is called once here, and again only if the worker
 * evicted the archive or the worker path failed — so it must be safe to call
 * more than once, which reading from disk is.
 *
 * Where no worklet runtime is available, or the archive is one `zipRead` does
 * not support, the handle keeps the bytes on the JS side and unzips them with
 * fflate. That is the previous behaviour exactly; only the thread differs.
 */
export async function openArchive(
  load: () => Promise<Uint8Array>,
  lane: OffloadLane = 'user',
  trace?: PrepareTrace,
): Promise<ArchiveHandle> {
  const bytes = await load()

  if (canOffload()) {
    const key = `archive-${++parkSeq}`
    try {
      const wall = now()
      const entries = await runOnRuntimeAsync(
        getRuntime(lane),
        (data: Uint8Array, k: string, max: number) => {
          'worklet'
          return parkArchive(k, data, max)
        },
        bytes,
        key,
        MAX_RESIDENT,
      )
      // Parking is the one crossing that carries the whole archive, so it is
      // what the `cross` segment measures for this path.
      trace?.cross(now() - wall)
      parkedLanes.add(lane)
      return residentArchive(key, entries, load, lane)
    } catch {
      // Not parkable — ZIP64, an unusual method, a runtime failure. The bytes
      // are already in hand, so fall through rather than reading them twice.
    }
  }

  return jsArchive(bytes, load, trace)
}

/** Drops every parked archive on every runtime. For backgrounding and restores. */
export function releaseAllArchives(): void {
  for (const lane of parkedLanes) {
    const runtime = runtimes[lane]
    if (!runtime) continue
    runOnRuntimeAsync(runtime, () => {
      'worklet'
      releaseParked(null)
    }).catch(() => {
      // Nothing to recover: an archive that was not dropped is dropped by the
      // next eviction instead.
    })
  }
}

/** A handle whose archive lives on a worker runtime. */
function residentArchive(
  key: string,
  entries: ZipEntryInfo[],
  load: () => Promise<Uint8Array>,
  lane: OffloadLane,
): ArchiveHandle {
  /** Reads named entries from the parked archive; null when it was evicted. */
  const readResident = async (
    names: string[],
    trace?: PrepareTrace,
  ): Promise<Record<string, Uint8Array> | null> => {
    if (PERF) {
      const wall = now()
      const measured = await runOnRuntimeAsync(
        getRuntime(lane),
        (k: string, n: string[]) => {
          'worklet'
          const t0 = Date.now()
          const files = readParked(k, n)
          return { files, unzipMs: Date.now() - t0 }
        },
        key,
        names,
      )
      trace?.unzip(measured.unzipMs)
      trace?.cross(Math.max(0, now() - wall - measured.unzipMs))
      return measured.files
    }

    return await runOnRuntimeAsync(
      getRuntime(lane),
      (k: string, n: string[]) => {
        'worklet'
        return readParked(k, n)
      },
      key,
      names,
    )
  }

  return {
    entries,
    // The archive lives on the worker; a reload is transient and not held.
    jsBytes: 0,

    async unzip(names, trace) {
      if (!names.length) return {}

      try {
        const files = await readResident(names, trace)
        if (files) return files

        /*
         * Evicted: another archive took the slot, or the app was backgrounded
         * and `releaseAllArchives` ran. Park it again under the same key and
         * read once more. Rare, and costs what the original park cost.
         */
        await runOnRuntimeAsync(
          getRuntime(lane),
          (data: Uint8Array, k: string, max: number) => {
            'worklet'
            parkArchive(k, data, max)
          },
          await load(),
          key,
          MAX_RESIDENT,
        )
        const again = await readResident(names, trace)
        if (again) return again
      } catch {
        // Fall through to the JS thread.
      }

      return unzipNamed(await load(), names, trace)
    },

    release() {
      runOnRuntimeAsync(
        getRuntime(lane),
        (k: string) => {
          'worklet'
          releaseParked(k)
        },
        key,
      ).catch(() => {
        // An archive that could not be released is evicted by the next park.
      })
    },
  }
}

/** A handle that keeps the bytes on the JS thread and unzips with fflate. */
function jsArchive(
  initial: Uint8Array,
  load: () => Promise<Uint8Array>,
  trace?: PrepareTrace,
): ArchiveHandle {
  let bytes: Uint8Array | null = initial

  const entries: ZipEntryInfo[] = []
  const t0 = now()
  unzipSync(initial, {
    filter: (f) => {
      entries.push({ name: f.name, originalSize: f.originalSize })
      return false
    },
  })
  trace?.unzip(now() - t0)

  return {
    entries,
    get jsBytes() {
      return bytes ? bytes.length : 0
    },
    async unzip(names, readTrace) {
      if (!names.length) return {}
      if (!bytes) bytes = await load()
      return unzipNamed(bytes, names, readTrace)
    },
    release() {
      // Dropping the reference is the whole release. A later read reloads.
      bytes = null
    },
  }
}

/** fflate on the JS thread, filtered to the named entries. */
function unzipNamed(
  bytes: Uint8Array,
  names: string[],
  trace?: PrepareTrace,
): Record<string, Uint8Array> {
  const t0 = now()
  const set = new Set(names)
  const files = unzipSync(bytes, { filter: (f) => set.has(f.name) })
  trace?.unzip(now() - t0)
  return files
}

/**
 * Base64-encodes bytes off the JS thread.
 *
 * The loop is written out inside the worklet rather than calling `toBase64`,
 * because a worklet body is compiled in isolation and can only reach what it
 * captures — an ordinary imported function is not available on the other
 * runtime. The *fallback* path does call the shared one, so the two cannot
 * silently diverge in behaviour.
 *
 * The chunk size is repeated here with its reasoning intact, since it is the
 * part that must never drift: see `bytes.ts` for why 8KB and not more.
 */
export async function toBase64OffThread(
  bytes: Uint8Array,
  lane: OffloadLane = 'user',
): Promise<string> {
  if (!canOffload()) return toBase64(bytes)

  try {
    return await runOnRuntimeAsync(getRuntime(lane), (data: Uint8Array) => {
      'worklet'
      // 8KB chunks: `String.fromCharCode(...chunk)` spreads the chunk into
      // arguments, so a 32K-argument call overflows the stack on a large image.
      const CHUNK = 0x2000
      let binary = ''
      for (let i = 0; i < data.length; i += CHUNK) {
        binary += String.fromCharCode(...data.subarray(i, i + CHUNK))
      }
      return globalThis.btoa(binary)
    }, bytes)
  } catch {
    return toBase64(bytes)
  }
}
